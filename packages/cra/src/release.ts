// Build once, sign, promote by pointer (ADR-0010, ADR-0020, SPEC-004, SPEC-005).
//   publish : dist → JFrog <component>/<key>/files/* + meta.json + provenance.json   (main / release only, R-2)
//   sign    : separate job, no repo code; checks registry checksums, signs meta.json + provenance.json
//   deploy  : JFrog → env (S3) after verifying signature, provenance and every file digest; manifest pointer update
//   promote : env → env, same verified artifact, nothing rebuilt
//   rollback: pointer back to `previous` (or --to), verified the same way
//   evidence: signed record that the full e2e passed for exactly these versions (ADR-0027); prod refuses without it
import { createHash } from 'node:crypto';
import { readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, extname, join, relative } from 'node:path';
import type { Config } from './config.ts';
import type { ProjectInfo } from './graph/types.ts';
import type { S3Client } from './adapters/s3.ts';
import { ArtifactRejected, type ArtifactStore } from './adapters/jfrog.ts';
import type { Signer, Verifier } from './adapters/signer.ts';

export interface ArtifactMeta {
  schemaVersion: 1;
  component: string;
  kind: 'mfe' | 'host-shell';
  version: string;
  route: string | null;
  gitSha: string;
  ref: string;
  refProtected: boolean;
  builtAt: string;
  pipelineUrl: string;
  entry: string;
  integrity: string;
  files: { path: string; sha256: string; size: number }[];
  builder: { runner: string; image: string };
}
export interface EnvEntry { version: string; route: string; entryUrl: string; integrity: string | null }
export interface EnvManifest {
  schemaVersion: 1;
  environment: string;
  revision: number;
  updatedAt: string;
  updatedBy: string;
  components: Record<string, EnvEntry>;
  previous: Record<string, string>;
  shell?: { version: string };
  lastChanged?: string[]; // components moved by the latest revision (what a one-click rollback undoes)
}

export class VerificationError extends Error {}

const sha256 = (b: Buffer): string => createHash('sha256').update(b).digest('hex');
const sri = (b: Buffer): string => `sha384-${createHash('sha384').update(b).digest('base64')}`;
export const keyOf = (version: string): string => version.replace('+', '-'); // '+' is unsafe in object paths
const TYPES: Record<string, string> = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json', '.svg': 'image/svg+xml' };
const typeOf = (f: string): string => TYPES[extname(f)] ?? 'application/octet-stream';
const listFiles = (dir: string): string[] => readdirSync(dir).flatMap((e) => (statSync(join(dir, e)).isDirectory() ? listFiles(join(dir, e)) : [join(dir, e)]));

function event(type: string, data: Record<string, unknown>): void {
  // ADR-0016/0022: CloudEvents. POC sink = job log (EventSink 'file'); SIEM sink is designed only.
  console.log(`event ${JSON.stringify({ specversion: '1.0', type: `cra.${type}`, source: process.env.CI_PROJECT_PATH ?? 'local', time: new Date().toISOString(), data })}`);
}

