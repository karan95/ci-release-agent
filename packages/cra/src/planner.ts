// SPEC-002: (context, changed files, graph, config) → platform-neutral Plan. Pure and deterministic (R-7).
import { resolveMergeStrategy, type Config } from './config.ts';
import type { CiContext, ContextKind } from './context.ts';
import { select, transitiveDependents, type ProjectInfo } from './graph/types.ts';

export type Mode = 'affected' | 'full' | 'minimal';
export type CacheMode = 'read' | 'write' | 'none' | 'verify';
export type E2ETier = 'none' | 'smoke' | 'affected' | 'full';
export type JobKind = 'lint' | 'secrets' | 'typecheck' | 'test' | 'build-libs' | 'build' | 'preview' | 'e2e' | 'e2e-full' | 'publish' | 'sign' | 'release' | 'promote' | 'evidence' | 'rollback';

export interface Job {
  id: string;
  kind: JobKind;
  projects: string[]; // [] for repo-wide jobs
  needs: string[];
  shard?: { index: number; total: number };
  tier?: E2ETier;
  contract?: string[]; // projects whose contract target runs in this build job
  deploy?: 'preview' | 'dev' | null; // build job also deploys (single shard, R-12)
  manual?: boolean;
  env?: { from?: string; to: string }; // release / promote / rollback target (ADR-0010)
}

export interface Plan {
  schemaVersion: 1;
  context: ContextKind;
  base: string | null;
  head: string;
  mode: Mode;
  reasons: string[];
  affected: string[];
  cache: CacheMode;
  e2eTier: E2ETier;
  previewId: string;
  jobs: Job[];
  disabled: Record<string, string>;
}

export interface PlanInput {
  context: CiContext;
  config: Config;
  projects: ProjectInfo[];
  changedFiles: string[] | null; // null → couldn't diff
  affected: string[] | null; // null → graph provider couldn't tell
  graphError?: string;
}

export function globToRegExp(glob: string): RegExp {
  let re = '';
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i];
    if (c === '*' && glob[i + 1] === '*') {
      re += glob[i + 2] === '/' ? '(?:.*/)?' : '.*';
      i += glob[i + 2] === '/' ? 2 : 1;
    } else if (c === '*') re += '[^/]*';
    else re += /[.+^${}()|[\]\\?]/.test(c) ? `\\${c}` : c;
  }
  return new RegExp(`^${re}$`);
}
const matchesAny = (file: string, globs: string[]): boolean => globs.some((g) => globToRegExp(g).test(file));

function shards<T>(items: T[], max: number, minPerShard: number): T[][] {
  if (items.length === 0) return [];
  const n = Math.max(1, Math.min(max, Math.ceil(items.length / minPerShard)));
  const out: T[][] = Array.from({ length: n }, () => []);
  items.forEach((it, i) => out[i % n].push(it)); // round-robin (R-5 fallback: no historical durations yet)
  return out;
}

const CACHE: Record<ContextKind, CacheMode> = {
  mr: 'read', renovate: 'read', 'merge-train': 'read', hotfix: 'read', main: 'write', candidate: 'none', release: 'none', nightly: 'verify',
};

