// SPEC-010: deterministic generator for the `acme-ui` sample monorepo.
// Run: node tools/acme-ui-generator/generate.ts [--out examples/acme-ui] [--seed 42] [--owners-group <gitlab-group>]
// The output is a consumer of ci-release-agent, never part of the framework.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

// ---------- args ----------
const args = process.argv.slice(2);
const arg = (name: string, fallback: string): string => {
  const i = args.indexOf(`--${name}`);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
};
const OUT = resolve(arg('out', 'examples/acme-ui'));
const SEED = Number(arg('seed', '42'));
const OWNERS_GROUP = arg('owners-group', '');
const PIPELINE = arg('pipeline', 'baseline'); // baseline (serial 8-stage shape) | optimised (ci-release-agent component)
const CRA_VERSION = arg('cra-version', '1.4.1');
const GROUP = arg('gitlab-group', process.env.CRA_GITLAB_GROUP ?? 'your-group'); // GitLab group that hosts ci-release-agent

// ---------- pinned toolchain (verified 2026-11-30, each >= 3 days old per ADR-0018; TS 6 because nx + typescript-eslint require < 7) ----------
const V = {
  pnpm: '11.28.5',
  nx: '24.0.7',
  nxEslint: '24.0.7',
  vite: '8.4.0',
  vitest: '5.1.2',
  playwright: '1.65.1',
  typescript: '6.0.3',
  oxlint: '1.95.0',
  oxfmt: '0.80.0',
  eslint: '10.15.0',
  eslintJs: '10.0.1',
  tseslint: '8.74.0',
  prettier: '3.10.1',
  eslintConfigPrettier: '10.1.8',
  typesNode: '26.6.11',
  lefthook: '2.2.4',
};

// ---------- deterministic RNG ----------
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rng = mulberry32(SEED);
const between = (lo: number, hi: number): number => lo + Math.floor(rng() * (hi - lo + 1));

// ---------- project graph (SPEC-010 R-2, R-3, R-7) ----------
type Kind = 'app' | 'lib';
interface Proj {
  name: string; // folder + package suffix
  kind: Kind;
  team: string;
  deps: string[];
  restricted?: boolean; // access:restricted lib
  trusted?: boolean; // may depend on restricted libs (the Nx rule checks transitive deps, so apps that ship them too)
  mfe?: boolean; // micro-frontend (lib-mode entry) vs host shell
}

const libs: Proj[] = [
  // platform core (design-tokens is the hub: every app reaches it through ui-kit)
  { name: 'design-tokens', kind: 'lib', team: 'platform', deps: [] },
  { name: 'ui-kit', kind: 'lib', team: 'platform', deps: ['design-tokens'] },
  { name: 'utils-core', kind: 'lib', team: 'platform', deps: [] },
  { name: 'utils-format', kind: 'lib', team: 'platform', deps: ['utils-core'] },
  { name: 'utils-date', kind: 'lib', team: 'platform', deps: ['utils-core'] },
  { name: 'utils-http', kind: 'lib', team: 'platform', deps: ['utils-core'] },
  { name: 'utils-validation', kind: 'lib', team: 'platform', deps: ['utils-core'] },
  { name: 'contracts', kind: 'lib', team: 'platform', deps: [] },
  { name: 'test-utils', kind: 'lib', team: 'platform', deps: [] },
  // restricted
  { name: 'auth-crypto', kind: 'lib', team: 'identity', deps: ['utils-core'], restricted: true },
  // data clients
  { name: 'client-catalog', kind: 'lib', team: 'catalog', deps: ['utils-http', 'contracts', 'utils-validation'] },
  { name: 'client-orders', kind: 'lib', team: 'checkout', deps: ['utils-http', 'contracts', 'utils-validation'] },
  { name: 'client-account', kind: 'lib', team: 'identity', deps: ['utils-http', 'contracts'] },
  { name: 'client-search', kind: 'lib', team: 'search', deps: ['utils-http', 'contracts'] },
  { name: 'client-cart', kind: 'lib', team: 'cart', deps: ['utils-http', 'contracts'] },
  { name: 'client-support', kind: 'lib', team: 'support', deps: ['utils-http', 'contracts'] },
  // cross-cutting
  { name: 'state', kind: 'lib', team: 'platform', deps: ['utils-core'] },
  { name: 'i18n', kind: 'lib', team: 'engagement', deps: ['utils-format'] },
  { name: 'analytics', kind: 'lib', team: 'growth', deps: ['utils-http', 'contracts'] },
  { name: 'feature-flags', kind: 'lib', team: 'growth', deps: ['utils-http'] },
  // features
  { name: 'feature-product-card', kind: 'lib', team: 'catalog', deps: ['ui-kit', 'client-catalog', 'i18n'] },
  { name: 'feature-cart-drawer', kind: 'lib', team: 'cart', deps: ['ui-kit', 'client-cart', 'state'] },
  { name: 'feature-checkout-flow', kind: 'lib', team: 'checkout', deps: ['ui-kit', 'client-orders', 'client-cart'] },
  { name: 'feature-profile', kind: 'lib', team: 'identity', deps: ['ui-kit', 'client-account', 'auth-crypto'], trusted: true },
  { name: 'feature-search-bar', kind: 'lib', team: 'search', deps: ['ui-kit', 'client-search', 'analytics'] },
  { name: 'feature-order-history', kind: 'lib', team: 'orders', deps: ['ui-kit', 'client-orders', 'utils-date'] },
  { name: 'feature-support-chat', kind: 'lib', team: 'support', deps: ['ui-kit', 'client-support', 'i18n'] },
  { name: 'feature-admin-tables', kind: 'lib', team: 'admin', deps: ['ui-kit', 'utils-format'] },
  // diamond: recommendations -> catalog + search -> utils-http
  { name: 'feature-recommendations', kind: 'lib', team: 'growth', deps: ['ui-kit', 'client-catalog', 'client-search', 'analytics'] },
  { name: 'feature-payments', kind: 'lib', team: 'payments', deps: ['ui-kit', 'client-orders', 'auth-crypto', 'feature-flags'], trusted: true },
  { name: 'feature-notifications', kind: 'lib', team: 'engagement', deps: ['ui-kit', 'state', 'i18n'] },
];

