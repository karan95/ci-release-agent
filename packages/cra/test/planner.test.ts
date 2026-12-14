import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.ts';
import type { CiContext } from '../src/context.ts';
import type { ProjectInfo } from '../src/graph/types.ts';
import { globToRegExp, plan, type PlanInput } from '../src/planner.ts';

const T = ['typecheck', 'test', 'build'];
const p = (name: string, deps: string[], tags: string[], targets = T, root = name.startsWith('@acme/') ? `libs/${name.slice(6)}` : name): ProjectInfo => ({ name, root, tags, targets, deps });
// hub → ui → (feature) → apps; plus e2e projects with implicit deps on app + shell
const projects: ProjectInfo[] = [
  p('@acme/tokens', [], ['type:lib']),
  p('@acme/ui', ['@acme/tokens'], ['type:lib']),
  p('@acme/feat-a', ['@acme/ui'], ['type:lib']),
  p('@acme/feat-b', ['@acme/ui'], ['type:lib']),
  ...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((x) => p(`@acme/app-${x}`, [x < 'e' ? '@acme/feat-a' : '@acme/feat-b'], ['type:app'], [...T, 'contract'], `apps/app-${x}`)),
  p('@acme/shell', ['@acme/ui'], ['type:app'], T, 'apps/shell'),
  ...['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'shell'].map((x) =>
    p(`@acme/${x === 'shell' ? 'shell' : `app-${x}`}-e2e`, [x === 'shell' ? '@acme/shell' : `@acme/app-${x}`, '@acme/shell'], ['type:e2e'], ['e2e'], `e2e/${x}-e2e`),
  ),
];
// Base config: Premium → merge train (ADR-0015). The no-train paths (Free, merged-results) have their own tests below.
const cfg = parseConfig({ version: 1, apps: { shell: '@acme/shell' }, gitlab: { tier: 'premium' } }, {});
const free = parseConfig({ version: 1, apps: { shell: '@acme/shell' }, gitlab: { tier: 'free' } }, {});
const ctx = (o: Partial<CiContext> = {}): CiContext => ({
  kind: 'mr', head: 'h', base: 'b', baseSource: 'test', labels: [], previewId: 'mr-1', pipelineIid: '1', branch: 'x', forceFull: false, ...o,
});
const input = (o: Partial<PlanInput>): PlanInput => ({ context: ctx(), config: cfg, projects, changedFiles: [], affected: [], ...o });
const kinds = (pl: ReturnType<typeof plan>) => pl.jobs.map((j) => j.kind);

