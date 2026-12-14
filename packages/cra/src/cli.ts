#!/usr/bin/env node
// cra: ci-release-agent CLI.
//   cra plan    [--config f] [--out .cra] [--image i] [--tags a,b] [--base sha --head sha | --files a,b]
//   cra deploy  preview|dev --apps a,b [--id preview-id] [--version v] [--config f]
//   cra publish --apps a,b --version v          (main/release: immutable artifacts in JFrog)
//   cra sign    --components a,b --version v    (separate job, no repo code)
//   cra release <env> --components a,b --version v   (verified JFrog artifacts → env)
//   cra promote --from dev --to staging [--components a,b] [--record file]   (prod needs evidence, no --components, ADR-0027)
//   cra evidence --env staging [--gate e2e-full] [--from file]   (after the full e2e passed; own job, no repo code)
//   cra rollback --env prod [--component checkout [--to version]]   (no component = undo the last change)
//   cra keygen  --out dir                        (mock mode demo keys)
import { mkdirSync, writeFileSync, readFileSync as readFile } from 'node:fs';
import { join } from 'node:path';
import { loadConfig, ConfigError } from './config.ts';
import { changedFiles, detectContext, ensureCommit, lastGreenMain } from './context.ts';
import { nxGraph } from './graph/nx.ts';
import { plan, summary } from './planner.ts';
import { emitGitlab } from './emit/gitlab.ts';
import { s3Client } from './adapters/s3.ts';
import { deployEnv, deployPreview } from './deploy.ts';
import { readFileSync as readText, existsSync } from 'node:fs';
import { jfrog } from './adapters/jfrog.ts';
import { generateDemoKeys, pemSigner, pemVerifier } from './adapters/signer.ts';
import { doctor } from './doctor.ts';
import { mrReport } from './notify.ts';
import { publish, signArtifacts, setPointers, promotePointers, rollbackPointers, recordEvidence, requireEvidence, EVIDENCE_GATE, VerificationError } from './release.ts';

const argv = process.argv.slice(2);
const flag = (n: string, d?: string): string | undefined => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : d);
const cmd = argv[0];

function versionFor(env: NodeJS.ProcessEnv): { version: string; key: string } {
  const day = new Date().toISOString().slice(0, 10).replace(/-/g, '');
  const sha = (env.CI_COMMIT_SHORT_SHA ?? env.CI_COMMIT_SHA?.slice(0, 8) ?? 'local').slice(0, 8);
  const iid = env.CI_PIPELINE_IID ?? '0';
  return { version: `${day}.${iid}.0+${sha}`, key: `${day}.${iid}.0-${sha}` }; // OQ-13 (key avoids '+' in S3 paths)
}