const apps: Proj[] = [
  { name: 'shell', kind: 'app', team: 'platform', deps: ['ui-kit', 'state', 'i18n', 'analytics', 'feature-flags', 'feature-notifications'] },
  // 5-level chain: checkout -> feature-checkout-flow -> client-orders -> utils-http -> utils-core
  { name: 'checkout', kind: 'app', team: 'checkout', deps: ['ui-kit', 'feature-checkout-flow', 'feature-payments', 'feature-cart-drawer'], mfe: true, trusted: true },
  { name: 'catalog', kind: 'app', team: 'catalog', deps: ['ui-kit', 'feature-product-card', 'feature-recommendations'], mfe: true },
  { name: 'account', kind: 'app', team: 'identity', deps: ['ui-kit', 'feature-profile', 'feature-order-history'], mfe: true, trusted: true },
  { name: 'search', kind: 'app', team: 'search', deps: ['ui-kit', 'feature-search-bar', 'feature-product-card'], mfe: true },
  { name: 'cart', kind: 'app', team: 'cart', deps: ['ui-kit', 'feature-cart-drawer', 'feature-recommendations'], mfe: true },
  { name: 'orders', kind: 'app', team: 'orders', deps: ['ui-kit', 'feature-order-history'], mfe: true },
  { name: 'support', kind: 'app', team: 'support', deps: ['ui-kit', 'feature-support-chat'], mfe: true },
  { name: 'admin', kind: 'app', team: 'admin', deps: ['ui-kit', 'feature-admin-tables', 'feature-flags'], mfe: true },
];

const all: Proj[] = [...libs, ...apps];
const byName = new Map(all.map((p) => [p.name, p]));
for (const p of all) for (const d of p.deps) if (!byName.has(d)) throw new Error(`${p.name} -> unknown ${d}`);

// ---------- workload model (SPEC-010 R-5). Baseline wall-clock targets at nx --parallel=3 ----------
const PAR = 3;
const TARGET_MS = {
  typecheck: 5 * 60_000,
  test: 8 * 60_000,
  build: 8 * 60_000,
  contract: 2 * 60_000,
  e2e: 8 * 60_000, // e2e runs one app at a time in the baseline
};
// Tool-speed ratios are published vendor/benchmark claims; we model them, then measure the real tools on top.
const ROOT_PAD = {
  lint: { eslint: 3 * 60_000, oxlint: Math.round((3 * 60_000) / 50) },
  format: { prettier: 60_000, oxfmt: Math.round(60_000 / 30) },
};

function distribute(totalMs: number, weights: Map<string, number>): Map<string, number> {
  const jitter = new Map([...weights].map(([k, w]) => [k, w * (0.75 + rng() * 0.5)]));
  const sum = [...jitter.values()].reduce((a, b) => a + b, 0);
  return new Map([...jitter].map(([k, w]) => [k, Math.round((totalMs * w) / sum)]));
}
const codeProjects = all.map((p) => p.name);
const typecheckMs = distribute(TARGET_MS.typecheck * PAR, new Map(codeProjects.map((n) => [n, byName.get(n)!.kind === 'app' ? 2 : 1])));
const buildMs = distribute(TARGET_MS.build * PAR, new Map(codeProjects.map((n) => [n, byName.get(n)!.kind === 'app' ? 3 : 1])));
const testBudget = distribute(TARGET_MS.test * PAR, new Map(codeProjects.map((n) => [n, 1])));
const contractMs = distribute(TARGET_MS.contract * PAR, new Map(apps.filter((a) => a.mfe).map((a) => [a.name, 1])));
const e2eBudget = distribute(TARGET_MS.e2e, new Map(apps.map((a) => [a.name, 1])));

interface Work { typecheck: number; build: number; tests: number; testPerTestMs: number; contract?: number; e2eTests?: number; e2ePerTestMs?: number }
const work = new Map<string, Work>();
for (const n of codeProjects) {
  const tests = between(6, 14);
  work.set(n, {
    typecheck: typecheckMs.get(n)!,
    build: buildMs.get(n)!,
    tests,
    testPerTestMs: Math.round(testBudget.get(n)! / tests),
  });
}
for (const a of apps) {
  const w = work.get(a.name)!;
  if (a.mfe) w.contract = contractMs.get(a.name)!;
  w.e2eTests = between(6, 10);
  w.e2ePerTestMs = Math.round(e2eBudget.get(a.name)! / w.e2eTests);
}

// ---------- file writing ----------
const files = new Map<string, string>();
const put = (path: string, content: string): void => {
  files.set(path, content.endsWith('\n') ? content : content + '\n');
};
const json = (v: unknown): string => JSON.stringify(v, null, 2);
const pkgName = (n: string): string => `@acme/${n}`;
const camel = (n: string): string => n.replace(/-([a-z])/g, (_, c: string) => c.toUpperCase());
const dirOf = (p: Proj): string => (p.kind === 'app' ? `apps/${p.name}` : `libs/${p.name}`);
const tagsOf = (p: Proj): string[] => {
  const t = [`type:${p.kind}`, `scope:team-${p.team}`, p.trusted ? 'trust:restricted-allowed' : 'trust:public'];
  if (p.restricted) t.push('access:restricted');
  return t;
};

// ----- root -----
put(
  'package.json',
  json({
    name: 'acme-ui',
    private: true,
    type: 'module',
    packageManager: `pnpm@${V.pnpm}`,
    engines: { node: '>=24' },
    scripts: {
      lint: 'node scripts/pad.mjs lint oxlint && oxlint .',
      'lint:eslint': 'node scripts/pad.mjs lint eslint && nx show projects > /dev/null && eslint .',
      format: 'node scripts/pad.mjs format oxfmt && oxfmt --check .',
      'format:prettier': 'node scripts/pad.mjs format prettier && prettier --check .',
      'format:write': 'prettier --write .',
      // nx show projects first: @nx/enforce-module-boundaries silently skips without a project graph.
      boundaries: 'nx show projects > /dev/null && eslint -c eslint.boundaries.config.mjs .',
      'contract:all': 'node scripts/contract-check.mjs --all',
      manifest: 'node scripts/make-manifest.mjs',
    },
    devDependencies: {
      '@eslint/js': V.eslintJs,
      '@nx/eslint-plugin': V.nxEslint,
      '@playwright/test': V.playwright,
      '@types/node': V.typesNode,
      eslint: V.eslint,
      'eslint-config-prettier': V.eslintConfigPrettier,
      lefthook: V.lefthook,
      nx: V.nx,
      oxfmt: V.oxfmt,
      oxlint: V.oxlint,
      prettier: V.prettier,
      typescript: V.typescript,
      'typescript-eslint': V.tseslint,
      vite: V.vite,
      vitest: V.vitest,
    },
  }),
);