describe('SPEC-002 planner', () => {
  it('SPEC-002/AC-1: leaf-app change on an MR → only that app (+e2e), cache read, e2e smoke', () => {
    const pl = plan(input({ changedFiles: ['apps/app-a/src/index.ts'], affected: ['@acme/app-a', '@acme/app-a-e2e'] }));
    expect(pl.mode).toBe('affected');
    expect(pl.cache).toBe('read');
    expect(pl.e2eTier).toBe('smoke');
    expect(pl.affected).toEqual(['@acme/app-a', '@acme/app-a-e2e']);
    const build = pl.jobs.find((j) => j.kind === 'build')!;
    expect(build.projects).toEqual(['@acme/app-a', '@acme/shell']); // shell always ships with the preview
    expect(build.deploy).toBe('preview');
    expect(build.contract).toEqual(['@acme/app-a']);
    expect(pl.jobs.find((j) => j.kind === 'e2e')!.needs).toEqual(['build apps']);
  });

  it('SPEC-002/AC-2 + AC-9: hub change → all dependents affected, and risk-based tier escalates to affected e2e', () => {
    const affected = projects.map((x) => x.name);
    const pl = plan(input({ changedFiles: ['libs/tokens/src/index.ts'], affected }));
    expect(pl.affected.length).toBe(projects.length);
    expect(pl.e2eTier).toBe('affected');
    expect(pl.reasons.join()).toMatch(/risk: dependents>=10 \(@acme\/tokens\)/);
    expect(pl.jobs.filter((j) => j.kind === 'build').length).toBeGreaterThan(1); // apps sharded
    expect(pl.jobs.some((j) => j.kind === 'preview')).toBe(true); // separate deploy job when sharded (R-12)
  });

  it('SPEC-002/AC-3: lockfile change outside renovate → full with reason', () => {
    const pl = plan(input({ changedFiles: ['pnpm-lock.yaml'], affected: ['@acme/ui'] }));
    expect(pl.mode).toBe('full');
    expect(pl.reasons).toContain('global-input: pnpm-lock.yaml');
  });

  it('SPEC-002/AC-4: renovate lockfile change → affected from the graph, not full', () => {
    const pl = plan(input({ context: ctx({ kind: 'renovate' }), changedFiles: ['pnpm-lock.yaml'], affected: ['@acme/feat-b', '@acme/app-e'] }));
    expect(pl.mode).toBe('affected');
    expect(pl.affected).toEqual(['@acme/app-e', '@acme/feat-b']);
    expect(pl.e2eTier).toBe('smoke');
  });

  it('SPEC-002/AC-5: docs-only → minimal (lint + secrets)', () => {
    const pl = plan(input({ changedFiles: ['README.md', 'docs/guide.md'], affected: [] }));
    expect(pl.mode).toBe('minimal');
    expect(kinds(pl)).toEqual(['lint', 'secrets']);
  });

  it('SPEC-002/AC-6: graph error → full', () => {
    const pl = plan(input({ changedFiles: ['apps/app-a/x.ts'], affected: null, graphError: 'nx failed' }));
    expect(pl.mode).toBe('full');
    expect(pl.reasons.some((r) => r.startsWith('graph-error'))).toBe(true);
  });

  it('SPEC-002/AC-7: release → full, cache none, e2e full, no preview deploy', () => {
    const pl = plan(input({ context: ctx({ kind: 'release', base: null }), changedFiles: null, affected: null }));
    expect([pl.mode, pl.cache, pl.e2eTier]).toEqual(['full', 'none', 'full']);
  });

  it('SPEC-002/AC-8: deterministic', () => {
    const i = input({ changedFiles: ['libs/feat-a/src/x.ts'], affected: ['@acme/feat-a', '@acme/app-a', '@acme/app-b', '@acme/app-a-e2e'] });
    expect(JSON.stringify(plan(i))).toBe(JSON.stringify(plan(i)));
  });

  it('SPEC-002/AC-10: kill switch e2e.mr=affected → affected e2e on every MR', () => {
    const c = parseConfig({ version: 1, apps: { shell: '@acme/shell' }, e2e: { mr: 'affected' } }, {});
    const pl = plan(input({ config: c, changedFiles: ['apps/app-a/x.ts'], affected: ['@acme/app-a', '@acme/app-a-e2e'] }));
    expect(pl.e2eTier).toBe('affected');
  });

  it('ADR-0023: no merge train (Free → up-to-date) → the MR is the last gate: affected e2e, not smoke, and the reason says so', () => {
    const pl = plan(input({ config: free, changedFiles: ['apps/app-a/src/index.ts'], affected: ['@acme/app-a', '@acme/app-a-e2e'] }));
    expect(pl.e2eTier).toBe('affected');
    expect(pl.reasons).toContain('no merge train (up-to-date): this MR is the last gate → affected e2e');
    expect(pl.jobs.some((j) => j.kind === 'e2e-full')).toBe(false); // nothing left to offer on demand
  });

  it('ADR-0023: no merge train + explicit e2e.mr=smoke (throughput opt-out) → smoke, reported, never silent', () => {
    const c = parseConfig({ version: 1, apps: { shell: '@acme/shell' }, gitlab: { tier: 'free' }, e2e: { mr: 'smoke' } }, {});
    const pl = plan(input({ config: c, changedFiles: ['apps/app-a/src/index.ts'], affected: ['@acme/app-a', '@acme/app-a-e2e'] }));
    expect(pl.e2eTier).toBe('smoke');
    expect(pl.reasons.some((r) => r.includes("e2e.mr=smoke: full suites don't run before main"))).toBe(true);
  });

  it('ADR-0023: no merge train → Renovate MRs run affected e2e too', () => {
    const pl = plan(input({ config: free, context: ctx({ kind: 'renovate' }), changedFiles: ['apps/app-a/src/index.ts'], affected: ['@acme/app-a', '@acme/app-a-e2e'] }));
    expect(pl.e2eTier).toBe('affected');
  });

  it('ADR-0023: up-to-date main runs no e2e (the MR tested this exact tree); merge train main runs none either', () => {
    for (const c of [free, cfg]) expect(plan(input({ config: c, context: ctx({ kind: 'main' }), changedFiles: ['apps/app-a/x.ts'], affected: ['@acme/app-a', '@acme/app-a-e2e'] })).e2eTier).toBe('none');
  });

  it('SPEC-002/AC-15: merged-results (no up-to-date rule) → main runs affected e2e against dev; main has no promote job', () => {
    const c = parseConfig({ version: 1, apps: { shell: '@acme/shell' }, gitlab: { tier: 'premium' }, mergeStrategy: 'merged-results' }, {});
    const pl = plan(input({ config: c, context: ctx({ kind: 'main' }), changedFiles: ['apps/app-a/x.ts'], affected: ['@acme/app-a', '@acme/app-a-e2e'] }));
    expect(pl.e2eTier).toBe('affected');
    const e2e = pl.jobs.filter((j) => j.kind === 'e2e');
    expect(e2e.length).toBeGreaterThan(0);
    for (const j of e2e) expect(j).toMatchObject({ needs: ['release dev'], env: { to: 'dev' } });
    expect(pl.jobs.some((j) => j.kind === 'promote')).toBe(false);
  });

  it('SPEC-002 R-12: main without a registry deploys dev inside the build job; no e2e', () => {
    const c = parseConfig({ version: 1, apps: { shell: '@acme/shell' }, artifacts: { provider: 'none' } }, {});
    const pl = plan(input({ config: c, context: ctx({ kind: 'main' }), changedFiles: ['apps/app-a/x.ts'], affected: ['@acme/app-a', '@acme/app-a-e2e'] }));
    expect(pl.cache).toBe('write');
    expect(pl.e2eTier).toBe('none');
    expect(pl.jobs.find((j) => j.kind === 'build')!.deploy).toBe('dev');
    expect(pl.jobs.some((j) => j.kind === 'preview' || j.kind === 'e2e')).toBe(false);
  });

  it('SPEC-002/AC-17: main → checks + build → publish → sign → release dev, and stops there (no promote jobs)', () => {
    const pl = plan(input({ context: ctx({ kind: 'main' }), changedFiles: ['apps/app-a/x.ts'], affected: ['@acme/app-a', '@acme/app-a-e2e'] }));
    const pub = pl.jobs.find((j) => j.kind === 'publish')!;
    // edge case: a failing test on main must never reach an environment
    for (const k of ['lint', 'secrets', 'typecheck', 'test', 'build']) expect(pub.needs.some((n) => pl.jobs.find((j) => j.id === n)?.kind === k), k).toBe(true);
    const chain = pl.jobs.filter((j) => ['sign', 'release', 'promote'].includes(j.kind)).map((j) => [j.id, j.needs.join(','), !!j.manual]);
    expect(chain).toEqual([['sign', 'publish', false], ['release dev', 'sign', false]]);
    expect(pl.jobs.find((j) => j.kind === 'build')!.deploy).toBeNull();
    expect(pl.jobs.find((j) => j.kind === 'rollback')).toMatchObject({ manual: true, env: { to: 'prod' } });
  });

  it('SPEC-002/AC-7 + AC-18: hotfix release branch → full uncached, staging, full e2e, evidence, then manual promote prod', () => {
    const pl = plan(input({ context: ctx({ kind: 'release', base: null }), changedFiles: null, affected: null }));
    expect([pl.mode, pl.cache, pl.e2eTier]).toEqual(['full', 'none', 'full']);
    expect(pl.jobs.some((j) => j.id === 'promote staging')).toBe(false);
    const e2e = pl.jobs.filter((j) => j.kind === 'e2e');
    expect(e2e.length).toBeGreaterThan(0);
    for (const j of e2e) expect(j).toMatchObject({ needs: ['release staging'], env: { to: 'staging' } });
    expect(pl.jobs.find((j) => j.id === 'record evidence')).toMatchObject({ kind: 'evidence', needs: ['release staging', ...e2e.map((j) => j.id)] });
    expect(pl.jobs.find((j) => j.id === 'promote prod')).toMatchObject({ manual: true, needs: ['record evidence'], env: { from: 'staging', to: 'prod' } });
  });

  it('SPEC-002/AC-16: release candidate → promote staging, full e2e uncached on staging, evidence, manual promote prod; builds nothing', () => {
    const pl = plan(input({ context: ctx({ kind: 'candidate', base: null }), changedFiles: null, affected: null }));
    expect([pl.mode, pl.cache, pl.e2eTier]).toEqual(['full', 'none', 'full']);
    expect(pl.jobs.some((j) => ['lint', 'secrets', 'typecheck', 'test', 'build', 'build-libs', 'publish', 'sign', 'release'].includes(j.kind))).toBe(false);
    expect(pl.jobs.find((j) => j.id === 'promote staging')).toMatchObject({ kind: 'promote', needs: [], env: { from: 'dev', to: 'staging' } });
    expect(pl.jobs.find((j) => j.id === 'promote staging')!.manual).toBeUndefined(); // a person already started this pipeline
    const e2e = pl.jobs.filter((j) => j.kind === 'e2e');
    expect(e2e.length).toBe(3); // 9 e2e projects, capped at maxShards 3
    for (const j of e2e) expect(j).toMatchObject({ needs: ['promote staging'], tier: 'full', env: { to: 'staging' } });
    expect(e2e.flatMap((j) => j.projects).sort()).toEqual(projects.filter((x) => x.tags.includes('type:e2e')).map((x) => x.name).sort());
    expect(pl.jobs.find((j) => j.id === 'record evidence')!.needs).toEqual(['promote staging', ...e2e.map((j) => j.id)]);
    expect(pl.jobs.find((j) => j.id === 'promote prod')).toMatchObject({ manual: true, needs: ['record evidence'], env: { from: 'staging', to: 'prod' } });
  });

  it('SPEC-002/AC-19: candidate with no e2e project → no evidence and no promote prod, with a reason', () => {
    const noE2e = projects.filter((x) => !x.tags.includes('type:e2e'));
    const pl = plan(input({ context: ctx({ kind: 'candidate', base: null }), projects: noE2e, changedFiles: null, affected: null }));
    expect(pl.jobs.some((j) => ['evidence', 'promote', 'e2e'].includes(j.kind))).toBe(false);
    expect(pl.reasons.join()).toMatch(/no evidence can be recorded/);
  });

  it('SPEC-002/AC-19: candidate with e2e disabled → no promote prod', () => {
    const c = parseConfig({ version: 1, apps: { shell: '@acme/shell' }, gitlab: { tier: 'premium' }, stages: { e2e: { enabled: false } } }, {});
    const pl = plan(input({ config: c, context: ctx({ kind: 'candidate', base: null }), changedFiles: null, affected: null }));
    expect(pl.jobs.some((j) => j.id === 'promote prod')).toBe(false);
    expect(pl.disabled.e2e).toBe('disabled-by-config');
  });

  it('nightly → full, verify cache, e2e full against dev, nothing released', () => {
    const pl = plan(input({ context: ctx({ kind: 'nightly', base: null }), changedFiles: null, affected: null }));
    expect([pl.mode, pl.cache, pl.e2eTier]).toEqual(['full', 'verify', 'full']);
    expect(pl.jobs.filter((j) => j.kind === 'e2e').every((j) => j.env?.to === 'dev')).toBe(true);
    expect(pl.jobs.some((j) => ['publish', 'release', 'promote'].includes(j.kind))).toBe(false);
  });

  it('SPEC-004/AC-2: MR pipelines never publish', () => {
    const pl = plan(input({ changedFiles: ['apps/app-a/x.ts'], affected: ['@acme/app-a', '@acme/app-a-e2e'] }));
    expect(pl.jobs.some((j) => ['publish', 'sign', 'release', 'promote', 'rollback'].includes(j.kind))).toBe(false);
  });

  it('SPEC-001/AC-4: disabled stage is removed and recorded', () => {
    const c = parseConfig({ version: 1, stages: { test: { enabled: false } } }, {});
    const pl = plan(input({ config: c, changedFiles: ['apps/app-a/x.ts'], affected: ['@acme/app-a'] }));
    expect(kinds(pl)).not.toContain('test');
    expect(pl.disabled).toEqual({ test: 'disabled-by-config' });
  });

  it('edge case: only an e2e suite changed → that suite runs in full, against dev (no app rebuilt)', () => {
    const pl = plan(input({ changedFiles: ['e2e/a-e2e/tests/a.spec.ts'], affected: ['@acme/app-a-e2e'] }));
    expect(pl.e2eTier).toBe('affected');
    expect(pl.reasons.join()).toMatch(/e2e tests changed/);
    const e2e = pl.jobs.filter((j) => j.kind === 'e2e');
    expect(e2e).toHaveLength(1);
    expect(e2e[0]).toMatchObject({ needs: [], env: { to: 'dev' }, projects: ['@acme/app-a-e2e'] });
    expect(pl.jobs.some((j) => j.kind === 'build')).toBe(false);
  });

  it('on-demand full e2e is offered as a manual job on smoke-tier MRs', () => {
    const pl = plan(input({ changedFiles: ['apps/app-a/x.ts'], affected: ['@acme/app-a', '@acme/app-a-e2e'] }));
    expect(pl.jobs.find((j) => j.kind === 'e2e-full')).toMatchObject({ manual: true, tier: 'affected' });
  });

  it('globToRegExp handles ** and *', () => {
    expect(globToRegExp('**/*.md').test('README.md')).toBe(true);
    expect(globToRegExp('**/*.md').test('a/b/c.md')).toBe(true);
    expect(globToRegExp('docs/**').test('docs/x/y.ts')).toBe(true);
    expect(globToRegExp('*.json').test('a/b.json')).toBe(false);
  });
});