// ---------- publish ----------
export async function publish(o: { store: ArtifactStore; cfg: Config; apps: ProjectInfo[]; version: string; env: NodeJS.ProcessEnv }): Promise<void> {
  const key = keyOf(o.version);
  for (const p of o.apps) {
    const component = basename(p.root);
    const dist = join(p.root, o.cfg.apps.outputDir);
    let route: string | null = null;
    try {
      route = (JSON.parse(readFileSync(join(p.root, o.cfg.apps.metadataFile), 'utf8')) as { route: string }).route;
    } catch {
      /* host shell */
    }
    const entry = route ? o.cfg.apps.entry : 'index.html';
    const files = listFiles(dist).map((f) => ({ abs: f, rel: relative(dist, f), body: readFileSync(f) }));
    const meta: ArtifactMeta = {
      schemaVersion: 1, component, kind: route ? 'mfe' : 'host-shell', version: o.version, route,
      gitSha: o.env.CI_COMMIT_SHA ?? 'local', ref: o.env.CI_COMMIT_REF_NAME ?? 'local', refProtected: o.env.CI_COMMIT_REF_PROTECTED === 'true',
      builtAt: new Date().toISOString(), pipelineUrl: o.env.CI_PIPELINE_URL ?? 'local', entry,
      integrity: sri(files.find((f) => f.rel === entry)!.body),
      files: files.map((f) => ({ path: f.rel, sha256: sha256(f.body), size: f.body.length })),
      builder: { runner: o.env.CI_RUNNER_DESCRIPTION ?? 'local', image: o.env.CI_JOB_IMAGE ?? 'local' },
    };
    const metaPath = `${component}/${key}/meta.json`;
    if (await o.store.exists(metaPath)) throw new ArtifactRejected(`${component}@${o.version} already published (immutable, SPEC-004 R-1)`);
    await Promise.all(files.map((f) => o.store.put(`${component}/${key}/files/${f.rel}`, f.body)));
    const provenance = {
      _type: 'https://in-toto.io/Statement/v1',
      subject: [{ name: `${component}@${o.version}`, digest: { sha256: sha256(Buffer.from(JSON.stringify(meta))) } }],
      predicateType: 'https://slsa.dev/provenance/v1',
      predicate: {
        buildDefinition: { buildType: 'https://gitlab.com/ci-release-agent/build@v1', externalParameters: { ref: meta.ref, sha: meta.gitSha, refProtected: meta.refProtected } },
        runDetails: { builder: { id: meta.builder.runner }, metadata: { invocationId: meta.pipelineUrl, startedOn: meta.builtAt } },
      },
    };
    await o.store.put(`${component}/${key}/provenance.json`, Buffer.from(JSON.stringify(provenance, null, 2)));
    await o.store.put(metaPath, Buffer.from(JSON.stringify(meta, null, 2)), { component, version: o.version, gitSha: meta.gitSha });
    event('artifact.published', { component, version: o.version, files: files.length });
    console.log(`published ${component}@${o.version} (${files.length} files)`);
  }
}

// ---------- sign (separate job; ADR-0020 item 3) ----------
export async function signArtifacts(o: { store: ArtifactStore; signer: Signer; components: string[]; version: string }): Promise<void> {
  const key = keyOf(o.version);
  for (const c of o.components) {
    const metaBytes = await o.store.get(`${c}/${key}/meta.json`);
    if (!metaBytes) throw new VerificationError(`${c}@${o.version}: not published`);
    const meta = JSON.parse(metaBytes.toString()) as ArtifactMeta;
    for (const f of meta.files) {
      const recorded = await o.store.recordedSha256(`${c}/${key}/files/${f.path}`);
      if (recorded !== f.sha256) throw new VerificationError(`${c}@${o.version}: ${f.path} registry checksum ${recorded} ≠ meta ${f.sha256}`);
    }
    const prov = (await o.store.get(`${c}/${key}/provenance.json`))!;
    await o.store.put(`${c}/${key}/meta.json.sig`, Buffer.from(o.signer.sign(metaBytes)));
    await o.store.put(`${c}/${key}/provenance.json.sig`, Buffer.from(o.signer.sign(prov)));
    event('artifact.signed', { component: c, version: o.version });
    console.log(`signed ${c}@${o.version}`);
  }
}