put(
  'pnpm-workspace.yaml',
  `packages:
  - apps/*
  - libs/*
  - e2e/*

# ADR-0018: supply chain.
# Install scripts are blocked unless listed here (pnpm 11 \`allowBuilds\`; pnpm 10 called it onlyBuiltDependencies).
allowBuilds:
  nx: true
  lefthook: true # installs the git hooks (ADR-0013)
# New versions must be at least 3 days old (minutes).
minimumReleaseAge: 4320
`,
);

put(
  'nx.json',
  json({
    $schema: './node_modules/nx/schemas/nx-schema.json',
    neverConnectToCloud: true,
    namedInputs: {
      sharedGlobals: [
        '{workspaceRoot}/tsconfig.base.json',
        '{workspaceRoot}/acme.workload.json',
        '{workspaceRoot}/scripts/**/*',
        { runtime: 'node --version' },
      ],
      default: ['{projectRoot}/**/*', 'sharedGlobals'],
      production: ['default', '!{projectRoot}/**/*.test.ts', '!{projectRoot}/test-results/**/*'],
    },
    targetDefaults: {
      build: { dependsOn: ['^build'], inputs: ['production', '^production'], outputs: ['{projectRoot}/dist'], cache: true },
      typecheck: { inputs: ['default', '^production'], cache: true },
      test: { inputs: ['default', '^production'], cache: true },
      contract: { dependsOn: ['build'], inputs: ['production', '^production'], cache: true },
      e2e: { cache: false },
    },
  }),
);

put(
  'tsconfig.base.json',
  json({
    compilerOptions: {
      target: 'ES2022',
      module: 'ESNext',
      moduleResolution: 'bundler',
      lib: ['ES2022', 'DOM'],
      strict: true,
      noEmit: true,
      skipLibCheck: true,
      isolatedModules: true,
      verbatimModuleSyntax: true,
      allowImportingTsExtensions: true,
      types: [],
    },
  }),
);

put('.gitignore', ['node_modules/', 'dist/', '.nx/', 'test-results/', 'playwright-report/', '.env', ''].join('\n'));
put('.prettierrc.json', json({ singleQuote: true }));
put('.prettierignore', ['pnpm-lock.yaml', '**/dist', '.nx', '**/test-results', '**/playwright-report', ''].join('\n'));
// ADR-0006: oxfmt keeps Prettier output; same options, print width stated explicitly.
// sortPackageJson off: Oxfmt sorts package.json keys by default, Prettier doesn't (found on this repo, ADR-0006).
put('.oxfmtrc.json', json({ printWidth: 80, singleQuote: true, sortPackageJson: false }));
put(
  '.oxlintrc.json',
  json({
    categories: { correctness: 'error' },
    ignorePatterns: ['**/dist/**', '**/.nx/**', '**/test-results/**', '**/playwright-report/**'],
  }),
);

const ignores = `{ ignores: ['**/dist/**', '**/.nx/**', '**/test-results/**', '**/playwright-report/**', '**/node_modules/**'] }`;
const depConstraints = `[
  { sourceTag: 'type:app', onlyDependOnLibsWithTags: ['type:lib'] },
  { sourceTag: 'type:lib', onlyDependOnLibsWithTags: ['type:lib'] },
  { sourceTag: 'trust:public', notDependOnLibsWithTags: ['access:restricted'] },
]`;
const securityRules = `  'no-eval': 'error',
  'no-implied-eval': 'error',
  'no-new-func': 'error',
  'no-restricted-syntax': [
    'error',
    { selector: "AssignmentExpression[left.property.name='innerHTML']", message: 'Unsafe HTML sink (ADR-0006)' },
    { selector: "AssignmentExpression[left.property.name='outerHTML']", message: 'Unsafe HTML sink (ADR-0006)' },
    { selector: "CallExpression[callee.property.name='insertAdjacentHTML']", message: 'Unsafe HTML sink (ADR-0006)' },
  ],`;
const nodeGlobals = `{ process: 'readonly', console: 'readonly', URL: 'readonly', setTimeout: 'readonly' }`;

// Baseline: full ESLint (what teams run today).
put(
  'eslint.config.mjs',
  `// Baseline lint: full ESLint + typescript-eslint + Nx module boundaries + security rules.
import js from '@eslint/js';
import tseslint from 'typescript-eslint';
import nx from '@nx/eslint-plugin';
import prettier from 'eslint-config-prettier';
import { defineConfig } from 'eslint/config';

export default defineConfig(
  ${ignores},
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    plugins: { '@nx': nx },
    rules: {
      '@nx/enforce-module-boundaries': ['error', { depConstraints: ${depConstraints} }],
      ${securityRules}
    },
  },
  { files: ['**/*.mjs'], languageOptions: { globals: ${nodeGlobals} } },
  prettier,
);
`,
);

// Optimised: the small ESLint pass (ADR-0006) next to Oxlint.
put(
  'eslint.boundaries.config.mjs',
  `// Small ESLint pass (ADR-0006): only what Oxlint can't run. Module boundaries + security sinks.
import tseslint from 'typescript-eslint';
import nx from '@nx/eslint-plugin';
import { defineConfig } from 'eslint/config';

export default defineConfig(
  ${ignores},
  {
    files: ['**/*.ts'],
    languageOptions: { parser: tseslint.parser },
    plugins: { '@nx': nx },
    rules: {
      '@nx/enforce-module-boundaries': ['error', { depConstraints: ${depConstraints} }],
      ${securityRules}
    },
  },
);
`,
);