async function main(): Promise<void> {
  const cfg = loadConfig(flag('config', 'release-agent.config.yml')!);

  if (cmd === 'plan') {
    const out = flag('out', '.cra')!;
    const ctx = detectContext(process.env);
    if (ctx.kind === 'main' && !flag('base')) {
      const g = await lastGreenMain(process.env);
      [ctx.base, ctx.baseSource] = [g.sha, g.source];
      console.log(`cra: base for main = ${g.sha ?? 'none'} (${g.source})`);
    }
    if (flag('base')) ctx.base = flag('base')!;
    if (flag('head')) ctx.head = flag('head')!;
    const graph = nxGraph();
    let graphError: string | undefined;
    let projects = [] as ReturnType<typeof graph.projects>;
    try {
      projects = graph.projects();
    } catch (e) {
      graphError = String(e).slice(0, 200);
    }
    let files: string[] | null = null;
    let affected: string[] | null = null;
    const localFiles = flag('files');
    if (localFiles) {
      files = localFiles.split(',');
      if (!ctx.base) [ctx.base, ctx.baseSource] = ['local', '--files (dry run)'];
      affected = graph.affectedFiles?.(files) ?? null;
    } else if (ctx.base && ensureCommit(ctx.base)) {
      files = changedFiles(ctx.base, ctx.head);
      affected = graphError ? null : graph.affected(ctx.base, ctx.head);
    } else if (ctx.base) {
      ctx.base = null;
      ctx.baseSource += ' (commit not fetchable)';
    }
    const p = plan({ context: ctx, config: cfg, projects, changedFiles: files, affected, graphError });
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'plan.json'), JSON.stringify(p, null, 2) + '\n');
    const { version } = versionFor(process.env);
    const child = emitGitlab(p, cfg, graph, projects, {
      image: flag('image', process.env.CRA_IMAGE ?? 'cra-runner:1.5.0')!,
      tags: (flag('tags', process.env.CRA_RUNNER_TAGS ?? '') ?? '').split(',').filter(Boolean),
      gitleaksImage: process.env.CRA_GITLEAKS_IMAGE ?? 'zricethezav/gitleaks:v8.30.1',
      version,
      parentPipelineId: process.env.CI_PIPELINE_ID,
      mrIid: process.env.CI_MERGE_REQUEST_IID,
      pipelineCreatedAt: process.env.CI_PIPELINE_CREATED_AT,
    });
    writeFileSync(join(out, 'child-pipeline.yml'), child);
    console.log(summary(p));
    console.log(`wrote ${out}/plan.json and ${out}/child-pipeline.yml`);
    return;
  }

  if (cmd === 'deploy') {
    const target = argv[1];
    const names = (flag('apps') ?? '').split(',').filter(Boolean);
    const projects = nxGraph().projects();
    const apps = names.map((n) => {
      const p = projects.find((x) => x.name === n);
      if (!p) throw new Error(`unknown project ${n}`);
      return p;
    });
    const s3 = s3Client({
      endpoint: flag('endpoint') ?? (cfg.deploy.endpoint || process.env.CRA_S3_ENDPOINT || ''), // --endpoint: local runs outside cra-net
      accessKey: process.env[cfg.deploy.accessKeyEnv] ?? '',
      secretKey: process.env[cfg.deploy.secretKeyEnv] ?? '',
      region: cfg.deploy.region,
    });
    if (target === 'preview') {
      await deployPreview({ s3, cfg, apps, previewId: flag('id', process.env.CRA_PREVIEW_ID ?? 'local')! });
    } else if (target === 'dev' || target === 'staging' || target === 'prod') {
      const v = versionFor(process.env);
      await deployEnv({ s3, cfg, apps, env: target, version: flag('version', v.version)!, key: v.key });
    } else throw new Error(`cra deploy: unknown target ${target}`);
    return;
  }

  const s3For = () =>
    s3Client({
      endpoint: flag('endpoint') ?? (cfg.deploy.endpoint || process.env.CRA_S3_ENDPOINT || ''),
      accessKey: process.env[cfg.deploy.accessKeyEnv] ?? '',
      secretKey: process.env[cfg.deploy.secretKeyEnv] ?? '',
      region: cfg.deploy.region,
    });
  const storeFor = () => jfrog({ url: flag('jfrog') ?? cfg.artifacts.url, repo: cfg.artifacts.repo, token: process.env[cfg.artifacts.tokenEnv] ?? '' });
  const verifier = () => {
    if (!existsSync(cfg.signing.publicKeyFile)) throw new VerificationError(`public key ${cfg.signing.publicKeyFile} missing`);
    return pemVerifier(readText(cfg.signing.publicKeyFile, 'utf8'));
  };
  const allowedRefs = new RegExp(cfg.signing.allowedRefs);
  const list = (n: string): string[] => (flag(n) ?? '').split(',').filter(Boolean);
  const version = (): string => flag('version') ?? process.env.CRA_VERSION ?? versionFor(process.env).version;
  const writeRecord = (env: string, revision: number): void => {
    const f = flag('record');
    if (!f) return;
    mkdirSync(join(f, '..'), { recursive: true });
    writeFileSync(f, JSON.stringify({ env, revision }) + '\n');
  };

  if (cmd === 'publish') {
    const projects = nxGraph().projects();
    const apps = list('apps').map((n) => projects.find((p) => p.name === n) ?? (() => { throw new Error(`unknown project ${n}`); })());
    await publish({ store: storeFor(), cfg, apps, version: version(), env: process.env });
    return;
  }
  if (cmd === 'sign') {
    const b64 = process.env[cfg.signing.privateKeyEnv];
    if (!b64) throw new Error(`${cfg.signing.privateKeyEnv} not set (protected variable: main/release only)`);
    await signArtifacts({ store: storeFor(), signer: pemSigner(Buffer.from(b64, 'base64').toString()), components: list('components'), version: version() });
    return;
  }
  if (cmd === 'release') {
    const env = argv[1];
    const pointers = list('components').map((component) => ({ component, version: version() }));
    const m = await setPointers({ s3: s3For(), store: storeFor(), verifier: verifier(), cfg, env, pointers, allowedRefs, reason: `release ${version()}` });
    writeRecord(env, m.revision);
    return;
  }
  if (cmd === 'promote') {
    const from = flag('from')!;
    const to = flag('to')!;
    const s3 = s3For();
    const store = storeFor();
    const toProd = to === 'prod';
    // ADR-0027, SPEC-005 R-10: prod receives the whole tested set, and only with signed full-e2e evidence for exactly that set.
    if (toProd && list('components').length) throw new VerificationError('prod receives the whole tested release candidate; --components is not allowed (use rollback for one component)');
    const pointers = await promotePointers({ s3, cfg, from, components: list('components') });
    if (toProd) await requireEvidence({ store, verifier: verifier(), pointers });
    const m = await setPointers({ s3, store, verifier: verifier(), cfg, env: to, pointers, allowedRefs, reason: `promote ${from}→${to}` });
    writeRecord(to, m.revision);
    return;
  }
  if (cmd === 'evidence') {
    // Own job, no repo code, same environment and key as `cra sign` (ADR-0020, ADR-0027). Runs only after every full-e2e shard passed.
    const b64 = process.env[cfg.signing.privateKeyEnv];
    if (!b64) throw new Error(`${cfg.signing.privateKeyEnv} not set (protected variable: main/release only)`);
    const from = flag('from');
    const expectRevision = from && existsSync(from) ? (JSON.parse(readFile(from, 'utf8')) as { revision: number }).revision : undefined;
    if (from && expectRevision === undefined) throw new VerificationError(`evidence: ${from} missing; the promote job must write it (--record)`);
    await recordEvidence({
      s3: s3For(), store: storeFor(), signer: pemSigner(Buffer.from(b64, 'base64').toString()), cfg, env: flag('env', 'staging')!,
      gate: flag('gate', EVIDENCE_GATE), expectRevision, gitSha: process.env.CI_COMMIT_SHA ?? 'local', pipelineUrl: process.env.CI_PIPELINE_URL ?? 'local',
    });
    return;
  }
  if (cmd === 'rollback') {
    const s3 = s3For();
    const env = flag('env')!;
    const ptrs = await rollbackPointers({ s3, cfg, env, component: flag('component') || undefined, to: flag('to') || undefined });
    await setPointers({ s3, store: storeFor(), verifier: verifier(), cfg, env, pointers: ptrs, allowedRefs, reason: `rollback ${ptrs.map((p) => `${p.component}→${p.version}`).join(', ')}` });
    return;
  }
  if (cmd === 'cache-check') {
    // Healthy = the server answers a cache GET with 200/404 (Nx OpenAPI). Anything else → caller unsets the server.
    const url = process.env.NX_SELF_HOSTED_REMOTE_CACHE_SERVER;
    if (!url) process.exit(0);
    try {
      const r = await fetch(`${url.replace(/\/$/, '')}/v1/cache/cra-health-probe`, {
        headers: { Authorization: `Bearer ${process.env.NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN ?? ''}` },
        signal: AbortSignal.timeout(3000),
      });
      if (r.status === 200 || r.status === 404) process.exit(0);
      console.log(`cra: remote cache answered ${r.status}; continuing with local cache only (ADR-0003)`);
    } catch (e) {
      console.log(`cra: remote cache unreachable (${String(e).slice(0, 80)}); continuing with local cache only (ADR-0003)`);
    }
    process.exit(1);
  }
  if (cmd === 'mr-report') {
    await mrReport(process.env, cfg.notify.tokenEnv);
    return;
  }
  if (cmd === 'doctor') {
    let graph = null;
    try {
      graph = nxGraph();
    } catch {
      /* reported as a finding */
    }
    const r = doctor(cfg, graph);
    console.log(r.markdown);
    if (flag('out')) writeFileSync(flag('out')!, r.markdown + '\n');
    process.exit(r.exitCode);
  }
  if (cmd === 'keygen') {
    const out = flag('out', '.cra-keys')!;
    const k = generateDemoKeys();
    mkdirSync(out, { recursive: true });
    writeFileSync(join(out, 'cra-signing.pub.pem'), k.publicPem);
    writeFileSync(join(out, 'signing-key.b64'), Buffer.from(k.privatePem).toString('base64') + '\n', { mode: 0o600 });
    console.log(`demo keys → ${out}/cra-signing.pub.pem (commit to the repo) and ${out}/signing-key.b64 (protected masked CI variable; never commit)`);
    return;
  }

  console.error('usage: cra plan | doctor | cache-check | mr-report | deploy | publish | sign | release | promote | evidence | rollback | keygen');
  process.exit(2);
}

main().catch((e: unknown) => {
  console.error(e instanceof ConfigError ? `config error: ${e.message}` : e instanceof VerificationError ? `REFUSED: ${e.message}` : e);
  process.exit(1);
});
