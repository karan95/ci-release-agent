// SPEC-002 R-1, SPEC-003 CiEmitter.context/resolveBase (GitLab). Pure detection + small git helpers.
import { execFileSync } from 'node:child_process';

export type ContextKind = 'mr' | 'merge-train' | 'main' | 'candidate' | 'release' | 'hotfix' | 'nightly' | 'renovate';

export interface CiContext {
  kind: ContextKind;
  head: string;
  base: string | null; // null → unresolvable → full plan (ADR-0012)
  baseSource: string;
  labels: string[];
  previewId: string;
  pipelineIid: string;
  branch: string;
  forceFull: boolean;
}

type Env = Record<string, string | undefined>;
const ZERO = /^0+$/;

export function detectContext(env: Env, opts: { releasePattern?: RegExp } = {}): CiContext {
  const release = opts.releasePattern ?? /^release\//;
  const head = env.CI_COMMIT_SHA ?? 'HEAD';
  const labels = (env.CI_MERGE_REQUEST_LABELS ?? '').split(',').map((s) => s.trim()).filter(Boolean);
  const pipelineIid = env.CI_PIPELINE_IID ?? 'local';
  const forceFull = env.CRA_FORCE_FULL === '1' || labels.includes('ci::full');
  const override = env.CRA_CONTEXT as ContextKind | undefined; // simulate a context (e.g. merge-train without Premium, OQ-16)

  if (env.CI_PIPELINE_SOURCE === 'merge_request_event') {
    const source = env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME ?? '';
    const target = env.CI_MERGE_REQUEST_TARGET_BRANCH_NAME ?? '';
    const evt = env.CI_MERGE_REQUEST_EVENT_TYPE ?? 'detached';
    let kind: ContextKind = evt === 'merge_train' ? 'merge-train' : source.startsWith('renovate/') ? 'renovate' : release.test(target) ? 'hotfix' : 'mr';
    if (override) kind = override;
    // merged results / merge train: HEAD is a merge commit on top of the target → compare with the target SHA (baseMode: target).
    const base =
      evt === 'merged_result' || evt === 'merge_train'
        ? (env.CI_MERGE_REQUEST_TARGET_BRANCH_SHA ?? null)
        : (env.CI_MERGE_REQUEST_DIFF_BASE_SHA ?? null);
    return {
      kind, head, base: base || null, baseSource: evt === 'detached' ? 'CI_MERGE_REQUEST_DIFF_BASE_SHA' : 'CI_MERGE_REQUEST_TARGET_BRANCH_SHA',
      labels, previewId: `mr-${env.CI_MERGE_REQUEST_IID ?? pipelineIid}`, pipelineIid, branch: source, forceFull,
    };
  }

  const branch = env.CI_COMMIT_BRANCH ?? '';
  const before = env.CI_COMMIT_BEFORE_SHA ?? '';
  const pushBase = before && !ZERO.test(before) ? before : null; // first push of a branch → null → full
  const common = { head, labels, previewId: `p-${pipelineIid}`, pipelineIid, branch, forceFull };
  if (env.CI_PIPELINE_SOURCE === 'schedule') return { kind: override ?? 'nightly', base: null, baseSource: 'schedule', ...common };
  if (release.test(branch)) return { kind: override ?? 'release', base: null, baseSource: 'release (always full)', ...common };
  // ADR-0027: a release candidate is a pipeline on the default branch started with CRA_CANDIDATE=1. It builds nothing.
  if (branch && branch === env.CI_DEFAULT_BRANCH && (env.CRA_CANDIDATE === '1' || override === 'candidate'))
    return { kind: override ?? 'candidate', base: null, baseSource: 'release candidate (promotes what dev runs)', ...common };
  if (branch && branch === env.CI_DEFAULT_BRANCH)
    // SPEC-002 R-1: main compares with the last *green* main commit, never the previous push. Newer main pipelines cancel
    // older ones, so the previous push may never have been checked (found 2026-12-02: a broken main went green).
    // `cra plan` resolves it with lastGreenMain(); unresolved → base null → full plan (ADR-0012).
    return { kind: override ?? 'main', base: null, baseSource: 'last green main (not resolved)', ...common };
  return { kind: override ?? 'mr', base: pushBase, baseSource: 'CI_COMMIT_BEFORE_SHA (branch push)', ...common };
}

/** SPEC-002 R-1: SHA of the newest successful pipeline on this branch, other than the current one. Read-only API call with
 *  CRA_READ_TOKEN (read_api), else CI_JOB_TOKEN. Any failure → null, and the caller plans everything (fail-safe). */
export async function lastGreenMain(env: Env, fetchImpl: typeof fetch = fetch): Promise<{ sha: string | null; source: string }> {
  const api = env.CI_API_V4_URL;
  const project = env.CI_PROJECT_ID;
  const ref = env.CI_COMMIT_BRANCH;
  if (!api || !project || !ref) return { sha: null, source: 'last green main: not running in GitLab CI' };
  const tries: [string, Record<string, string>][] = [];
  if (env.CRA_READ_TOKEN) tries.push(['CRA_READ_TOKEN', { 'PRIVATE-TOKEN': env.CRA_READ_TOKEN }]);
  if (env.CI_JOB_TOKEN) tries.push(['CI_JOB_TOKEN', { 'JOB-TOKEN': env.CI_JOB_TOKEN }]);
  const url = `${api}/projects/${encodeURIComponent(project)}/pipelines?ref=${encodeURIComponent(ref)}&status=success&order_by=id&sort=desc&per_page=10`;
  for (const [name, headers] of tries) {
    try {
      const r = await fetchImpl(url, { headers, signal: AbortSignal.timeout(5000) });
      if (!r.ok) continue;
      const list = (await r.json()) as { id: number; sha: string }[];
      const hit = list.find((p) => String(p.id) !== env.CI_PIPELINE_ID && p.sha !== env.CI_COMMIT_SHA);
      return hit ? { sha: hit.sha, source: `last green main: pipeline ${hit.id} (${name})` } : { sha: null, source: `last green main: none found (${name})` };
    } catch {
      /* try the next credential */
    }
  }
  return { sha: null, source: 'last green main: API not reachable or no read access (set CRA_READ_TOKEN)' };
}

const git = (args: string[]): string => execFileSync('git', args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();

/** Make sure `sha` exists locally (GitLab clones are shallow). Returns false if it can't be fetched. */
export function ensureCommit(sha: string): boolean {
  const has = (): boolean => {
    try {
      git(['cat-file', '-e', `${sha}^{commit}`]);
      return true;
    } catch {
      return false;
    }
  };
  if (has()) return true;
  for (const attempt of [['fetch', '--quiet', '--depth=200', 'origin', sha], ['fetch', '--quiet', '--deepen=500']]) {
    try {
      git(attempt);
    } catch {
      /* try next */
    }
    if (has()) return true;
  }
  return false;
}

export function changedFiles(base: string, head: string): string[] {
  return git(['diff', '--name-only', base, head]).split('\n').filter(Boolean);
}