// ----- ci-release-agent config (SPEC-001). Only what differs from the defaults. -----
put(
  'release-agent.config.yml',
  `# ci-release-agent config (SPEC-001). Everything else uses defaults.
version: 1
apps:
  shell: '@acme/shell'
  metadataFile: acme.mfe.json
cache:
  url: http://cacheiro.example.internal:8090
deploy:
  endpoint: http://s3.example.internal:9000
  publicBaseUrl: http://edge.example.internal
artifacts:
  url: http://jfrog.example.internal:8081
  repo: fe-generic-local
signing:
  publicKeyFile: cra-signing.pub.pem
registry:
  npm: http://npm-proxy.example.internal:4873
  internalScopes: ['@acme']
gitlab:
  tier: free # gitlab.com Free: no merge train → mergeStrategy auto = up-to-date (ADR-0023)
`,
);

// ----- local hooks (ADR-0013): fast feedback; CI stays the gate. Skip with LEFTHOOK=0 or --no-verify. -----
put(
  'lefthook.yml',
  `# ADR-0013: fast local feedback; CI stays authoritative (it re-checks everything, cheaply, from the cache).
# Budgets: pre-commit <= 5 s, pre-push <= 60 s on a typical change. Skip: LEFTHOOK=0 git commit ... or --no-verify.
# Tip: export NX_SELF_HOSTED_REMOTE_CACHE_SERVER + a read-only token to reuse CI results locally.
pre-commit:
  parallel: true
  commands:
    lint:
      glob: '*.{ts,tsx,js,mjs}'
      run: pnpm exec oxlint {staged_files}
    format:
      glob: '*.{ts,tsx,js,mjs,json,md,yml,yaml}'
      run: pnpm exec oxfmt {staged_files} && git add {staged_files}
      stage_fixed: true
    secrets:
      run: command -v gitleaks >/dev/null && gitleaks git --staged --redact --no-banner || echo "gitleaks not installed locally; CI runs it"
pre-push:
  commands:
    affected:
      run: pnpm exec nx affected -t typecheck test --base=origin/main --parallel=4
`,
);

// ----- Renovate (ADR-0014): self-hosted CLI, grouped, scheduled, capped, release age. No auto-merge: a developer
// reviews and merges every MR. Rebases happen only inside the night schedule, so MRs are green each morning. -----
put(
  'renovate.json',
  json({
    $schema: 'https://docs.renovatebot.com/renovate-schema.json',
    extends: ['config:recommended'],
    timezone: 'UTC',
    schedule: ['after 10pm every weekday', 'before 5am every weekday', 'every weekend'],
    prConcurrentLimit: 5,
    prHourlyLimit: 2,
    minimumReleaseAge: '3 days',
    rangeStrategy: 'pin',
    labels: ['renovate'],
    automerge: false,
    rebaseWhen: 'behind-base-branch',
    updateNotScheduled: false,
    reviewersFromCodeOwners: true,
    packageRules: [
      { groupName: 'nx', matchPackageNames: ['nx', '@nx/**'] },
      { groupName: 'vite + vitest', matchPackageNames: ['vite', 'vitest', '@vitest/**'] },
      { groupName: 'lint + format', matchPackageNames: ['oxlint', 'oxfmt', 'eslint', '@eslint/**', 'typescript-eslint', 'eslint-config-prettier', 'prettier'] },
      { groupName: 'playwright', matchPackageNames: ['@playwright/test'] },
      { description: 'Majors need a human to approve on the dependency dashboard', matchUpdateTypes: ['major'], dependencyDashboardApproval: true },
    ],
    vulnerabilityAlerts: { enabled: true, labels: ['security'], schedule: ['at any time'], minimumReleaseAge: null },
  }),
);

// ----- workload doc + pad script -----
const workloadDoc: Record<string, unknown> = {
  notes: [
    'Simulated workload so a small sample repo behaves like a large one in CI (disclosed in the deck).',
    'Each task sleeps for the listed ms before running the real tool. Cached tasks skip it, like real work.',
    'ACME_WORKLOAD_SCALE (default 1) scales all padding. ACME_PAD=0 disables it (local dev).',
    'Lint/format ratios model published speed-ups (Oxlint ~50x ESLint, Oxfmt ~30x Prettier).',
  ],
  baselineTargetsMs: { ...TARGET_MS, lint: ROOT_PAD.lint.eslint, format: ROOT_PAD.format.prettier, nxParallel: PAR },
  root: ROOT_PAD,
  packages: Object.fromEntries([...work].map(([n, w]) => [pkgName(n), w])),
};
put('acme.workload.json', json(workloadDoc));

put(
  'scripts/pad.mjs',
  `// Simulated workload (see acme.workload.json). Usage: node scripts/pad.mjs <kind> [tool]
import { readFileSync } from 'node:fs';

const [kind, tool] = process.argv.slice(2);
if (process.env.ACME_PAD === '0') process.exit(0);
const workload = JSON.parse(readFileSync(new URL('../acme.workload.json', import.meta.url), 'utf8'));
const scale = Number(process.env.ACME_WORKLOAD_SCALE ?? '1');
let ms = 0;
if (kind === 'lint' || kind === 'format') {
  ms = workload.root[kind][tool] ?? 0;
} else {
  const name = JSON.parse(readFileSync('package.json', 'utf8')).name;
  ms = workload.packages[name]?.[kind] ?? 0;
}
ms = Math.round(ms * scale);
if (ms > 0) {
  console.log(\`[pad] \${kind}\${tool ? ':' + tool : ''} \${ms}ms (simulated workload)\`);
  await new Promise((resolve) => setTimeout(resolve, ms));
}
`,
);

put(
  'scripts/make-manifest.mjs',
  `// Writes apps/shell/dist/manifest.json for a preview (SPEC-005 shape, simplified for the baseline).
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync, writeFileSync } from 'node:fs';

const env = process.argv.includes('--env') ? process.argv[process.argv.indexOf('--env') + 1] : 'preview-local';
const components = {};
for (const app of readdirSync('apps')) {
  const metaPath = \`apps/\${app}/acme.mfe.json\`;
  if (!existsSync(metaPath)) continue;
  const meta = JSON.parse(readFileSync(metaPath, 'utf8'));
  const entry = \`apps/\${app}/dist/entry.js\`;
  const integrity = existsSync(entry)
    ? 'sha384-' + createHash('sha384').update(readFileSync(entry)).digest('base64')
    : null;
  components[app] = { route: meta.route, entryUrl: \`../\${app}/entry.js\`, integrity };
}
const manifest = { schemaVersion: 1, environment: env, components };
writeFileSync('apps/shell/dist/manifest.json', JSON.stringify(manifest, null, 2) + '\\n');
console.log(\`manifest: \${Object.keys(components).length} components -> apps/shell/dist/manifest.json\`);
`,
);

