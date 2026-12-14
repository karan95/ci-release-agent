// SPEC-009 R-4/R-5: pipeline metrics from the GitLab API (read_api token in .env).
process.stdout.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EPIPE') process.exit(0); throw e; });
//   node tools/report.ts [--ref-prefix replay/opt-] [--ids 1,2,3] [--label baseline] [--json out.json] [--md out.md]
// For each pipeline (incl. its child pipeline): wall time created→finished (what an engineer waits, queue included),
// time to first failure, per-job run + queue. Prints p50/p90 and per-stage medians.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';

const env: Record<string, string> = {};
if (existsSync('.env')) for (const l of readFileSync('.env', 'utf8').split('\n')) { const m = /^([A-Z_]+)=(.*)$/.exec(l.trim()); if (m) env[m[1]] = m[2]; }
const TOKEN = process.env.GITLAB_API_TOKEN ?? env.GITLAB_API_TOKEN;
const API = `${env.GITLAB_URL ?? 'https://gitlab.com'}/api/v4/projects/${encodeURIComponent(process.env.GL_PROJECT ?? 'your-group/acme-ui')}`;
const argv = process.argv.slice(2);
const opt = (n: string): string | undefined => (argv.includes(`--${n}`) ? argv[argv.indexOf(`--${n}`) + 1] : undefined);

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`${API}${path}`, { headers: { 'PRIVATE-TOKEN': TOKEN! } });
  if (!r.ok) throw new Error(`${path}: ${r.status}`);
  return (await r.json()) as T;
}
interface P { id: number; status: string; ref: string; source: string; created_at: string; finished_at: string | null; web_url: string }
interface J { name: string; status: string; duration: number | null; queued_duration: number | null; started_at: string | null; finished_at: string | null; stage: string }
interface B { downstream_pipeline: { id: number } | null }

const sec = (a: string, b: string): number => (Date.parse(b) - Date.parse(a)) / 1000;
const pct = (xs: number[], p: number): number => {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)];
};
const m = (s: number): string => (Number.isNaN(s) ? '-' : `${(s / 60).toFixed(1)}m`);
const shard = (n: string): string => n.replace(/ \d+\/\d+$/, '');

async function measure(p: P) {
  const jobs = [...(await get<J[]>(`/pipelines/${p.id}/jobs?per_page=100`))];
  for (const b of await get<B[]>(`/pipelines/${p.id}/bridges`))
    if (b.downstream_pipeline) jobs.push(...(await get<J[]>(`/pipelines/${b.downstream_pipeline.id}/jobs?per_page=100`)));
  const real = jobs.filter((j) => j.status !== 'manual' && j.status !== 'skipped' && j.status !== 'created');
  const failed = real.filter((j) => j.status === 'failed' && j.finished_at).sort((a, b) => Date.parse(a.finished_at!) - Date.parse(b.finished_at!));
  return {
    id: p.id, ref: p.ref, status: p.status, url: p.web_url,
    wall: p.finished_at ? sec(p.created_at, p.finished_at) : null,
    firstFailure: failed[0] ? sec(p.created_at, failed[0].finished_at!) : null,
    jobs: real.map((j) => ({ name: j.name, group: shard(j.name), status: j.status, run: j.duration ?? 0, queue: j.queued_duration ?? 0 })),
  };
}

const ids = opt('ids')?.split(',').map(Number);
const prefix = opt('ref-prefix');
let pipelines: P[] = [];
if (ids) pipelines = await Promise.all(ids.map((id) => get<P>(`/pipelines/${id}`)));
else {
  for (let page = 1; page <= 5; page++) pipelines.push(...(await get<P[]>(`/pipelines?per_page=100&page=${page}`)));
  if (prefix) pipelines = pipelines.filter((p) => p.ref.includes(prefix) || p.ref.startsWith('refs/merge-requests/'));
}
pipelines = pipelines.filter((p) => p.source !== 'parent_pipeline' && ['success', 'failed'].includes(p.status));
const rows = await Promise.all(pipelines.map(measure));
const done = rows.filter((r) => r.wall !== null);
const walls = done.map((r) => r.wall!);
const label = opt('label') ?? 'pipelines';

const groups = new Map<string, { run: number[]; queue: number[] }>();
for (const r of done) for (const j of r.jobs) {
  const g = groups.get(j.group) ?? { run: [], queue: [] };
  g.run.push(j.run); g.queue.push(j.queue); groups.set(j.group, g);
}
const lines = [
  `## ${label}: ${done.length} pipelines`,
  '',
  `| Metric | Value |`, `|---|---|`,
  `| Wall time p50 (created → finished, queue included) | **${m(pct(walls, 50))}** |`,
  `| Wall time p90 | ${m(pct(walls, 90))} |`,
  `| Min / max | ${m(Math.min(...walls))} / ${m(Math.max(...walls))} |`,
  `| Time to first failure p50 (failed pipelines) | ${m(pct(done.map((r) => r.firstFailure).filter((x): x is number => x !== null), 50))} |`,
  `| Failed pipelines | ${done.filter((r) => r.status === 'failed').length} |`,
  '',
  `| Job group | runs | run p50 | queue p50 | queue p90 |`, `|---|---|---|---|---|`,
  ...[...groups].map(([g, v]) => `| ${g} | ${v.run.length} | ${m(pct(v.run, 50))} | ${m(pct(v.queue, 50))} | ${m(pct(v.queue, 90))} |`),
];
console.log(lines.join('\n'));
if (opt('json')) writeFileSync(opt('json')!, JSON.stringify({ label, rows }, null, 2));
if (opt('md')) writeFileSync(opt('md')!, lines.join('\n') + '\n');
