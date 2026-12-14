// SPEC-008 §3: readiness checks before adopting ci-release-agent. ⛔ blocks adoption (exit 1); ⚠️ is advice; ℹ️ is info.
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { resolveMergeStrategy, type Config } from './config.ts';
import { select, type GraphProvider } from './graph/types.ts';

type Level = 'block' | 'warn' | 'info' | 'ok';
interface Finding { level: Level; check: string; detail: string; fix?: string }

const read = (p: string): string | null => (existsSync(p) ? readFileSync(p, 'utf8') : null);
const json = <T>(p: string): T | null => {
  const t = read(p);
  try {
    return t ? (JSON.parse(t) as T) : null;
  } catch {
    return null;
  }
};
function walk(dir: string, match: RegExp, out: string[] = [], depth = 0): string[] {
  if (depth > 6 || !existsSync(dir)) return out;
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    if (e.name === 'node_modules' || e.name.startsWith('.') || e.name === 'dist') continue;
    const p = join(dir, e.name);
    if (e.isDirectory()) walk(p, match, out, depth + 1);
    else if (match.test(e.name)) out.push(p);
  }
  return out;
}

export function doctor(cfg: Config, graph: GraphProvider | null): { findings: Finding[]; markdown: string; exitCode: number } {
  const f: Finding[] = [];
  const add = (level: Level, check: string, detail: string, fix?: string): void => void f.push({ level, check, detail, fix });

  // ---- blocking ----
  const lock = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock'].find(existsSync);
  lock ? add('ok', 'lockfile', lock) : add('block', 'lockfile', 'no lockfile', 'commit your lockfile; CI installs with --frozen-lockfile');

  let projects: ReturnType<GraphProvider['projects']> = [];
  try {
    projects = graph?.projects() ?? [];
    projects.length ? add('ok', 'graph', `${cfg.graph.provider}: ${projects.length} projects`) : add('block', 'graph', 'graph provider found no projects');
  } catch (e) {
    add('block', 'graph', `graph provider failed: ${String(e).slice(0, 120)}`, 'run `pnpm install` and check the workspace config');
  }
  for (const t of ['typecheck', 'test', 'build'] as const) {
    const name = cfg.targets[t];
    const n = projects.filter((p) => p.targets.includes(name)).length;
    n ? add('ok', `target ${t}`, `${n} projects have "${name}"`) : add('block', `target ${t}`, `no project has "${name}"`, `map it in release-agent.config.yml: targets.${t}: <your task name>`);
  }

  const nx = json<Record<string, unknown>>('nx.json');
  if (nx) {
    const cloud = ['nxCloudId', 'nxCloudAccessToken', 'nxCloudUrl'].filter((k) => k in nx);
    const runner = JSON.stringify(nx.tasksRunnerOptions ?? {});
    if (cloud.length || /nx-cloud|accessToken/.test(runner)) add('block', 'Nx Cloud', `nx.json has ${cloud.join(', ') || 'a cloud tasks runner'}`, 'remove it and set "neverConnectToCloud": true (ADR-0017)');
    else add(nx.neverConnectToCloud === true ? 'ok' : 'warn', 'Nx Cloud', nx.neverConnectToCloud === true ? 'neverConnectToCloud: true' : 'neverConnectToCloud not set', 'add "neverConnectToCloud": true to nx.json');
    const td = (nx.targetDefaults ?? {}) as Record<string, { cache?: boolean; outputs?: string[] }>;
    const uncached = ['build', 'test', 'typecheck'].filter((t) => td[cfg.targets[t as 'build']]?.cache !== true);
    uncached.length ? add('warn', 'cacheable targets', `not marked cache: true → ${uncached.join(', ')}`, 'set cache: true and declare outputs in nx.json targetDefaults') : add('ok', 'cacheable targets', 'build, test, typecheck cached');
  }

  const npmrc = read('.npmrc') ?? '';
  if (/registry\s*=\s*https:\/\/registry\.(npmjs\.org|yarnpkg\.com)/.test(npmrc)) add('block', 'registry', '.npmrc points at a public registry', 'point it at the internal registry (ADR-0018)');
  else if (cfg.registry.npm || /registry\s*=/.test(npmrc)) add('ok', 'registry', cfg.registry.npm ? `config: ${cfg.registry.npm}` : '.npmrc registry set');
  else add('warn', 'registry', 'no internal registry configured', 'set registry.npm in release-agent.config.yml or .npmrc');

  const ci = read('.gitlab-ci.yml') ?? '';
  const inc = /component:\s*\S*ci-release-agent\/fe-pipeline@(\S+)/.exec(ci);
  if (inc) /^\d+\.\d+\.\d+$/.test(inc[1]) ? add('ok', 'component pinned', `fe-pipeline@${inc[1]}`) : add('block', 'component pinned', `fe-pipeline@${inc[1]} is not a version`, 'pin a release, e.g. @1.1.0 (RULES.md §4, ADR-0021)');
  else add('info', 'component', 'not adopted yet (no fe-pipeline include)', 'add the include in shadow mode first: inputs.allow-failure: true (SPEC-008 stage 1)');

  // ---- advice ----
  const pkg = json<{ packageManager?: string; engines?: Record<string, string>; scripts?: Record<string, string> }>('package.json') ?? {};
  add(pkg.packageManager ? 'ok' : 'warn', 'toolchain pinned', pkg.packageManager ? `packageManager ${pkg.packageManager}` : 'no packageManager field', 'add "packageManager": "pnpm@<exact>" (ADR-0018)');
  const ws = read('pnpm-workspace.yaml') ?? '';
  add(/allowBuilds|onlyBuiltDependencies/.test(ws) ? 'ok' : 'warn', 'install scripts', /allowBuilds|onlyBuiltDependencies/.test(ws) ? 'allow-list present' : 'no allow-list', 'pnpm 11: allowBuilds (pnpm 10: onlyBuiltDependencies) (ADR-0018)');
  add(/minimumReleaseAge/.test(ws) ? 'ok' : 'warn', 'release age', /minimumReleaseAge/.test(ws) ? 'minimumReleaseAge set' : 'not set', 'minimumReleaseAge: 4320 (3 days) in pnpm-workspace.yaml');

  const tagged = projects.filter((p) => p.tags.some((t) => t.startsWith('type:')));
  if (projects.length) add(tagged.length === projects.length ? 'ok' : 'warn', 'boundary tags', `${tagged.length}/${projects.length} projects have type:* tags`, 'tag every project type:app|lib and scope:<team> (ADR-0006)');
  const boundaries = pkg.scripts?.[cfg.targets.boundaries] ?? '';
  if (boundaries) add(/nx (show|graph)/.test(boundaries) ? 'ok' : 'block', 'boundaries graph', /nx (show|graph)/.test(boundaries) ? 'builds the Nx graph first' : 'boundaries lint may run without an Nx graph', 'prefix with `nx show projects > /dev/null &&`: @nx/enforce-module-boundaries silently skips without a graph');
  else add('warn', 'boundaries', `no "${cfg.targets.boundaries}" script`, 'add the small ESLint pass (ADR-0006)');

  const e2eFiles = walk('.', /\.spec\.ts$/);
  if (e2eFiles.length) {
    const smoke = e2eFiles.filter((p) => (read(p) ?? '').includes(cfg.e2e.smokeGrep)).length;
    add(smoke ? 'ok' : 'warn', 'e2e smoke tags', `${smoke}/${e2eFiles.length} spec files have ${cfg.e2e.smokeGrep}`, `tag one fast test per app with ${cfg.e2e.smokeGrep} (ADR-0008)`);
  }
  const owners = read('.gitlab/CODEOWNERS') ?? read('CODEOWNERS') ?? read('docs/CODEOWNERS');
  if (!owners) add('warn', 'CODEOWNERS', 'missing', 'add one owner per project + security on CI files (ADR-0021)');
  else if (owners.split('\n').every((l) => l.trim().startsWith('#') || !l.trim())) add('warn', 'CODEOWNERS', 'present but every line commented out', 'set real groups');
  else add(/\.gitlab-ci\.yml/.test(owners) ? 'ok' : 'warn', 'CODEOWNERS', /\.gitlab-ci\.yml/.test(owners) ? 'covers CI files' : 'does not cover .gitlab-ci.yml / lockfile / .npmrc', 'security team as owners of CI files (ADR-0021)');

  const prettierrc = json<{ plugins?: string[] }>('.prettierrc.json') ?? json<{ plugins?: string[] }>('.prettierrc');
  if (prettierrc?.plugins?.length) add('warn', 'Prettier plugins', prettierrc.plugins.join(', '), 'Oxfmt has no plugin support: keep Prettier for this repo for now (ADR-0006)');
  const oxfmt = json<{ sortPackageJson?: boolean; printWidth?: number }>('.oxfmtrc.json');
  if (oxfmt) {
    add(oxfmt.sortPackageJson === false ? 'ok' : 'warn', 'Oxfmt parity', oxfmt.sortPackageJson === false ? 'sortPackageJson: false' : 'Oxfmt will sort package.json keys (Prettier does not)', 'set "sortPackageJson": false for a no-churn migration');
    add(oxfmt.printWidth ? 'ok' : 'warn', 'print width', oxfmt.printWidth ? `printWidth ${oxfmt.printWidth}` : 'not set (Oxfmt 100 vs Prettier 80)', 'set printWidth explicitly');
  }
  add(existsSync('renovate.json') || existsSync('.github/renovate.json') ? 'ok' : 'warn', 'Renovate', existsSync('renovate.json') ? 'renovate.json present' : 'no Renovate config', 'group, schedule, cap PRs, release age (ADR-0014)');
  add(existsSync('lefthook.yml') || existsSync('.husky') ? 'ok' : 'warn', 'local hooks', existsSync('lefthook.yml') ? 'lefthook.yml' : existsSync('.husky') ? '.husky' : 'none', 'lefthook pre-commit (staged lint/format/secrets) + pre-push affected (ADR-0013)');

  // ---- info ----
  const pkgBased = projects.length > 0 && projects.every((p) => existsSync(join(p.root, 'package.json')));
  add('info', 'Nx workspace style', pkgBased ? 'package-based (default)' : 'integrated or mixed: supported as-is; moving styles is optional (migration guide)');
  const fallbacks = cfg.gitlab.tier === 'free' ? 'merge train → up-to-date (fast-forward or semi-linear merge, pipelines must succeed) + affected e2e on every MR; automatic revert is designed, revert by hand today; deployment approvals → approver-group job; scan policies → cra:compliance' : cfg.gitlab.tier === 'premium' ? 'scan policies → cra:compliance' : 'none';
  add('info', 'GitLab tier', `${cfg.gitlab.tier}; active fallbacks: ${fallbacks} (ADR-0023)`);
  const strategy = resolveMergeStrategy(cfg);
  const gate = strategy === 'merge-train' ? 'the merge train (affected e2e on exactly what lands)' : strategy === 'up-to-date' ? 'the MR itself: it must contain the latest main, and runs affected e2e' : 'main after merge (affected e2e against dev, before staging)';
  add('info', 'Last full check before main', `${strategy}: ${gate} (ADR-0023, ADR-0025)`);
  if (strategy !== 'merge-train' && cfg.e2e.mr === 'smoke')
    add('warn', 'MR e2e without a merge train', 'e2e.mr=smoke and no merge train: full suites never run between an MR and main', 'remove e2e.mr (default risk-based → affected without a train), or use a merge train (ADR-0023)');

  // ADR-0027: prod needs signed full-e2e evidence, so a repo with no e2e project can never promote to prod.
  const e2eCount = select(projects, cfg.apps.e2eSelector).length;
  if (cfg.artifacts.provider !== 'none') {
    if (cfg.stages.e2e?.enabled === false) add('warn', 'release candidate', 'stages.e2e is disabled: no evidence can be recorded, so there is no promote to prod', 'enable e2e (ADR-0027)');
    else if (e2eCount === 0) add('warn', 'release candidate', `no project matches apps.e2eSelector "${cfg.apps.e2eSelector}": no evidence can be recorded, so there is no promote to prod`, 'add an e2e project or set apps.e2eSelector (ADR-0027)');
    else add('info', 'release candidate', `${e2eCount} e2e project(s): run a pipeline on the default branch with CRA_CANDIDATE=1 to promote to staging, run the full suite and unlock prod (ADR-0027)`);
  }

  const icon: Record<Level, string> = { block: '⛔', warn: '⚠️', info: 'ℹ️', ok: '✅' };
  const order: Level[] = ['block', 'warn', 'info', 'ok'];
  const sorted = [...f].sort((a, b) => order.indexOf(a.level) - order.indexOf(b.level));
  const counts = order.map((l) => `${icon[l]} ${f.filter((x) => x.level === l).length}`).join('  ');
  const markdown = [
    `# cra doctor`, '', counts, '', '| | Check | Result | Fix |', '|---|---|---|---|',
    ...sorted.map((x) => `| ${icon[x.level]} | ${x.check} | ${x.detail} | ${x.fix && x.level !== 'ok' ? x.fix : ''} |`),
    '', f.some((x) => x.level === 'block') ? '**Not ready**: fix the ⛔ items first (SPEC-008 stage 0).' : '**Ready** for SPEC-008 stage 1 (shadow mode).',
  ].join('\n');
  return { findings: f, markdown, exitCode: f.some((x) => x.level === 'block') ? 1 : 0 };
}