put(
  'scripts/contract-check.mjs',
  `// Contract checks between packages (stage 6 of the original pipeline).
// Per app: the built MFE entry exposes mount(el). --all: routes are unique across MFEs.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';

const fail = (msg) => {
  console.error('contract: FAIL ' + msg);
  process.exit(1);
};

if (process.argv.includes('--all')) {
  const seen = new Map();
  for (const app of readdirSync('apps')) {
    const p = \`apps/\${app}/acme.mfe.json\`;
    if (!existsSync(p)) continue;
    const { route } = JSON.parse(readFileSync(p, 'utf8'));
    if (seen.has(route)) fail(\`route "\${route}" used by \${seen.get(route)} and \${app}\`);
    seen.set(route, app);
  }
  console.log(\`contract: \${seen.size} routes unique\`);
} else {
  const meta = JSON.parse(readFileSync('acme.mfe.json', 'utf8'));
  const entry = resolve('dist/entry.js');
  if (!existsSync(entry)) fail('dist/entry.js missing (build first)');
  const mod = await import(pathToFileURL(entry).href);
  if (typeof mod[meta.exposes] !== 'function') fail(\`entry does not export \${meta.exposes}()\`);
  console.log(\`contract: \${meta.route} exposes \${meta.exposes}()\`);
}
`,
);

// ----- libs -----
const scaleExpr = `(globalThis as { process?: { env?: Record<string, string | undefined> } }).process?.env`;
for (const p of libs) {
  const dir = dirOf(p);
  const fn = camel(p.name);
  const deps = p.deps;
  const w = work.get(p.name)!;
  put(
    `${dir}/package.json`,
    json({
      name: pkgName(p.name),
      version: '0.0.0',
      private: true,
      type: 'module',
      exports: { '.': './src/index.ts' },
      scripts: {
        build: 'node ../../scripts/pad.mjs build && vite build',
        typecheck: 'node ../../scripts/pad.mjs typecheck && tsc -p tsconfig.json',
        test: 'vitest run',
      },
      dependencies: Object.fromEntries(deps.map((d) => [pkgName(d), 'workspace:*'])),
      devDependencies: p.name === 'test-utils' ? {} : { [pkgName('test-utils')]: 'workspace:*' },
      nx: { tags: tagsOf(p) },
    }),
  );
  put(`${dir}/tsconfig.json`, json({ extends: '../../tsconfig.base.json', include: ['src'] }));
  put(
    `${dir}/vite.config.ts`,
    `import { defineConfig } from 'vitest/config';

export default defineConfig({
  build: {
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: 'index' },
    rollupOptions: { external: [/^@acme\\//] },
    emptyOutDir: true,
  },
  // testTimeout: simulated per-test work reaches ~5.7s; Vitest's 5s default would fail it (found in the first CI run).
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    // JUnit in CI → GitLab MR test widget (SPEC-009 R-2)
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/junit.xml' },
  },
});
`,
  );
  const imports = deps.map((d) => `import { ${camel(d)} } from '${pkgName(d)}';`).join('\n');
  const body =
    p.name === 'test-utils'
      ? `const env = ${scaleExpr};

/** Simulated per-test work (acme.workload.json). ACME_PAD=0 disables it. */
export async function padMs(ms: number): Promise<void> {
  if (env?.ACME_PAD === '0') return;
  const scale = Number(env?.ACME_WORKLOAD_SCALE ?? '1');
  await new Promise((resolve) => setTimeout(resolve, Math.round(ms * scale)));
}

export function testUtils(input: string): string {
  return \`test-utils(\${input})\`;
}
`
      : `${imports}${imports ? '\n\n' : ''}export const NAME = '${p.name}';

export function ${fn}(input: string): string {
  const parts: string[] = [NAME, input];
${deps.map((d) => `  parts.push(${camel(d)}(input));`).join('\n')}
  return parts.join('|');
}
`;
  put(`${dir}/src/index.ts`, body);
  const testImport = p.name === 'test-utils' ? `import { padMs, testUtils } from './index.ts';` : `import { padMs } from '@acme/test-utils';\nimport { ${fn} } from './index.ts';`;
  const call = p.name === 'test-utils' ? 'testUtils' : fn;
  const cases = Array.from({ length: w.tests }, (_, i) =>
    `  it('case ${i + 1}', async () => {
    await padMs(PER_TEST_MS);
    expect(${call}('case-${i + 1}')).toContain('case-${i + 1}');
  });`,
  ).join('\n\n');
  put(
    `${dir}/src/index.test.ts`,
    `import { describe, expect, it } from 'vitest';
${testImport}

const PER_TEST_MS = ${w.testPerTestMs};

describe('${p.name}', () => {
${cases}
});
`,
  );
}

