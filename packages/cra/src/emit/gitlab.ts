// SPEC-006: Plan → GitLab child pipeline. Output is JSON (valid YAML). No stage barriers: every job uses `needs` (ADR-0005).
import type { Config } from '../config.ts';
import type { GraphProvider, ProjectInfo } from '../graph/types.ts';
import type { Job, Plan } from '../planner.ts';

export interface EmitOptions {
  image: string;
  tags: string[];
  gitleaksImage: string;
  version: string; // artifact version for dev deploys (OQ-13)
  parentPipelineId?: string;
  mrIid?: string;
  pipelineCreatedAt?: string;
}

type GlJob = Record<string, unknown>;
const READ_CONTEXTS = new Set(['mr', 'renovate', 'merge-train', 'hotfix']);

const RECORD = '.cra/promoted.json';

export function emitGitlab(plan: Plan, cfg: Config, graph: GraphProvider, projects: ProjectInfo[], o: EmitOptions): string {
  const byName = new Map(projects.map((p) => [p.name, p]));
  const shell = projects.find((p) => p.name === cfg.apps.shell);
  const shellFolder = shell ? shell.root.split('/').pop() : 'shell';
  const par = cfg.parallelism.nxParallel;
  const skipCache = plan.cache === 'none' || plan.cache === 'verify';
  const write = plan.cache === 'write';
  const tok = cfg.cache.tokenEnv;
  const run = (target: string, ps: string[], extra: { noDeps?: boolean; extraArgs?: string; parallel?: number } = {}): string =>
    graph.runCommand(target, ps, { parallel: extra.parallel ?? par, noDeps: extra.noDeps, skipCache, extraArgs: extra.extraArgs });

  const variables: Record<string, string> = {
    NX_NO_CLOUD: 'true', NX_DAEMON: 'false', DO_NOT_TRACK: '1', TURBO_TELEMETRY_DISABLED: '1', // ADR-0017
    CRA_CONTEXT: plan.context, CRA_PREVIEW_ID: plan.previewId, CRA_VERSION: o.version, CI_RELEASE_AGENT: '1',
    CRA_S3_ENDPOINT: cfg.deploy.endpoint, CRA_EDGE_URL: cfg.deploy.publicBaseUrl,
    GIT_DEPTH: '20',
  };
  if (cfg.registry.npm) variables.npm_config_registry = cfg.registry.npm;
  if (o.mrIid) variables.CRA_MR_IID = o.mrIid;
  if (o.parentPipelineId) variables.CRA_PARENT_PIPELINE_ID = o.parentPipelineId;
  if (o.pipelineCreatedAt) variables.CRA_PIPELINE_CREATED_AT = o.pipelineCreatedAt;
  if (cfg.cache.provider === 'cacheiro' && plan.cache !== 'none') variables.NX_SELF_HOSTED_REMOTE_CACHE_SERVER = cfg.cache.url;

  // ADR-0003: MR / train jobs only ever see the read-only token; the RW variable is *protected* in GitLab (main only).
  const tokenLine = write
    ? `export NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN="\${${tok}_RW:-\$${tok}_RO}"`
    : `export NX_SELF_HOSTED_REMOTE_CACHE_ACCESS_TOKEN="\$${tok}_RO"`;
  // ADR-0020 / SPEC-004 AC-5: fail closed if a job that runs repo code can see the signing key. The key variable is
  // scoped to the `cra/sign` environment; only the sign job (no install, no repo code) has it.
  const keyEnv = cfg.signing.privateKeyEnv;
  const keyGuard = `test -z "\${${keyEnv}:-}" || { echo "${keyEnv} is visible to a job that runs repo code: scope it to the cra/sign environment (ADR-0020)"; exit 1; }`;
  // ADR-0003 §5: Nx fails hard when the remote cache is unreachable ("Misconfigured remote cache endpoint: 503", found
  // in CI). Probe it first and fall back to local caching, so a cache outage makes CI slower, never red.
  const cacheCheck = 'cra cache-check || unset NX_SELF_HOSTED_REMOTE_CACHE_SERVER';
  const install = [
    keyGuard,
    'pnpm config set store-dir .pnpm-store',
    'pnpm install --frozen-lockfile --prefer-offline --reporter=append-only | tail -3',
    tokenLine,
    ...(variables.NX_SELF_HOSTED_REMOTE_CACHE_SERVER ? [cacheCheck] : []),
  ];
  const pnpmCache = { key: { files: ['pnpm-lock.yaml'], prefix: 'pnpm-store' }, paths: ['.pnpm-store'], policy: write ? 'pull-push' : 'pull' };

  const doc: Record<string, unknown> = {
    // Stop the rest of the child as soon as one job fails (the MR comment is posted from the parent, so it still runs).
    workflow: { auto_cancel: { on_job_failure: 'all' } },
    variables,
    default: { image: o.image, tags: o.tags, interruptible: READ_CONTEXTS.has(plan.context), before_script: install, cache: [pnpmCache] },
    stages: ['cra'],
  };
  const noInstall = { before_script: [], cache: [] };
  const deployEnv = { AWS_REGION: cfg.deploy.region };
  const deployCmd = (j: Job): string =>
    j.deploy === 'dev'
      ? `cra deploy dev --apps ${j.projects.join(',')} --version "$CRA_VERSION"`
      : `cra deploy preview --apps ${j.projects.join(',')} --id "$CRA_PREVIEW_ID"`;
  const previewUrl = `${cfg.deploy.publicBaseUrl}/preview/${plan.previewId}/${shellFolder}/`;
  const reviewEnv = { name: `review/${plan.previewId}`, url: `${previewUrl}index.html`, auto_stop_in: '2 days' };
  const distPaths = (ps: string[]): string[] => ps.map((n) => `${byName.get(n)?.root}/${cfg.apps.outputDir}`);
  const folders = (ps: string[]): string => ps.map((n) => byName.get(n)?.root.split('/').pop() ?? n).join(',');
  const envOf = (name: string) => ({
    name, url: `${cfg.deploy.publicBaseUrl}/envs/${name}/${shellFolder}/index.html`,
    deployment_tier: name === 'prod' ? 'production' : name === 'staging' ? 'staging' : 'development',
  });

  for (const j of plan.jobs) {
    // Explicit rules on every job: without them GitLab applies the legacy `only: [branches, tags]`, and a child
    // pipeline started from an MR pipeline (ref refs/merge-requests/N/head) ends up empty (found in the first trial).
    const rules = j.manual ? [{ when: 'manual', allow_failure: true }] : [{ when: 'on_success' }];
    const base: GlJob = { stage: 'cra', needs: j.needs, rules };
    let job: GlJob;
    switch (j.kind) {
      case 'lint':
        job = { ...base, script: [`pnpm run ${cfg.targets.lint}`, `pnpm run ${cfg.targets.format}`, `pnpm run ${cfg.targets.boundaries}`] };
        break;
      case 'secrets':
        job = { ...base, ...noInstall, image: { name: o.gitleaksImage, entrypoint: [''] }, script: ['gitleaks dir --redact --no-banner .'] };
        break;
      case 'typecheck':
        job = { ...base, script: [run(cfg.targets.typecheck, j.projects)] };
        break;
      case 'test':
        job = { ...base, script: [run(cfg.targets.test, j.projects)], artifacts: { when: 'always', reports: { junit: '**/test-results/junit.xml' }, expire_in: '7 days' } };
        break;
      case 'build-libs':
        job = { ...base, script: [run(cfg.targets.build, j.projects)] };
        break;
      case 'build': {
        const script = [run(cfg.targets.build, j.projects, { noDeps: true })];
        if (j.contract?.length) script.push(run(cfg.targets.contract, j.contract, { noDeps: true }));
        if (j.deploy) script.push(deployCmd(j));
        job = { ...base, variables: deployEnv, script, artifacts: { paths: distPaths(j.projects), expire_in: '1 day' } };
        if (j.deploy === 'preview') job.environment = reviewEnv;
        if (j.deploy === 'dev') job.environment = { name: 'dev', url: `${cfg.deploy.publicBaseUrl}/envs/dev/${shellFolder}/index.html` };
        break;
      }
      case 'preview':
        job = { ...base, ...noInstall, variables: deployEnv, script: [deployCmd(j)] };
        job.environment = j.deploy === 'dev' ? { name: 'dev' } : reviewEnv;
        break;
      case 'publish': // write token scoped to the cra/publish environment
        job = { ...base, environment: { name: 'cra/publish', action: 'prepare' }, script: [`cra publish --apps ${j.projects.join(',')} --version "$CRA_VERSION"`] };
        break;
      case 'sign': // ADR-0020: separate job, no dependency install, no repo code; signing key scoped to the cra/sign environment
        job = { ...base, ...noInstall, environment: { name: 'cra/sign', action: 'prepare' }, script: [`cra sign --components ${folders(j.projects)} --version "$CRA_VERSION"`] };
        break;
      case 'release': {
        // staging writes the revision it produced, so the evidence job can refuse if staging moved during the e2e (SPEC-005 R-11)
        const rec = j.env!.to === 'staging';
        job = { ...base, ...noInstall, variables: deployEnv, script: [`cra release ${j.env!.to} --components ${folders(j.projects)} --version "$CRA_VERSION"${rec ? ` --record ${RECORD}` : ''}`], environment: envOf(j.env!.to) };
        if (rec) job.artifacts = { paths: [RECORD], expire_in: '7 days' };
        break;
      }
      case 'promote': {
        const rec = j.env!.to === 'staging';
        job = { ...base, ...noInstall, variables: deployEnv, script: [`cra promote --from ${j.env!.from} --to ${j.env!.to}${rec ? ` --record ${RECORD}` : ''}`], environment: envOf(j.env!.to) };
        if (rec) job.artifacts = { paths: [RECORD], expire_in: '7 days' };
        break;
      }
      case 'evidence': // ADR-0027: own job, no repo code and no dependency install; signing key scoped to the cra/sign environment
        job = { ...base, ...noInstall, variables: deployEnv, environment: { name: 'cra/sign', action: 'prepare' }, script: [`cra evidence --env ${j.env!.to} --gate e2e-full --from ${RECORD}`] };
        break;
      case 'rollback': // one click undoes the last change; optional ROLLBACK_COMPONENT / ROLLBACK_TO for a targeted rollback
        job = {
          ...base, ...noInstall, variables: deployEnv,
          script: [`cra rollback --env ${j.env!.to} \${ROLLBACK_COMPONENT:+--component "$ROLLBACK_COMPONENT"} \${ROLLBACK_TO:+--to "$ROLLBACK_TO"}`],
          environment: envOf(j.env!.to),
        };
        break;
      case 'e2e':
      case 'e2e-full': {
        const extraArgs = j.tier === 'smoke' ? `--grep ${cfg.e2e.smokeGrep}` : undefined;
        const target = j.env ? `${cfg.deploy.publicBaseUrl}/envs/${j.env.to}/${shellFolder}/` : previewUrl; // release → staging, nightly → dev
        job = {
          ...base,
          variables: { PREVIEW_URL: target, CI: '1' },
          script: [run(cfg.targets.e2e, j.projects, { parallel: 1, extraArgs })],
          artifacts: { when: 'always', reports: { junit: '**/test-results/junit.xml' }, paths: ['**/test-results/'], expire_in: '7 days' },
        };
        break;
      }
    }
    doc[j.id] = job;
  }
  return JSON.stringify(doc, null, 2) + '\n';
}