// ---------- verify (every deploy / promote / rollback) ----------
export async function verifyArtifact(o: { store: ArtifactStore; verifier: Verifier; component: string; version: string; allowedRefs: RegExp }): Promise<{ meta: ArtifactMeta; files: Map<string, Buffer> }> {
  const key = keyOf(o.version);
  const id = `${o.component}@${o.version}`;
  const metaBytes = await o.store.get(`${o.component}/${key}/meta.json`);
  const sig = await o.store.get(`${o.component}/${key}/meta.json.sig`);
  if (!metaBytes) throw new VerificationError(`${id}: not found in registry`);
  if (!sig) throw new VerificationError(`${id}: unsigned (ADR-0020: promote refuses unsigned artifacts)`);
  if (!o.verifier.verify(metaBytes, sig.toString())) throw new VerificationError(`${id}: signature-invalid`);
  const meta = JSON.parse(metaBytes.toString()) as ArtifactMeta;
  const prov = await o.store.get(`${o.component}/${key}/provenance.json`);
  const provSig = await o.store.get(`${o.component}/${key}/provenance.json.sig`);
  if (!prov || !provSig || !o.verifier.verify(prov, provSig.toString())) throw new VerificationError(`${id}: provenance missing or signature-invalid`);
  const p = JSON.parse(prov.toString()) as { predicate: { buildDefinition: { externalParameters: { ref: string; refProtected: boolean } } } };
  const ext = p.predicate.buildDefinition.externalParameters;
  if (!ext.refProtected || !o.allowedRefs.test(ext.ref)) throw new VerificationError(`${id}: provenance ref "${ext.ref}" is not a protected release ref`);
  const files = new Map<string, Buffer>();
  for (const f of meta.files) {
    const b = await o.store.get(`${o.component}/${key}/files/${f.path}`);
    if (!b || sha256(b) !== f.sha256) throw new VerificationError(`${id}: ${f.path} digest mismatch (tampered after signing?)`);
    files.set(f.path, b);
  }
  return { meta, files };
}

// ---------- evidence (ADR-0027, SPEC-004 R-5, SPEC-005 R-10) ----------
export interface Evidence {
  schemaVersion: 1;
  gate: string;
  result: 'pass';
  component: string;
  version: string;
  env: string;
  envRevision: number;
  composition: Record<string, string>; // every component → version in the environment when the gate ran
  gitSha: string;
  pipelineUrl: string;
  recordedAt: string;
}
export const EVIDENCE_GATE = 'e2e-full';
const evidencePath = (component: string, version: string, gate: string): string => `${component}/${keyOf(version)}/evidence/${gate}.json`;

/** The set of versions an environment currently serves (components + shell), as promote would copy them. */
function composition(m: EnvManifest): Record<string, string> {
  const c: Record<string, string> = Object.fromEntries(Object.entries(m.components).map(([k, v]) => [k, v.version]));
  if (m.shell) c.shell = m.shell.version;
  return c;
}

/** Runs only after every full-e2e shard passed. Writes one signed record per component version in `env`.
 *  `expectRevision` (from `--record`/`--from`) refuses if the environment moved since the tested promote. */
export async function recordEvidence(o: { s3: S3Client; store: ArtifactStore; signer: Signer; cfg: Config; env: string; gate?: string; expectRevision?: number; gitSha: string; pipelineUrl: string }): Promise<Evidence[]> {
  const gate = o.gate ?? EVIDENCE_GATE;
  const m = await readEnv(o.s3, o.cfg, o.env);
  if (!m) throw new VerificationError(`evidence: ${o.env} has no manifest`);
  if (o.expectRevision !== undefined && m.revision !== o.expectRevision)
    throw new VerificationError(`evidence: ${o.env} moved to revision ${m.revision} (the tested promote wrote ${o.expectRevision}); not recording`);
  const comp = composition(m);
  const out: Evidence[] = [];
  for (const [component, version] of Object.entries(comp)) {
    const path = evidencePath(component, version, gate);
    if (await o.store.exists(path)) {
      const old = JSON.parse((await o.store.get(path))!.toString()) as Evidence;
      // Immutable like the artifact (SPEC-004 R-1): an identical re-run is fine, a different composition is a new candidate.
      if (JSON.stringify(old.composition) === JSON.stringify(comp)) continue;
      throw new VerificationError(`evidence: ${component}@${version} already has ${gate} evidence for another composition; publish a new version`);
    }
    const ev: Evidence = { schemaVersion: 1, gate, result: 'pass', component, version, env: o.env, envRevision: m.revision, composition: comp, gitSha: o.gitSha, pipelineUrl: o.pipelineUrl, recordedAt: new Date().toISOString() };
    const body = Buffer.from(JSON.stringify(ev, null, 2));
    await o.store.put(path, body);
    await o.store.put(`${path}.sig`, Buffer.from(o.signer.sign(body)));
    event('evidence.recorded', { component, version, gate, env: o.env, envRevision: m.revision });
    console.log(`evidence ${gate}: ${component}@${version} (${o.env} revision ${m.revision})`);
    out.push(ev);
  }
  return out;
}