// ----- apps -----
for (const a of apps) {
  const dir = dirOf(a);
  const w = work.get(a.name)!;
  const imports = a.deps.map((d) => `import { ${camel(d)} } from '${pkgName(d)}';`).join('\n');
  const describe = `export function describeApp(input: string): string {
  return [APP, ${a.deps.map((d) => `${camel(d)}(input)`).join(', ')}].join(' > ');
}`;
  put(
    `${dir}/package.json`,
    json({
      name: pkgName(a.name),
      version: '0.0.0',
      private: true,
      type: 'module',
      scripts: {
        build: 'node ../../scripts/pad.mjs build && vite build',
        typecheck: 'node ../../scripts/pad.mjs typecheck && tsc -p tsconfig.json',
        test: 'vitest run',
        ...(a.mfe ? { contract: 'node ../../scripts/pad.mjs contract && node ../../scripts/contract-check.mjs' } : {}),
      },
      dependencies: Object.fromEntries(a.deps.map((d) => [pkgName(d), 'workspace:*'])),
      devDependencies: { [pkgName('test-utils')]: 'workspace:*' },
      nx: { tags: tagsOf(a) },
    }),
  );
  put(`${dir}/tsconfig.json`, json({ extends: '../../tsconfig.base.json', include: ['src'] }));
  if (a.mfe) {
    put(`${dir}/acme.mfe.json`, json({ route: a.name, exposes: 'mount' }));
    put(
      `${dir}/vite.config.ts`,
      `import { defineConfig } from 'vitest/config';

// Micro-frontend: one ESM entry that exposes mount(el). Workspace libs are bundled in.
export default defineConfig({
  build: {
    lib: { entry: 'src/index.ts', formats: ['es'], fileName: 'entry' },
    emptyOutDir: true,
  },
  // testTimeout: simulated per-test work reaches ~5.7s; Vitest's 5s default would fail it (found in the first CI run).
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    // JUnit in CI → GitLab MR test widget (SPEC-009 R-2)
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/junit.xml' },
  },
});
`,
    );
    put(
      `${dir}/src/index.ts`,
      `${imports}

export const APP = '${a.name}';

${describe}

export function mount(el: HTMLElement): void {
  const title = document.createElement('h1');
  title.textContent = \`acme \${APP}\`;
  title.dataset.testid = 'mfe-title';
  const detail = document.createElement('p');
  detail.textContent = describeApp('render');
  el.replaceChildren(title, detail);
}
`,
    );
  } else {
    // host shell
    put(
      `${dir}/vite.config.ts`,
      `import { defineConfig } from 'vitest/config';

// Host shell: loads MFEs listed in ./manifest.json. Relative base so it works under any preview prefix.
export default defineConfig({
  base: './',
  build: { emptyOutDir: true },
  // testTimeout: simulated per-test work reaches ~5.7s; Vitest's 5s default would fail it (found in the first CI run).
  test: {
    include: ['src/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    // JUnit in CI → GitLab MR test widget (SPEC-009 R-2)
    reporters: process.env.CI ? ['default', 'junit'] : ['default'],
    outputFile: { junit: 'test-results/junit.xml' },
  },
});
`,
    );
    put(
      `${dir}/index.html`,
      `<!doctype html>
<html lang="en">
  <head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <title>acme shell</title>
  </head>
  <body>
    <main id="app"></main>
    <script type="module" src="/src/main.ts"></script>
  </body>
</html>
`,
    );
    put(
      `${dir}/src/index.ts`,
      `${imports}

export const APP = 'shell';

${describe}

export interface ManifestEntry {
  route: string;
  entryUrl: string;
}

export function findEntry(
  components: Record<string, ManifestEntry>,
  route: string,
): ManifestEntry | undefined {
  return Object.values(components).find((c) => c.route === route);
}
`,
    );
    put(
      `${dir}/src/main.ts`,
      `import { findEntry, type ManifestEntry } from './index.ts';

interface Manifest {
  components: Record<string, ManifestEntry>;
}

async function boot(): Promise<void> {
  const root = document.getElementById('app');
  if (!root) return;
  const manifest = (await (await fetch('./manifest.json')).json()) as Manifest;
  const route = new URLSearchParams(location.search).get('route') ?? 'catalog';
  const entry = findEntry(manifest.components, route);
  if (!entry) {
    root.textContent = \`unknown route: \${route}\`;
    return;
  }
  const url = new URL(entry.entryUrl, location.href).href;
  const mod = (await import(/* @vite-ignore */ url)) as {
    mount: (el: HTMLElement) => void;
  };
  mod.mount(root);
}

void boot();
`,
    );
  }
  const cases = Array.from({ length: w.tests }, (_, i) =>
    `  it('case ${i + 1}', async () => {
    await padMs(PER_TEST_MS);
    expect(describeApp('case-${i + 1}')).toContain('${a.name}');
  });`,
  ).join('\n\n');
  put(
    `${dir}/src/index.test.ts`,
    `import { describe, expect, it } from 'vitest';
import { padMs } from '@acme/test-utils';
import { describeApp } from './index.ts';

const PER_TEST_MS = ${w.testPerTestMs};

describe('${a.name}', () => {
${cases}
});
`,
  );

  // ----- e2e project per app -----
  const e2eDir = `e2e/${a.name}-e2e`;
  const route = a.mfe ? a.name : 'catalog';
  const expected = a.mfe ? `acme ${a.name}` : 'acme catalog';
  put(
    `${e2eDir}/package.json`,
    json({
      name: pkgName(`${a.name}-e2e`),
      version: '0.0.0',
      private: true,
      type: 'module',
      scripts: { e2e: 'playwright test' },
      devDependencies: { '@playwright/test': V.playwright },
      nx: {
        tags: ['type:e2e', `scope:team-${a.team}`, 'trust:public'],
        implicitDependencies: [pkgName(a.name), pkgName('shell')],
      },
    }),
  );
  put(
    `${e2eDir}/playwright.config.ts`,
    `import { defineConfig, devices } from '@playwright/test';

export default defineConfig({
  testDir: './tests',
  retries: process.env.CI ? 1 : 0,
  workers: 1,
  reporter: process.env.CI
    ? [['list'], ['junit', { outputFile: 'test-results/junit.xml' }]]
    : 'list',
  use: {
    baseURL: process.env.PREVIEW_URL ?? 'http://localhost:8080/preview/local/shell/',
    trace: 'retain-on-failure',
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
`,
  );
  const scale = `process.env.ACME_PAD === '0' ? 0 : Number(process.env.ACME_WORKLOAD_SCALE ?? '1')`;
  const journeys = Array.from({ length: (w.e2eTests ?? 6) - 1 }, (_, i) => {
    const flaky = a.name === 'checkout' && i === 0;
    return `test('${a.name} journey ${i + 1}${flaky ? ' @flaky-demo' : ''}', async ({ page }) => {
  await page.goto('./index.html?route=${route}');
  await expect(page.getByTestId('mfe-title')).toBeVisible();
  await page.waitForTimeout(PAD_MS);${
    flaky
      ? `
  // SPEC-010 R-6: deliberately flaky. Fails only on the first attempt (so a retry passes: a real flake), ~20% of runs.
  // ACME_FLAKY_RATE=1 forces it, for the demo.
  if (test.info().retry === 0 && Math.random() < Number(process.env.ACME_FLAKY_RATE ?? '0.2')) throw new Error('simulated flaky failure');`
      : ''
  }
});`;
  }).join('\n\n');
  put(
    `${e2eDir}/tests/${a.name}.spec.ts`,
    `import { expect, test } from '@playwright/test';

const PAD_MS = Math.round(${w.e2ePerTestMs} * (${scale}));

test('@smoke ${a.name} renders', async ({ page }) => {
  await page.goto('./index.html?route=${route}');
  await expect(page.getByTestId('mfe-title')).toHaveText('${expected}');
});

${journeys}
`,
  );
}

