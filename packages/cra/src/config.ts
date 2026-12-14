// SPEC-001: release-agent.config.yml. Every field has a default; `version: 1` is a valid config.
import { readFileSync, existsSync } from 'node:fs';
import { parse } from 'yaml';
import { z } from 'zod';

const tokenEnv = z.string().regex(/^[A-Z][A-Z0-9_]*$/, 'must be an env var NAME');

const Cache = z.strictObject({
  provider: z.enum(['cacheiro', 'none']).default('cacheiro'),
  url: z.string().default('${CRA_CACHE_URL}'),
  tokenEnv: tokenEnv.default('CRA_CACHE_TOKEN'),
  writeOn: z.array(z.enum(['main', 'release'])).default(['main']),
});

const E2E = z.strictObject({
  mr: z.enum(['smoke', 'risk-based', 'affected']).default('risk-based'),
  mergeTrain: z.enum(['smoke', 'affected', 'full']).default('affected'),
  release: z.enum(['affected', 'full']).default('full'),
  onDemandFull: z.boolean().default(true),
  riskPaths: z.array(z.string()).default([]),
  riskDependents: z.number().int().positive().default(10),
  smokeGrep: z.string().default('@smoke'),
});

export const ConfigSchema = z.strictObject({
  version: z.literal(1),
  packageManager: z.enum(['pnpm', 'npm', 'yarn']).default('pnpm'),
  // SPEC-001 AC-12: only the Nx provider is built; the others are designed (ADR-0002, ADR-0024). Never fall back to Nx silently.
  graph: z
    .strictObject({
      provider: z.enum(['nx', 'turbo', 'pnpm', 'single']).default('nx').refine((v) => v === 'nx', { message: 'not built yet: only nx is supported (see ADR-0002)' }),
    })
    .default({ provider: 'nx' }),
  targets: z
    .strictObject({
      lint: z.string().default('lint'),
      format: z.string().default('format'),
      boundaries: z.string().default('boundaries'),
      typecheck: z.string().default('typecheck'),
      test: z.string().default('test'),
      build: z.string().default('build'),
      e2e: z.string().default('e2e'),
      contract: z.string().default('contract'),
    })
    .prefault({}),
  apps: z
    .strictObject({
      selector: z.string().default('tag:type:app'),
      e2eSelector: z.string().default('tag:type:e2e'),
      outputDir: z.string().default('dist'),
      shell: z.string().optional(),
      metadataFile: z.string().default('mfe.json'), // MFE metadata ({ route }); apps without it are treated as the host shell
      entry: z.string().default('entry.js'),
    })
    .prefault({}),
  globalInputs: z
    .array(z.string())
    .default(['pnpm-lock.yaml', 'nx.json', 'tsconfig.base.json', '.gitlab-ci.yml', 'release-agent.config.yml', 'package.json', 'pnpm-workspace.yaml']),
  docsOnly: z.array(z.string()).default(['**/*.md', 'docs/**']),
  parallelism: z
    .strictObject({
      test: z.strictObject({ maxShards: z.number().int().positive().default(4) }).default({ maxShards: 4 }),
      e2e: z.strictObject({ maxShards: z.number().int().positive().default(3) }).default({ maxShards: 3 }),
      build: z.strictObject({ maxShards: z.number().int().positive().default(3) }).default({ maxShards: 3 }),
      nxParallel: z.number().int().positive().default(3),
    })
    .prefault({}),
  e2e: E2E.prefault({}),
  cache: Cache.prefault({}),
  distribution: z.enum(['cra', 'nx-agents']).default('cra').refine((v) => v === 'cra', { message: 'not supported: see ADR-0002' }), // SPEC-001 AC-7
  mergeStrategy: z.enum(['auto', 'merge-train', 'merged-results', 'up-to-date']).default('auto'), // up-to-date: ff/semi-linear + pipelines must succeed (Free)
  gitlab: z.strictObject({ tier: z.enum(['free', 'premium', 'ultimate']).default('free') }).default({ tier: 'free' }),
  deploy: z
    .strictObject({
      provider: z.enum(['s3']).default('s3'),
      endpoint: z.string().default('${CRA_S3_ENDPOINT}'),
      previewBucket: z.string().default('previews'),
      envBucket: z.string().default('envs'),
      region: z.string().default('us-east-1'),
      accessKeyEnv: tokenEnv.default('S3_ACCESS_KEY'),
      secretKeyEnv: tokenEnv.default('S3_SECRET_KEY'),
      publicBaseUrl: z.string().default('${CRA_EDGE_URL}'),
      environments: z.array(z.string()).default(['dev', 'staging', 'prod']),
    })
    .prefault({}),
  registry: z
    .strictObject({ npm: z.string().optional(), internalScopes: z.array(z.string()).default([]), minimumReleaseAgeDays: z.number().default(3) })
    .prefault({}),
  privacy: z
    .strictObject({ telemetry: z.enum(['off']).default('off'), allowedHosts: z.array(z.string()).default(['*.example.internal', 'localhost', '127.0.0.1']) })
    .prefault({}),
  stages: z.record(z.string(), z.strictObject({ enabled: z.boolean() })).default({}),
  // Accepted for forward compatibility with the full SPEC-001 schema (designed-only features).
  artifacts: z
    .strictObject({
      provider: z.enum(['jfrog', 'none']).default('jfrog'),
      url: z.string().default('${CRA_JFROG_URL}'),
      repo: z.string().default('fe-generic-local'),
      tokenEnv: tokenEnv.default('CRA_JFROG_TOKEN'), // protected variable: main/release only
    })
    .prefault({}),
  scanners: z.record(z.string(), z.unknown()).optional(),
  notify: z
    .strictObject({
      provider: z.enum(['gitlab-mr', 'none']).default('gitlab-mr'),
      tokenEnv: tokenEnv.default('CRA_GITLAB_TOKEN'), // scope this variable to the `cra/report` environment in GitLab
    })
    .prefault({}),
  signing: z
    .strictObject({
      required: z.boolean().default(true),
      privateKeyEnv: tokenEnv.default('CRA_SIGNING_KEY_B64'), // base64 PEM in a protected, masked variable (POC); KMS ref in production
      publicKeyFile: z.string().default('cra-signing.pub.pem'),
      allowedRefs: z.string().default('^(main|release/.+)$'), // provenance must come from these protected refs
    })
    .prefault({}),
  promotion: z.record(z.string(), z.unknown()).optional(),
  audit: z.record(z.string(), z.unknown()).optional(),
  retention: z.record(z.string(), z.unknown()).optional(),
  mergeTrain: z.record(z.string(), z.unknown()).optional(),
  fastRevert: z.record(z.string(), z.unknown()).optional(),
});
export type Config = z.infer<typeof ConfigSchema>;