describe('SPEC-001 config', () => {
  it('SPEC-001/AC-1: version 1 only → defaults', () => {
    const c = parseConfig({ version: 1 }, {});
    expect(c.parallelism.test.maxShards).toBe(4);
    expect(c.e2e.mr).toBe('risk-based');
    expect(c.cache.writeOn).toEqual(['main']);
  });
  it('SPEC-001/AC-2: literal token rejected', () => {
    expect(() => parseConfig({ version: 1, cache: { token: 'abc' } }, {})).toThrow(/tokenEnv/);
  });
  it('SPEC-001/AC-3: unknown key suggests the closest one', () => {
    expect(() => parseConfig({ version: 1, paralelism: {} }, {})).toThrow(/did you mean "parallelism"/);
  });
  it('SPEC-001/AC-7: distribution nx-agents is not supported', () => {
    expect(() => parseConfig({ version: 1, distribution: 'nx-agents' }, {})).toThrow(/not supported: see ADR-0002/);
  });
  it.each(['turbo', 'pnpm', 'single'])('SPEC-001/AC-12: graph provider %s is rejected until built', (provider) => {
    expect(() => parseConfig({ version: 1, graph: { provider } }, {})).toThrow(/graph\.provider: not built yet: only nx is supported/);
    expect(parseConfig({ version: 1, graph: { provider: 'nx' } }, {}).graph.provider).toBe('nx');
  });
  it('SPEC-001/AC-5: SaaS host rejected by the allow-list', () => {
    expect(() => parseConfig({ version: 1, cache: { url: 'https://cloud.nx.app' } }, {})).toThrow(/privacy.allowedHosts/);
  });
});