// ----- CODEOWNERS (R-7) -----
const owners = all
  .map((p) => {
    const line = `/${dirOf(p)}/ ${OWNERS_GROUP ? `@${OWNERS_GROUP}/` : ''}team-${p.team}`;
    return OWNERS_GROUP ? line : `# ${line}`;
  })
  .join('\n');
put(
  '.gitlab/CODEOWNERS',
  `# One owner team per project (12 teams). Regenerate with --owners-group <your-gitlab-group> to activate.
${owners}
`,
);

// ----- optimised pipeline: adopt ci-release-agent with one include (SPEC-006) -----
const optimisedCi = `# OPTIMISED pipeline: ci-release-agent plans the minimum safe work per change (SPEC-002)
# and runs it as a DAG child pipeline on cached results. Roll back = restore the baseline file.
include:
  - component: $CI_SERVER_FQDN/${GROUP}/ci-release-agent/fe-pipeline@${CRA_VERSION}
    inputs:
      runner-tag: acme-local
      image: cra-runner:${CRA_VERSION}

variables:
  npm_config_registry: http://npm-proxy.example.internal:4873
`;

// ----- baseline pipeline: the serial "before" shape -----
const mfeApps = apps.map((a) => a.name).join(' ');
put(
  PIPELINE === 'optimised' ? '.cra-baseline.gitlab-ci.yml' : '.gitlab-ci.yml',
  `# BASELINE pipeline: the "before" shape: eight serial stages.
# Serial stages, no caching, every MR runs everything. Replaced by ci-release-agent on Day 2.
workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH

variables:
  npm_config_registry: http://npm-proxy.example.internal:4873
  NX_NO_CLOUD: "true"
  NX_DAEMON: "false"
  DO_NOT_TRACK: "1"
  PNPM_VERSION: "${V.pnpm}"
  PREVIEW_BASE: http://edge.example.internal/preview

default:
  image: node:26-bookworm-slim
  tags: [acme-local]
  before_script:
    - npm install -g pnpm@\${PNPM_VERSION} --silent
    - pnpm install --frozen-lockfile

stages: [install, lint, typecheck, test, build, contract, deploy, e2e]

install:
  stage: install
  script:
    - pnpm list --depth -1

lint:
  stage: lint
  script:
    - pnpm run lint:eslint
    - pnpm run format:prettier

typecheck:
  stage: typecheck
  script:
    - pnpm nx run-many -t typecheck --skip-nx-cache --parallel=${PAR}

test:
  stage: test
  script:
    - pnpm nx run-many -t test --skip-nx-cache --parallel=${PAR}

build:
  stage: build
  script:
    - pnpm nx run-many -t build --skip-nx-cache --parallel=${PAR}
    - node scripts/make-manifest.mjs --env preview-\${CI_PIPELINE_IID}
  artifacts:
    paths: [apps/*/dist]
    expire_in: 1 day

contract:
  stage: contract
  script:
    - pnpm nx run-many -t contract --skip-nx-cache --exclude-task-dependencies --parallel=${PAR}
    - node scripts/contract-check.mjs --all

deploy_preview:
  stage: deploy
  image:
    name: amazon/aws-cli:2.42.2
    entrypoint: ['']
  variables:
    AWS_ACCESS_KEY_ID: $S3_ACCESS_KEY
    AWS_SECRET_ACCESS_KEY: $S3_SECRET_KEY
    AWS_DEFAULT_REGION: us-east-1
  before_script: []
  script:
    - for app in ${mfeApps}; do aws --endpoint-url http://s3.example.internal:9000 s3 sync "apps/$app/dist" "s3://previews/$CI_PIPELINE_IID/$app" --only-show-errors; done
  environment:
    name: review/$CI_COMMIT_REF_SLUG
    url: $PREVIEW_BASE/$CI_PIPELINE_IID/shell/index.html

e2e:
  stage: e2e
  image: mcr.microsoft.com/playwright:v${V.playwright}-noble
  variables:
    PREVIEW_URL: $PREVIEW_BASE/$CI_PIPELINE_IID/shell/
  script:
    - pnpm nx run-many -t e2e --parallel=1
  artifacts:
    when: always
    reports:
      junit: e2e/*/test-results/junit.xml
    paths: [e2e/*/test-results]
    expire_in: 7 days
`,
);

if (PIPELINE === 'optimised') put('.gitlab-ci.yml', optimisedCi);

const CRA_REPO = arg('cra-repo', 'https://github.com/karan95/ci-release-agent'); // where the cra docs live
const CRA_DOCS = `${CRA_REPO}/blob/main/docs`;
// cra 1.5.0 and later: one route to prod (ADR-0027). Older versions: main promotes manually, release/* is a second route.
const ONE_ROUTE = CRA_VERSION.localeCompare('1.5.0', undefined, { numeric: true }) >= 0;
const mainRows = ONE_ROUTE
  ? [
      '| main        | Affected checks and builds; writes the remote cache | publish → sign → **dev** (stops here) |',
      '| release candidate (`CRA_CANDIDATE=1` on main) | Builds nothing: promote to staging, full e2e on staging (no cache), record signed evidence | **staging**; manual **prod**, refused without the evidence |',
      '| `release/*` (hotfix only) | Everything, uncached; full e2e against staging; record evidence | **staging**; manual **prod** after the evidence |',
    ].join('\n')
  : [
      '| main        | Affected checks and builds; writes the remote cache | publish → sign → **dev**; manual **staging** and **prod** |',
      '| `release/*` | Everything, uncached; full e2e against staging | **staging**; manual **prod** after e2e passes |',
    ].join('\n');