const KNOWN_TOP = Object.keys(ConfigSchema.shape);

function levenshtein(a: string, b: string): number {
  const d = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array<number>(b.length).fill(0)]);
  for (let j = 1; j <= b.length; j++) d[0][j] = j;
  for (let i = 1; i <= a.length; i++)
    for (let j = 1; j <= b.length; j++)
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
  return d[a.length][b.length];
}

export class ConfigError extends Error {}

/** ${VAR} interpolation from the environment only (SPEC-001 R-2). Unset → empty string. */
function interpolate(v: unknown, env: Record<string, string | undefined>): unknown {
  if (typeof v === 'string') return v.replace(/\$\{([A-Z0-9_]+)\}/g, (_, k: string) => env[k] ?? '');
  if (Array.isArray(v)) return v.map((x) => interpolate(x, env));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, interpolate(x, env)]));
  return v;
}

function hostAllowed(url: string, allowed: string[]): boolean {
  let host: string;
  try {
    host = new URL(url).hostname;
  } catch {
    return true; // not a URL (e.g. empty / unset) → nothing to check
  }
  return allowed.some((p) => (p.startsWith('*.') ? host.endsWith(p.slice(1)) : host === p));
}

export type MergeStrategy = 'merge-train' | 'merged-results' | 'up-to-date';
/** ADR-0023: `auto` → merge train on Premium/Ultimate, up-to-date (fast-forward / semi-linear + pipelines must succeed) on Free. */
export function resolveMergeStrategy(cfg: Config): MergeStrategy {
  if (cfg.mergeStrategy !== 'auto') return cfg.mergeStrategy;
  return cfg.gitlab.tier === 'free' ? 'up-to-date' : 'merge-train';
}

export function parseConfig(raw: unknown, env: Record<string, string | undefined> = process.env): Config {
  if (raw && typeof raw === 'object') {
    for (const k of Object.keys(raw)) {
      if (!KNOWN_TOP.includes(k)) {
        const best = [...KNOWN_TOP].sort((x, y) => levenshtein(k, x) - levenshtein(k, y))[0];
        throw new ConfigError(`unknown key "${k}" (did you mean "${best}"?)`);
      }
    }
    const r = raw as Record<string, unknown>;
    const cache = r.cache as Record<string, unknown> | undefined;
    if (cache && 'token' in cache) throw new ConfigError('cache.token: never put secrets in config; use tokenEnv (SPEC-001 R-2)');
  }
  const res = ConfigSchema.safeParse(interpolate(raw, env));
  if (!res.success) throw new ConfigError(res.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '));
  const cfg = res.data;
  // SPEC-001 R-6 / ADR-0017: every configured URL must be on the allow-list.
  for (const [name, url] of [['cache.url', cfg.cache.url], ['deploy.endpoint', cfg.deploy.endpoint], ['deploy.publicBaseUrl', cfg.deploy.publicBaseUrl], ['registry.npm', cfg.registry.npm ?? ''], ['artifacts.url', cfg.artifacts.url]] as const) {
    if (url && !hostAllowed(url, cfg.privacy.allowedHosts)) throw new ConfigError(`${name}: host not in privacy.allowedHosts (${url})`);
  }
  return cfg;
}

export function loadConfig(path: string, env: Record<string, string | undefined> = process.env): Config {
  const raw = existsSync(path) ? parse(readFileSync(path, 'utf8')) : { version: 1 };
  return parseConfig(raw ?? { version: 1 }, env);
}