/** Prod gate: every pointer must carry passing, signed evidence, recorded for exactly this set of versions. */
export async function requireEvidence(o: { store: ArtifactStore; verifier: Verifier; pointers: Pointer[]; gate?: string }): Promise<void> {
  const gate = o.gate ?? EVIDENCE_GATE;
  const want = Object.fromEntries(o.pointers.map((p) => [p.component, p.version]));
  for (const p of o.pointers) {
    const id = `${p.component}@${p.version}`;
    const path = evidencePath(p.component, p.version, gate);
    const body = await o.store.get(path);
    const sig = await o.store.get(`${path}.sig`);
    if (!body || !sig) throw new VerificationError(`${id}: no-evidence (no passing ${gate} record; run a release candidate first, ADR-0027)`);
    if (!o.verifier.verify(body, sig.toString())) throw new VerificationError(`${id}: evidence signature-invalid`);
    const ev = JSON.parse(body.toString()) as Evidence;
    if (ev.result !== 'pass' || ev.gate !== gate || ev.component !== p.component || ev.version !== p.version) throw new VerificationError(`${id}: evidence does not match (${ev.gate}/${ev.result}/${ev.component}@${ev.version})`);
    if (JSON.stringify(Object.entries(ev.composition).sort()) !== JSON.stringify(Object.entries(want).sort()))
      throw new VerificationError(`${id}: composition-mismatch (tested as ${JSON.stringify(ev.composition)}, promoting ${JSON.stringify(want)})`);
  }
}

// ---------- env manifest with optimistic concurrency (SPEC-005 R-4) ----------
async function readEnv(s3: S3Client, cfg: Config, env: string): Promise<EnvManifest | null> {
  const b = await s3.get(cfg.deploy.envBucket, `${env}/manifest.json`);
  return b ? (JSON.parse(b.toString()) as EnvManifest) : null;
}
async function writeEnv(s3: S3Client, cfg: Config, env: string, expectedRevision: number, m: EnvManifest): Promise<void> {
  const now = await readEnv(s3, cfg, env);
  if ((now?.revision ?? 0) !== expectedRevision) throw new Error(`manifest-conflict: ${env} moved to revision ${now?.revision} (expected ${expectedRevision})`);
  const body = Buffer.from(JSON.stringify(m, null, 2));
  await s3.put(cfg.deploy.envBucket, `${env}/manifest.json`, body, 'application/json');
  await s3.put(cfg.deploy.envBucket, `${env}/shell/manifest.json`, body, 'application/json'); // the shell reads ./manifest.json
}

export interface Pointer { component: string; version: string }