export function plan(input: PlanInput): Plan {
  const { context: ctx, config: cfg, projects } = input;
  const reasons: string[] = [];
  const all = projects.map((p) => p.name).sort();
  const byName = new Map(projects.map((p) => [p.name, p]));

  // ---------- mode (R-2, R-3, ADR-0012) ----------
  let mode = 'affected' as Mode; // widened: full() mutates it from a closure
  const globals = ctx.kind === 'renovate' ? cfg.globalInputs.filter((g) => g !== 'pnpm-lock.yaml' && g !== 'package.json') : cfg.globalInputs; // R-4
  const full = (why: string): void => {
    if (mode !== 'full') mode = 'full';
    reasons.push(why);
  };
  if (ctx.forceFull) full('forced: ci::full label or CRA_FORCE_FULL');
  if (ctx.kind === 'release' || ctx.kind === 'nightly' || ctx.kind === 'candidate') full(`context: ${ctx.kind} always runs everything`);
  if (!ctx.base) full(`base unresolved (${ctx.baseSource})`);
  if (input.graphError) full(`graph-error: ${input.graphError}`);
  if (mode !== 'full' && input.changedFiles === null) full('changed files unknown');
  const changed = input.changedFiles ?? [];
  if (mode !== 'full') {
    const g = changed.filter((f) => matchesAny(f, globals));
    if (g.length) full(`global-input: ${g.join(', ')}`);
  }
  if (mode !== 'full' && input.affected === null) full('graph-error: affected unknown');
  if (mode !== 'full' && changed.length > 0 && changed.every((f) => matchesAny(f, cfg.docsOnly))) {
    mode = 'minimal';
    reasons.push(`docs-only: ${changed.length} file(s)`);
  }
  const affected = mode === 'full' ? all : mode === 'minimal' ? [] : [...new Set(input.affected ?? [])].filter((n) => byName.has(n)).sort();
  if (mode === 'affected') reasons.push(`affected: ${affected.length} of ${all.length} projects`);

  const cache = mode === 'full' && ctx.kind === 'release' ? 'none' : CACHE[ctx.kind];

  // ---------- e2e tier (ADR-0008, R-10) ----------
  const dependents = transitiveDependents(projects);
  const touched = projects.filter((p) => changed.some((f) => f === p.root || f.startsWith(`${p.root}/`)));
  // Which pipeline is the last full check before main (ADR-0023, ADR-0025): the merge train when there is one; without a
  // train, the MR itself (up-to-date: it contains the latest main, so it tested exactly what lands). merged-results has no
  // up-to-date rule, so main can be an untested combination and runs affected e2e itself.
  const strategy = resolveMergeStrategy(cfg);
  const mrIsLastGate = strategy !== 'merge-train';
  let e2eTier: E2ETier;
  switch (ctx.kind) {
    case 'main':
      if (strategy === 'merged-results') {
        e2eTier = 'affected';
        reasons.push('e2e on main: merged-results has no up-to-date rule, so this tree may be untested');
      } else e2eTier = 'none'; // the train (or the up-to-date MR) tested this exact tree (ADR-0015, ADR-0023)
      break;
    case 'release':
    case 'nightly':
    case 'candidate':
      e2eTier = 'full';
      break;
    case 'merge-train':
      e2eTier = cfg.e2e.mergeTrain;
      break;
    case 'renovate':
      e2eTier = mrIsLastGate ? 'affected' : 'smoke';
      if (mrIsLastGate) reasons.push(`no merge train (${strategy}): this MR is the last gate → affected e2e`);
      break;
    case 'hotfix':
      e2eTier = 'affected';
      reasons.push('risk: hotfix');
      break;
    default: {
      e2eTier = cfg.e2e.mr === 'affected' ? 'affected' : 'smoke';
      if (cfg.e2e.mr === 'risk-based') {
        const risky = touched.filter((p) => (dependents.get(p.name) ?? 0) >= cfg.e2e.riskDependents);
        const riskPath = changed.filter((f) => matchesAny(f, cfg.e2e.riskPaths));
        if (risky.length) reasons.push(`risk: dependents>=${cfg.e2e.riskDependents} (${risky.map((p) => p.name).join(', ')})`);
        if (riskPath.length) reasons.push(`risk: riskPaths (${riskPath.join(', ')})`);
        if (ctx.labels.includes('e2e::full')) reasons.push('risk: label e2e::full');
        // Edge case: you changed the e2e tests themselves → run that suite in full, not just its smoke test.
        const e2eTouched = touched.filter((p) => select([p], cfg.apps.e2eSelector).length > 0);
        if (e2eTouched.length) reasons.push(`e2e tests changed (${e2eTouched.map((p) => p.name).join(', ')})`);
        if (risky.length || riskPath.length || e2eTouched.length || ctx.labels.includes('e2e::full') || mode === 'full') e2eTier = 'affected';
      }
      // No train: nothing runs the full affected suites between this MR and main, so the MR must (ADR-0023, ADR-0025).
      // An explicit `e2e.mr: smoke` is the throughput profile's opt-out; it is reported, never silent.
      if (mrIsLastGate && cfg.e2e.mr !== 'smoke' && e2eTier === 'smoke') {
        e2eTier = 'affected';
        reasons.push(`no merge train (${strategy}): this MR is the last gate → affected e2e`);
      } else if (mrIsLastGate && cfg.e2e.mr === 'smoke') reasons.push(`no merge train (${strategy}) and e2e.mr=smoke: full suites don't run before main (throughput)`);
    }
  }
  if (mode === 'minimal') e2eTier = 'none';

  // ---------- jobs ----------
  const disabled: Record<string, string> = {};
  const enabled = (stage: string): boolean => {
    if (cfg.stages[stage]?.enabled === false) {
      disabled[stage] = 'disabled-by-config';
      return false;
    }
    return true;
  };
  const has = (target: string) => (n: string) => byName.get(n)?.targets.includes(target) ?? false;
  const apps = new Set(select(projects, cfg.apps.selector).map((p) => p.name));
  const e2eProjects = new Set(select(projects, cfg.apps.e2eSelector).map((p) => p.name));
  const shell = cfg.apps.shell ?? [...apps].find((a) => byName.get(a)?.tags.some((t) => t === 'role:shell') || /(^|[/@-])shell$/.test(a));
  const jobs: Job[] = [];

  // ---------- release candidate (ADR-0027, SPEC-002 R-15) ----------
  // Builds nothing. Promotes what dev runs to staging, runs the FULL e2e suite there (no Nx cache), records signed evidence,
  // and only then offers the manual promote to prod. No e2e project (or e2e disabled) → no evidence → no prod job (fail-safe).
  if (ctx.kind === 'candidate') {
    const scope = [...e2eProjects].sort();
    if (cfg.artifacts.provider === 'none') reasons.push('artifacts.provider is none: nothing to promote');
    else if (!enabled('e2e') || scope.length === 0) reasons.push('no e2e project (or e2e disabled): no evidence can be recorded, so there is no promote to prod');
    else {
      jobs.push({ id: 'promote staging', kind: 'promote', projects: [], needs: [], env: { from: 'dev', to: 'staging' } });
      const ids: string[] = [];
      shards(scope, cfg.parallelism.e2e.maxShards, 2).forEach((p, i, a) => {
        const id = `e2e full ${i + 1}/${a.length}`;
        ids.push(id);
        jobs.push({ id, kind: 'e2e', projects: p, needs: ['promote staging'], tier: 'full', shard: { index: i + 1, total: a.length }, env: { to: 'staging' } });
      });
      jobs.push({ id: 'record evidence', kind: 'evidence', projects: [], needs: ['promote staging', ...ids], env: { to: 'staging' } });
      jobs.push({ id: 'promote prod', kind: 'promote', projects: [], needs: ['record evidence'], manual: true, env: { from: 'staging', to: 'prod' } });
    }
    if (cfg.artifacts.provider !== 'none') jobs.push({ id: 'rollback prod (undo last change)', kind: 'rollback', projects: [], needs: [], manual: true, env: { to: 'prod' } });
    return {
      schemaVersion: 1, context: ctx.kind, base: ctx.base, head: ctx.head, mode, reasons, affected, cache, e2eTier,
      previewId: ctx.previewId, jobs, disabled,
    };
  }

  if (enabled('lint')) jobs.push({ id: 'lint', kind: 'lint', projects: [], needs: [] });
  if (enabled('secrets')) jobs.push({ id: 'secrets', kind: 'secrets', projects: [], needs: [] });

  if (mode !== 'minimal') {
    const tc = affected.filter(has(cfg.targets.typecheck));
    if (enabled('typecheck'))
      shards(tc, cfg.parallelism.test.maxShards, 10).forEach((p, i, a) =>
        jobs.push({ id: `typecheck ${i + 1}/${a.length}`, kind: 'typecheck', projects: p, needs: [], shard: { index: i + 1, total: a.length } }),
      );
    const tests = affected.filter(has(cfg.targets.test));
    if (enabled('test'))
      shards(tests, cfg.parallelism.test.maxShards, 6).forEach((p, i, a) =>
        jobs.push({ id: `test ${i + 1}/${a.length}`, kind: 'test', projects: p, needs: [], shard: { index: i + 1, total: a.length } }),
      );
    const libs = affected.filter((n) => !apps.has(n) && !e2eProjects.has(n) && has(cfg.targets.build)(n));
    if (libs.length && enabled('build')) jobs.push({ id: 'build libs', kind: 'build-libs', projects: libs, needs: [] });

    // Apps: affected apps + the shell whenever a preview/dev deploy is needed.
    // main / release branch with a registry: build once → publish → sign → release from verified artifacts (ADR-0010/0020).
    // main releases to dev; a release branch (full, uncached) releases to staging, then a manual promote to prod (ADR-0015).
    const release = (ctx.kind === 'main' || ctx.kind === 'release') && cfg.artifacts.provider !== 'none';
    const firstEnv = ctx.kind === 'release' ? 'staging' : 'dev';
    const deployKind: Job['deploy'] = ctx.kind === 'main' ? (release ? null : 'dev') : ctx.kind === 'release' || ctx.kind === 'nightly' ? null : 'preview';
    const appSet = new Set(affected.filter((n) => apps.has(n) && has(cfg.targets.build)(n)));
    if (appSet.size && (deployKind || release) && shell && has(cfg.targets.build)(shell)) appSet.add(shell);
    const appList = [...appSet].sort();
    const buildIds: string[] = [];
    if (appList.length && enabled('build')) {
      const s = shards(appList, cfg.parallelism.build.maxShards, 3);
      s.forEach((p, i) => {
        const id = s.length === 1 ? 'build apps' : `build apps ${i + 1}/${s.length}`;
        buildIds.push(id);
        const contract = enabled('contract') ? p.filter(has(cfg.targets.contract)) : [];
        jobs.push({ id, kind: 'build', projects: p, needs: [], contract, deploy: s.length === 1 ? deployKind : null, shard: { index: i + 1, total: s.length } });
      });
      if (s.length > 1 && deployKind) jobs.push({ id: 'deploy', kind: 'preview', projects: appList, needs: buildIds, deploy: deployKind });
    }
    const deployJob = buildIds.length > 1 ? 'deploy' : buildIds[0];
    const rel = `release ${firstEnv}`;
    const releasing = release && buildIds.length > 0;
    if (releasing) {
      // Publish only what passed: every check job must be green, not just the build (a failing test must never reach an env).
      const checks = jobs.filter((j) => ['lint', 'secrets', 'typecheck', 'test', 'build-libs', 'build'].includes(j.kind)).map((j) => j.id);
      jobs.push({ id: 'publish', kind: 'publish', projects: appList, needs: checks });
      jobs.push({ id: 'sign', kind: 'sign', projects: appList, needs: ['publish'] });
      jobs.push({ id: rel, kind: 'release', projects: appList, needs: ['sign'], env: { to: firstEnv } });
    }

    // E2E target: MR → its preview; hotfix release branch → staging; nightly → dev; main → dev only with merged-results, else none.
    // (A release candidate returns earlier: its e2e targets staging after `promote staging`.)
    const e2eTarget: { needs: string[]; env?: string } | null =
      deployKind === 'preview' && deployJob ? { needs: [deployJob] }
      // Edge case: only e2e projects changed (no app rebuilt) → test the unchanged apps where they already run: dev.
      : deployKind === 'preview' && !deployJob && affected.some((n) => e2eProjects.has(n)) ? { needs: [], env: 'dev' }
      : ctx.kind === 'release' && releasing ? { needs: [rel], env: 'staging' }
      : ctx.kind === 'nightly' ? { needs: buildIds, env: 'dev' }
      // merged-results: main tests what it just released to dev (main stops at dev, ADR-0027).
      : ctx.kind === 'main' && releasing ? { needs: [rel], env: 'dev' }
      : ctx.kind === 'main' && deployKind === 'dev' && deployJob ? { needs: [deployJob], env: 'dev' }
      : null;
    const e2eIds: string[] = [];
    if (e2eTier !== 'none' && e2eTarget && enabled('e2e')) {
      const scope = e2eTier === 'full' ? [...e2eProjects] : affected.filter((n) => e2eProjects.has(n));
      shards(scope.sort(), cfg.parallelism.e2e.maxShards, 2).forEach((p, i, a) => {
        const id = `e2e ${e2eTier} ${i + 1}/${a.length}`;
        e2eIds.push(id);
        jobs.push({ id, kind: 'e2e', projects: p, needs: e2eTarget.needs, tier: e2eTier, shard: { index: i + 1, total: a.length }, ...(e2eTarget.env ? { env: { to: e2eTarget.env } } : {}) });
      });
      const fullScope = affected.filter((n) => e2eProjects.has(n));
      if (cfg.e2e.onDemandFull && e2eTier === 'smoke' && fullScope.length && (ctx.kind === 'mr' || ctx.kind === 'renovate'))
        jobs.push({ id: 'e2e full (on demand)', kind: 'e2e-full', projects: fullScope, needs: e2eTarget.needs, tier: 'affected', manual: true });
    }

    // ADR-0027: main stops at dev (no promote jobs). A hotfix on release/* releases to staging, runs the full e2e, records
    // evidence, and only then offers the manual promote to prod. No full e2e → no evidence → no prod job.
    if (releasing && ctx.kind === 'release') {
      if (e2eIds.length) {
        jobs.push({ id: 'record evidence', kind: 'evidence', projects: [], needs: [rel, ...e2eIds], env: { to: 'staging' } });
        jobs.push({ id: 'promote prod', kind: 'promote', projects: [], needs: ['record evidence'], manual: true, env: { from: 'staging', to: 'prod' } });
      } else reasons.push('no e2e project (or e2e disabled): no evidence can be recorded, so there is no promote to prod');
    }
    if ((ctx.kind === 'main' || ctx.kind === 'release') && cfg.artifacts.provider !== 'none')
      jobs.push({ id: 'rollback prod (undo last change)', kind: 'rollback', projects: [], needs: [], manual: true, env: { to: 'prod' } });
  }

  // SPEC-009 R-2: the MR comment is posted by `cra:report` in the parent pipeline (component template), after the child
  // finishes or is cancelled. Keeping it out of the child lets the child cancel everything on the first failure.

  return {
    schemaVersion: 1, context: ctx.kind, base: ctx.base, head: ctx.head, mode, reasons, affected, cache, e2eTier,
    previewId: ctx.previewId, jobs, disabled,
  };
}

export function summary(p: Plan): string {
  const lanes = p.jobs.map((j) => `  - ${j.id}${j.projects.length ? ` (${j.projects.length})` : ''}${j.manual ? ' [manual]' : ''}`).join('\n');
  return `cra plan: context=${p.context} mode=${p.mode} cache=${p.cache} e2e=${p.e2eTier} affected=${p.affected.length}\n  reasons: ${p.reasons.join('; ') || '-'}\n${lanes}`;
}