const promoteBullet = ONE_ROUTE
  ? '- **Promote:** start a release candidate (Run pipeline on `main` with `CRA_CANDIDATE=1`). It promotes to staging, runs the full e2e and records signed evidence; the manual `promote prod` job is refused without it. A hotfix goes through a `release/*` branch.'
  : '- **Promote:** run the manual `promote staging` / `promote prod` jobs in a main or `release/*` pipeline.';
const ciSection =
  PIPELINE === 'optimised'
    ? `CI is **ci-release-agent (cra) ${CRA_VERSION}**, adopted with one include in \`.gitlab-ci.yml\` plus
\`release-agent.config.yml\`. For each change, cra plans the smallest safe set of jobs and runs them in parallel on cached
results. It posts one MR comment saying what broke. It builds each release once, signs it, and promotes the same files
dev → staging → prod.

| Pipeline    | What runs                                                                                                                                 | Deploys                                                      |
| ----------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| MR          | Lint, format, boundaries, secrets scan; typecheck, unit tests and build for affected projects; smoke e2e (affected e2e for risky changes) | Preview \`review/mr-<iid>\` (changed apps + the rest from dev) |
${mainRows}

The old 8-stage pipeline is kept as \`.cra-baseline.gitlab-ci.yml\`. The measured baseline is the \`baseline-v1\` tag.
To roll back cra, restore that file, or pin an older \`fe-pipeline@<version>\`.

Measured on this repo (GitLab, queue time included): MR p50 **37.8 → 4.6 min**, p90 38.6 → 8.4 min, time to the first
failure 18.4 → 0.9 min.`
    : `\`.gitlab-ci.yml\` is the **baseline**: 8 serial stages, no caching, every MR runs everything (about 38 min).
Regenerate with \`--pipeline optimised\` to adopt ci-release-agent with one include.`;
put(
  'README.md',
  `# acme-ui

Sample frontend monorepo used to build and prove **ci-release-agent (cra)**. It stands in for a real UI monorepo of about
50 packages. The tools, the project graph, the cache, the runners and GitLab are all real. Only task durations are
simulated (see below).

Generated by \`ci-release-agent/tools/acme-ui-generator\` (SPEC-010). Regenerate rather than editing code by hand.
Regeneration keeps the repo-owned files: \`.git\`, \`pnpm-lock.yaml\` and \`cra-signing.pub.pem\`.

## What's in it

- ${all.length} code projects (${apps.length} apps incl. the host shell, ${libs.length} libs) + ${apps.length} e2e projects (one per app).
- pnpm workspaces + Nx (package-based), Vite, Vitest, Playwright, TypeScript ${V.typescript}.
- Micro-frontends: each app has \`acme.mfe.json\` (\`{ route }\`). The \`shell\` app loads them from an environment manifest.
- \`design-tokens\` is the hub: every app depends on it through \`ui-kit\`.
- \`auth-crypto\` is \`access:restricted\`: only \`feature-profile\` and \`feature-payments\` may import it (boundaries lint).
- Lint: Oxlint + a small ESLint pass for boundaries (ESLint kept for the baseline). Format: Oxfmt (Prettier kept for the baseline).

## CI

${ciSection}

## Environments and rollback

Apps are served by the internal edge (local stack: \`http://127.0.0.1:18080\` from your machine,
\`http://edge.example.internal\` inside \`cra-net\`):

| What               | URL                                                                |
| ------------------ | ------------------------------------------------------------------ |
| MR preview         | \`/preview/mr-<iid>/shell/index.html\`                               |
| dev, staging, prod | \`/envs/<env>/shell/index.html\` (the shell reads \`./manifest.json\`) |

${promoteBullet}
- **Roll back prod:** run the manual \`rollback prod (undo last change)\` job. For one component or an older version, set
  \`ROLLBACK_COMPONENT\` and \`ROLLBACK_TO\`. Nothing is rebuilt, and every target is signature-checked first.
- Details: [deployment](${CRA_DOCS}/deployment.md) · [rollback](${CRA_DOCS}/rollback.md).

## Develop locally

\`\`\`sh
pnpm install                                        # also installs the lefthook git hooks
ACME_PAD=0 pnpm nx run-many -t typecheck test build # ACME_PAD=0: no simulated workload
ACME_PAD=0 pnpm nx affected -t test --base=origin/main
\`\`\`

- **Hooks (lefthook):** before commit, lint, format and gitleaks on staged files (≤ 5 s). Before push, typecheck and unit
  tests for affected projects (≤ 60 s). Skip with \`LEFTHOOK=0\`. CI re-checks everything anyway.
- **Renovate** (\`renovate.json\`): grouped updates, off-peak schedule, pinned versions, 3-day minimum release age.
- **Owners:** \`.gitlab/CODEOWNERS\` lists one team per project. Regenerate with \`--owners-group <group>\` to activate it.

## Simulated workload

Tasks sleep for the time listed in \`acme.workload.json\` before running the real tool, so this small repo behaves like
a large one in CI. Cached tasks skip it, just like real work. \`ACME_PAD=0\` turns it off and \`ACME_WORKLOAD_SCALE\`
scales it.

## More

How cra works, the migration guide and the architecture are in the
[ci-release-agent repo](${CRA_REPO}).
`,
);

// Same licence as ci-release-agent (the generated repo is a sample that ships with it).
const LICENSE_FILE = resolve(import.meta.dirname, '../../LICENSE');
if (existsSync(LICENSE_FILE)) put('LICENSE', readFileSync(LICENSE_FILE, 'utf8'));

// ---------- write (keep .git and node_modules so regeneration is cheap) ----------
if (existsSync(OUT)) {
  for (const entry of readdirSync(OUT)) {
    if (['.git', 'node_modules', 'pnpm-lock.yaml', 'cra-signing.pub.pem'].includes(entry)) continue; // keep repo-owned files
    rmSync(join(OUT, entry), { recursive: true, force: true });
  }
}
for (const [path, content] of files) {
  const full = join(OUT, path);
  mkdirSync(dirname(full), { recursive: true });
  writeFileSync(full, content);
}
console.log(`acme-ui: ${files.size} files, ${all.length} code projects + ${apps.length} e2e -> ${OUT} (seed ${SEED})`);