/** Verify each artifact, copy its files to the env origin, move the pointers. Retries on manifest conflict. */
export async function setPointers(o: { s3: S3Client; store: ArtifactStore; verifier: Verifier; cfg: Config; env: string; pointers: Pointer[]; allowedRefs: RegExp; reason: string }): Promise<EnvManifest> {
  const verified = [];
  for (const p of o.pointers) verified.push(await verifyArtifact({ store: o.store, verifier: o.verifier, component: p.component, version: p.version, allowedRefs: o.allowedRefs }));
  for (const { meta, files } of verified) {
    const prefix = meta.kind === 'host-shell' ? `${o.env}/shell` : `${o.env}/${meta.component}/${keyOf(meta.version)}`;
    await Promise.all([...files].map(([path, body]) => o.s3.put(o.cfg.deploy.envBucket, `${prefix}/${path}`, body, typeOf(path))));
  }
  for (let attempt = 1; ; attempt++) {
    const current = await readEnv(o.s3, o.cfg, o.env);
    const next: EnvManifest = {
      schemaVersion: 1, environment: o.env, revision: (current?.revision ?? 0) + 1, updatedAt: new Date().toISOString(),
      updatedBy: `pipeline:${process.env.CI_PIPELINE_ID ?? 'local'} (${o.reason})`, components: { ...(current?.components ?? {}) },
      previous: { ...(current?.previous ?? {}) }, shell: current?.shell,
    };
    next.lastChanged = [];
    for (const { meta } of verified) {
      if (meta.kind === 'host-shell') {
        next.shell = { version: meta.version };
        continue;
      }
      const old = next.components[meta.component];
      if (old && old.version !== meta.version) next.previous[meta.component] = old.version;
      if (!old || old.version !== meta.version) next.lastChanged.push(meta.component);
      next.components[meta.component] = {
        version: meta.version, route: meta.route!, entryUrl: `/envs/${o.env}/${meta.component}/${keyOf(meta.version)}/${meta.entry}`, integrity: meta.integrity,
      };
      console.log(`  ${o.env}: ${meta.component} ${old?.version ?? '(new)'} → ${meta.version}`);
    }
    try {
      await writeEnv(o.s3, o.cfg, o.env, current?.revision ?? 0, next);
      event(o.reason.startsWith('rollback') ? 'env.rolled_back' : 'env.promoted', { env: o.env, revision: next.revision, pointers: o.pointers });
      console.log(`${o.env}: manifest revision ${next.revision} → ${o.cfg.deploy.publicBaseUrl}/envs/${o.env}/shell/index.html`);
      return next;
    } catch (e) {
      if (attempt >= 3 || !String(e).includes('manifest-conflict')) throw e;
      console.log(`  ${String(e)}; retrying (${attempt})`);
    }
  }
}

export async function promotePointers(o: { s3: S3Client; cfg: Config; from: string; components?: string[] }): Promise<Pointer[]> {
  const src = await readEnv(o.s3, o.cfg, o.from);
  if (!src) throw new Error(`promote: ${o.from} has no manifest`);
  const names = o.components?.length ? o.components : Object.keys(src.components);
  const ptrs = names.map((c) => {
    if (!src.components[c]) throw new Error(`promote: ${c} not in ${o.from}`);
    return { component: c, version: src.components[c].version };
  });
  if (src.shell && !o.components?.length) ptrs.push({ component: 'shell', version: src.shell.version });
  return ptrs;
}

/** Rollback targets. With a component: that component → `to` (or its previous). Without: undo the last change
 *  (every component the latest revision moved), so an incident needs one click and no variables. */
export async function rollbackPointers(o: { s3: S3Client; cfg: Config; env: string; component?: string; to?: string }): Promise<Pointer[]> {
  const m = await readEnv(o.s3, o.cfg, o.env);
  if (!m) throw new Error(`rollback: ${o.env} has no manifest`);
  if (o.component) {
    const to = o.to ?? m.previous[o.component];
    if (!to) throw new Error(`rollback: no previous version for ${o.component} in ${o.env}`);
    return [{ component: o.component, version: to }];
  }
  const changed = m.lastChanged ?? Object.keys(m.previous).filter((c) => m.components[c] && m.previous[c] !== m.components[c].version);
  const ptrs = changed.filter((c) => m.previous[c]).map((c) => ({ component: c, version: m.previous[c] }));
  if (!ptrs.length) throw new Error(`rollback: nothing to undo in ${o.env} (the last change added new components only, or there is no previous version)`);
  return ptrs;
}
