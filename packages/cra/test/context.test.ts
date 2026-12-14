import { describe, expect, it } from 'vitest';
import { detectContext, lastGreenMain } from '../src/context.ts';

const CI = { CI_API_V4_URL: 'https://gl.example/api/v4', CI_PROJECT_ID: '42', CI_COMMIT_BRANCH: 'main', CI_PIPELINE_ID: '900', CI_COMMIT_SHA: 'head' };
type Call = { url: string; headers: Record<string, string> };
const fake = (responses: ((c: Call) => { status: number; body?: unknown })[]) => {
  const calls: Call[] = [];
  const f = (async (url: string, init: { headers: Record<string, string> }) => {
    const c = { url, headers: init.headers };
    calls.push(c);
    const r = responses[Math.min(calls.length - 1, responses.length - 1)](c);
    return { ok: r.status < 300, status: r.status, json: async () => r.body } as Response;
  }) as unknown as typeof fetch;
  return { f, calls };
};

describe('SPEC-002 R-15: release candidate context', () => {
  const main = { CI_PIPELINE_SOURCE: 'web', CI_COMMIT_BRANCH: 'main', CI_DEFAULT_BRANCH: 'main' };
  it('default branch + CRA_CANDIDATE=1 → candidate, base unresolved (it plans everything and builds nothing)', () => {
    const c = detectContext({ ...main, CRA_CANDIDATE: '1' });
    expect(c.kind).toBe('candidate');
    expect(c.base).toBeNull();
  });
  it('the same pipeline without the variable is a normal main pipeline', () => {
    expect(detectContext(main).kind).toBe('main');
  });
  it('CRA_CANDIDATE on a feature branch is ignored (only the default branch can cut a candidate)', () => {
    expect(detectContext({ CI_PIPELINE_SOURCE: 'push', CI_COMMIT_BRANCH: 'feature/x', CI_DEFAULT_BRANCH: 'main', CRA_CANDIDATE: '1' }).kind).toBe('mr');
  });
});

describe('SPEC-002 R-1: main compares with the last green main commit', () => {
  it('main push → base unresolved in detectContext (never the previous push)', () => {
    const ctx = detectContext({ CI_PIPELINE_SOURCE: 'push', CI_COMMIT_BRANCH: 'main', CI_DEFAULT_BRANCH: 'main', CI_COMMIT_BEFORE_SHA: 'prev' });
    expect(ctx.kind).toBe('main');
    expect(ctx.base).toBeNull();
  });

  it('finds the newest successful pipeline other than this one, with the read token', async () => {
    const { f, calls } = fake([() => ({ status: 200, body: [{ id: 900, sha: 'head' }, { id: 880, sha: 'green1' }, { id: 870, sha: 'green0' }] })]);
    const r = await lastGreenMain({ ...CI, CRA_READ_TOKEN: 'ro' }, f);
    expect(r.sha).toBe('green1');
    expect(r.source).toContain('pipeline 880');
    expect(calls[0].url).toContain('/projects/42/pipelines?ref=main&status=success');
    expect(calls[0].headers['PRIVATE-TOKEN']).toBe('ro');
  });

  it('falls back to CI_JOB_TOKEN when the read token is refused', async () => {
    const { f, calls } = fake([() => ({ status: 403 }), () => ({ status: 200, body: [{ id: 850, sha: 'green' }] })]);
    const r = await lastGreenMain({ ...CI, CRA_READ_TOKEN: 'bad', CI_JOB_TOKEN: 'job' }, f);
    expect(r.sha).toBe('green');
    expect(calls[1].headers['JOB-TOKEN']).toBe('job');
  });

  it('no access, no green pipeline, or not in CI → null, so the planner runs everything (ADR-0012)', async () => {
    expect((await lastGreenMain({ ...CI, CI_JOB_TOKEN: 'job' }, fake([() => ({ status: 401 })]).f)).sha).toBeNull();
    expect((await lastGreenMain({ ...CI, CI_JOB_TOKEN: 'job' }, fake([() => ({ status: 200, body: [] })]).f)).sha).toBeNull();
    expect((await lastGreenMain({}, fake([() => ({ status: 200, body: [] })]).f)).sha).toBeNull();
  });
});
