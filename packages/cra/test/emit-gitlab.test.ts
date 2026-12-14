import { describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.ts';
import { emitGitlab } from '../src/emit/gitlab.ts';
import type { GraphProvider, ProjectInfo } from '../src/graph/types.ts';
import { plan } from '../src/planner.ts';

const projects: ProjectInfo[] = [
  { name: '@acme/lib', root: 'libs/lib', tags: ['type:lib'], targets: ['typecheck', 'test', 'build'], deps: [] },
  { name: '@acme/app', root: 'apps/app', tags: ['type:app'], targets: ['typecheck', 'test', 'build', 'contract'], deps: ['@acme/lib'] },
  { name: '@acme/shell', root: 'apps/shell', tags: ['type:app'], targets: ['typecheck', 'test', 'build'], deps: ['@acme/lib'] },
  { name: '@acme/app-e2e', root: 'e2e/app-e2e', tags: ['type:e2e'], targets: ['e2e'], deps: ['@acme/app', '@acme/shell'] },
];
const graph: GraphProvider = { projects: () => projects, affected: () => [], runCommand: (t, ps) => `nx run-many -t ${t} -p ${ps.join(',')}` };
const cfg = parseConfig({ version: 1, apps: { shell: '@acme/shell' }, gitlab: { tier: 'premium' } }, {}); // merge-train path
const ctx = { kind: 'mr' as const, head: 'h', base: 'b', baseSource: 't', labels: [], previewId: 'mr-1', pipelineIid: '1', branch: 'x', forceFull: false };
const emit = (kind: 'mr' | 'main' | 'candidate' | 'release') => {
  const p = plan({ context: { ...ctx, kind }, config: cfg, projects, changedFiles: ['apps/app/src/x.ts'], affected: ['@acme/app', '@acme/app-e2e'] });
  return JSON.parse(emitGitlab(p, cfg, graph, projects, { image: 'img', tags: ['t'], gitleaksImage: 'gl', version: 'v' })) as Record<string, Record<string, unknown>>;
};
const jobsOf = (d: Record<string, Record<string, unknown>>) => Object.entries(d).filter(([k]) => !['variables', 'default', 'stages', 'workflow'].includes(k));

describe('SPEC-006 GitLab emitter', () => {
  it('every job has explicit rules (child pipelines from MR pipelines would be empty otherwise)', () => {
    for (const [name, job] of jobsOf(emit('mr'))) expect(job.rules, name).toBeDefined();
  });
  it('manual on-demand e2e uses rules, not top-level when', () => {
    const manual = jobsOf(emit('mr')).find(([n]) => n.startsWith('e2e full'))![1];
    expect(manual.rules).toEqual([{ when: 'manual', allow_failure: true }]);
    expect(manual.when).toBeUndefined();
  });
  it('SPEC-006/AC-3 + ADR-0003: MR pipelines use only the read-only cache token and pull-only pnpm cache', () => {
    const d = emit('mr');
    const def = d.default as { before_script: string[]; cache: { policy: string }[] };
    expect(def.before_script.join('\n')).toContain('$CRA_CACHE_TOKEN_RO');
    expect(def.before_script.join('\n')).not.toContain('_RW');
    expect(def.cache[0].policy).toBe('pull');
  });
  it('main may use the RW token (protected variable) and pushes the pnpm cache', () => {
    const def = emit('main').default as { before_script: string[]; cache: { policy: string }[] };
    expect(def.before_script.join('\n')).toContain('CRA_CACHE_TOKEN_RW');
    expect(def.cache[0].policy).toBe('pull-push');
  });
  it('SPEC-004/AC-5 + ADR-0020: sign/publish run in scoped environments; every repo-code job fails closed if it can see the key', () => {
    const d = emit('main');
    const jobs = Object.fromEntries(jobsOf(d));
    expect(jobs.sign.environment).toEqual({ name: 'cra/sign', action: 'prepare' });
    expect(jobs.sign.before_script).toEqual([]); // no install, no repo code
    expect(jobs.publish.environment).toEqual({ name: 'cra/publish', action: 'prepare' });
    const guard = (d.default as { before_script: string[] }).before_script[0];
    expect(guard).toMatch(/test -z "\$\{CRA_SIGNING_KEY_B64:-\}" \|\| \{/);
  });

  it('ADR-0003 §5: every job probes the remote cache and falls back to local caching when it is down', () => {
    const cfg2 = parseConfig({ version: 1, apps: { shell: '@acme/shell' }, cache: { url: 'http://cacheiro.example.internal:8090' } }, {});
    const p = plan({ context: ctx, config: cfg2, projects, changedFiles: ['apps/app/src/x.ts'], affected: ['@acme/app'] });
    const d = JSON.parse(emitGitlab(p, cfg2, graph, projects, { image: 'i', tags: [], gitleaksImage: 'g', version: 'v' })) as Record<string, { before_script: string[] }>;
    expect(d.default.before_script).toContain('cra cache-check || unset NX_SELF_HOSTED_REMOTE_CACHE_SERVER');
  });

  it('child pipeline cancels the rest on the first failure', () => {
    expect(emit('mr').workflow).toEqual({ auto_cancel: { on_job_failure: 'all' } });
  });

  it('ADR-0017: telemetry and Nx Cloud are off in every child pipeline', () => {
    expect(emit('mr').variables).toMatchObject({ NX_NO_CLOUD: 'true', DO_NOT_TRACK: '1', TURBO_TELEMETRY_DISABLED: '1' });
  });
  it('ADR-0027: the evidence job holds the signing environment, runs no repo code, and promote staging records the revision it wrote', () => {
    const d = emit('candidate');
    const ev = d['record evidence'] as { environment: { name: string }; before_script: unknown[]; cache: unknown[]; script: string[]; needs: string[] };
    expect(ev.environment.name).toBe('cra/sign');
    expect(ev.before_script).toEqual([]);
    expect(ev.cache).toEqual([]);
    expect(ev.script).toEqual(['cra evidence --env staging --gate e2e-full --from .cra/promoted.json']);
    expect(ev.needs[0]).toBe('promote staging');
    const pr = d['promote staging'] as { script: string[]; artifacts: { paths: string[] } };
    expect(pr.script[0]).toBe('cra promote --from dev --to staging --record .cra/promoted.json');
    expect(pr.artifacts.paths).toEqual(['.cra/promoted.json']);
    const prod = d['promote prod'] as { rules: unknown[]; script: string[] };
    expect(prod.rules).toEqual([{ when: 'manual', allow_failure: true }]);
    expect(prod.script).toEqual(['cra promote --from staging --to prod']);
  });
  it('ADR-0027: main emits no promote job; a hotfix release job records the revision', () => {
    expect(Object.keys(emit('main')).filter((k) => k.startsWith('promote'))).toEqual([]);
    const rel = emit('release')['release staging'] as { script: string[] };
    expect(rel.script[0]).toContain('--record .cra/promoted.json');
  });
});
