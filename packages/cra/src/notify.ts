// SPEC-009 R-2: one MR comment, updated in place: plan, lanes, and the FIRST failure with a log excerpt.
// Runs as `cra:report` in the PARENT pipeline after the child finishes or is cancelled (when: always), so the child can
// auto-cancel on its first failure. The API token is scoped to the `cra/report` environment: only this job sees it.
// Flakes (REQ-B09, SPEC-009 R-3): tests that failed and then passed on retry are listed, never counted as a plain pass.
import { existsSync, readFileSync } from 'node:fs';
import type { Plan } from './planner.ts';

interface Job { id: number; name: string; status: string; duration: number | null; queued_duration: number | null; finished_at: string | null; web_url: string; stage: string }
const MARKER = '<!-- cra-report -->';

/** Playwright's summary lists flaky tests under an "N flaky" line (a test that failed, then passed on retry). */
export function flakyTests(raw: string[]): string[] {
  const lines = raw.map((l) => l.replace(/^\S+Z \d{2}[OE] ?/, '').replace(/^@[\w/.-]+:\s?/, ''));
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    if (!/^\s*\d+ flaky\s*$/.test(lines[i])) continue;
    for (const t of lines.slice(i + 1, i + 25)) {
      if (/^\s*\d+ (passed|failed|skipped|did not run)/.test(t) || /^\s*$/.test(t)) break;
      if (t.includes('›')) out.push(t.replace(/\s*─+\s*$/, '').trim());
    }
  }
  return out;
}
const ICON: Record<string, string> = { success: '✅', failed: '❌', canceled: '⏹️ cancelled (first failure)', skipped: '⏭️', manual: '▶️', running: '🔄', pending: '⏳', created: '⏳' };

export async function mrReport(env: NodeJS.ProcessEnv, tokenEnv: string): Promise<void> {
  const api = env.CI_API_V4_URL;
  const project = env.CI_PROJECT_ID;
  const iid = env.CRA_MR_IID ?? env.CI_MERGE_REQUEST_IID;
  const token = env[tokenEnv];
  if (!api || !project || !iid) return console.log('mr-report: not an MR pipeline, nothing to post');
  if (!token) return console.log(`mr-report: ${tokenEnv} not available (scope it to the cra/report environment); skipping`);
  const h = { 'PRIVATE-TOKEN': token, 'Content-Type': 'application/json' };
  const get = async <T>(p: string): Promise<T> => (await (await fetch(`${api}/projects/${project}${p}`, { headers: h })).json()) as T;

  // Parent jobs + the child pipeline's jobs (found through the trigger job's downstream pipeline).
  const parent = (await get<Job[]>(`/pipelines/${env.CI_PIPELINE_ID}/jobs?per_page=100`)).filter((j) => j.name !== env.CI_JOB_NAME);
  const bridges = await get<{ downstream_pipeline: { id: number } | null }[]>(`/pipelines/${env.CI_PIPELINE_ID}/bridges`);
  const childId = bridges.find((b) => b.downstream_pipeline)?.downstream_pipeline?.id;
  const child = childId ? await get<Job[]>(`/pipelines/${childId}/jobs?per_page=100`) : [];
  const jobs = [...parent, ...child].filter((j) => j.status !== 'manual' || j.name.startsWith('e2e'));
  const trace = async (id: number): Promise<string[]> =>
    (await (await fetch(`${api}/projects/${project}/jobs/${id}/trace`, { headers: h })).text())
      .replace(/\x1b\[[0-9;]*[mK]/g, '')
      .split('\n')
      .map((l) => l.replace(/^\S+Z \d{2}[OE] ?/, ''));
  const flaky: string[] = [];
  for (const j of jobs.filter((x) => x.name.startsWith('e2e') && ['success', 'failed'].includes(x.status)))
    flaky.push(...flakyTests(await trace(j.id)).map((t) => `${j.name}: ${t}`));
  const plan: Plan | null = existsSync('.cra/plan.json') ? (JSON.parse(readFileSync('.cra/plan.json', 'utf8')) as Plan) : null;
  const failed = jobs.filter((j) => j.status === 'failed').sort((a, b) => Date.parse(a.finished_at ?? '') - Date.parse(b.finished_at ?? ''));
  const created = Date.parse(env.CRA_PIPELINE_CREATED_AT ?? '') || null;

  let excerpt = '';
  if (failed[0]) {
    const lines = (await trace(failed[0].id)).filter((l) => l.trim() && !/^section_(start|end)/.test(l));
    // Prefer the assertion / FAIL line over generic "error" noise.
    let hit = lines.findIndex((l) => /\bFAIL\b|AssertionError|error TS\d+|✖|× /.test(l));
    if (hit < 0) hit = lines.findIndex((l) => /error|fail/i.test(l) && !/Job failed|ELIFECYCLE/.test(l));
    const from = hit >= 0 ? Math.max(0, hit - 5) : Math.max(0, lines.length - 30);
    excerpt = lines.slice(from, from + 30).join('\n').slice(0, 4000);
  }

  const m = (s: number | null): string => (s == null ? '' : `${(s / 60).toFixed(1)}m`);
  const firstFailMin = failed[0]?.finished_at && created ? m((Date.parse(failed[0].finished_at) - created) / 1000) : '';
  const head = failed.length ? `### ❌ ${failed.length} job(s) failed. First: \`${failed[0].name}\`${firstFailMin ? ` after ${firstFailMin}` : ''}` : jobs.some((j) => ['running', 'pending', 'created'].includes(j.status)) ? '### 🔄 Pipeline still running' : flaky.length ? '### ✅ Passed, with flaky tests' : '### ✅ All checks passed';
  const body = [
    MARKER,
    head,
    plan ? `**Plan:** \`${plan.mode}\` · ${plan.affected.length} affected project(s) · cache \`${plan.cache}\` · e2e \`${plan.e2eTier}\`  \n**Why:** ${plan.reasons.join('; ')}` : '',
    '',
    flaky.length ? `**⚠️ Flaky (failed, then passed on retry): ${flaky.length}.** Counted as a flake, not a pass (REQ-B09); quarantine owner: CODEOWNERS.\n\n${flaky.map((f) => `- \`${f}\``).join('\n')}\n` : '',
    failed[0] ? `<details open><summary><b>${failed[0].name}</b>: <a href="${failed[0].web_url}">job log</a></summary>\n\n\`\`\`\n${excerpt}\n\`\`\`\n</details>\n` : '',
    '| | Job | Time |', '|---|---|---|',
    ...jobs.sort((a, b) => a.id - b.id).map((j) => `| ${ICON[j.status] ?? j.status} | [${j.name}](${j.web_url}) | ${m(j.duration)} |`),
    '',
    `<sub>ci-release-agent · pipeline ${env.CRA_PARENT_PIPELINE_ID ?? env.CI_PIPELINE_ID} · re-run everything: add label <code>ci::full</code> · full e2e: run the manual job</sub>`,
  ].join('\n');

  const notes = await get<{ id: number; body: string }[]>(`/merge_requests/${iid}/notes?per_page=100&sort=desc`);
  const mine = notes.find((n) => n.body.startsWith(MARKER));
  const url = `${api}/projects/${project}/merge_requests/${iid}/notes${mine ? `/${mine.id}` : ''}`;
  const r = await fetch(url, { method: mine ? 'PUT' : 'POST', headers: h, body: JSON.stringify({ body }) });
  console.log(`mr-report: ${mine ? 'updated' : 'posted'} comment on !${iid} (${r.status})`);
}
