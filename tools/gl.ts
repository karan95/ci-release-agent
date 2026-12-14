// GitLab API helper for the demo (read_api token in .env: GITLAB_API_TOKEN). SPEC-009 measurement source.
process.stdout.on('error', (e: NodeJS.ErrnoException) => { if (e.code === 'EPIPE') process.exit(0); throw e; });
//   node tools/gl.ts status <pipelineId>          parent + child pipeline jobs with durations and queue time
//   node tools/gl.ts trace <jobId> [regex]        job log (ANSI stripped), optionally filtered
//   node tools/gl.ts latest [ref]                 latest pipelines
import { readFileSync, existsSync } from 'node:fs';

const env: Record<string, string> = {};
if (existsSync('.env')) for (const l of readFileSync('.env', 'utf8').split('\n')) { const m = /^([A-Z_]+)=(.*)$/.exec(l.trim()); if (m) env[m[1]] = m[2]; }
const TOKEN = process.env.GITLAB_API_TOKEN ?? env.GITLAB_API_TOKEN;
const PROJECT = encodeURIComponent(process.env.GL_PROJECT ?? 'your-group/acme-ui');
const API = `${process.env.GITLAB_URL ?? env.GITLAB_URL ?? 'https://gitlab.com'}/api/v4/projects/${PROJECT}`;
if (!TOKEN) throw new Error('GITLAB_API_TOKEN missing in .env');

async function get<T>(path: string, raw = false): Promise<T> {
  const r = await fetch(`${API}${path}`, { headers: { 'PRIVATE-TOKEN': TOKEN! } });
  if (!r.ok) throw new Error(`${path}: ${r.status} ${await r.text()}`);
  return (raw ? await r.text() : await r.json()) as T;
}

interface Job { id: number; name: string; status: string; duration: number | null; queued_duration: number | null; failure_reason?: string; stage: string }
interface Bridge { name: string; status: string; downstream_pipeline: { id: number; status: string } | null }
interface Pipeline { id: number; status: string; ref: string; source: string; duration: number | null; queued_duration: number | null; created_at: string; updated_at: string; started_at: string | null; finished_at: string | null }

const fmt = (s: number | null): string => (s == null ? '   -  ' : `${(s / 60).toFixed(1).padStart(5)}m`);
function printJobs(jobs: Job[], indent: string): void {
  for (const j of jobs.sort((a, b) => a.id - b.id))
    console.log(`${indent}${j.name.padEnd(26)} ${j.status.padEnd(9)} run ${fmt(j.duration)} queue ${fmt(j.queued_duration)} ${j.failure_reason ?? ''}`);
}

const [cmd, a1, a2] = process.argv.slice(2);
if (cmd === 'status') {
  const p = await get<Pipeline>(`/pipelines/${a1}`);
  const wall = p.finished_at ? (Date.parse(p.finished_at) - Date.parse(p.created_at)) / 1000 : null;
  console.log(`pipeline ${p.id} ${p.status} ref=${p.ref} source=${p.source} wall(created→finished)=${fmt(wall)}`);
  printJobs(await get<Job[]>(`/pipelines/${a1}/jobs?per_page=100`), '  ');
  for (const b of await get<Bridge[]>(`/pipelines/${a1}/bridges`)) {
    console.log(`  ${b.name} → child ${b.downstream_pipeline?.id ?? '-'} ${b.downstream_pipeline?.status ?? b.status}`);
    if (b.downstream_pipeline) printJobs(await get<Job[]>(`/pipelines/${b.downstream_pipeline.id}/jobs?per_page=100`), '    ');
  }
} else if (cmd === 'trace') {
  const log = (await get<string>(`/jobs/${a1}/trace`, true)).replace(/\x1b\[[0-9;]*[mK]/g, '');
  const re = a2 ? new RegExp(a2) : null;
  for (const l of log.split('\n')) if (!re || re.test(l)) console.log(l.replace(/^\S+Z \d{2}[OE] ?/, ''));
} else if (cmd === 'latest') {
  for (const p of await get<Pipeline[]>(`/pipelines?per_page=8${a1 ? `&ref=${encodeURIComponent(a1)}` : ''}`)) console.log(`${p.id} ${p.status.padEnd(9)} ${p.source.padEnd(20)} ${p.ref}`);
} else console.log('usage: node tools/gl.ts status <pipelineId> | trace <jobId> [regex] | latest [ref]');
