// SPEC-007: mock-jfrog. The Artifactory REST subset the agent uses (generic repos):
//   PUT  /artifactory/{repo}/{path}[;k=v;k2=v2]   deploy (+ properties). Existing path -> 403 (no overwrite/delete permission)
//   GET|HEAD /artifactory/{repo}/{path}           download (X-Checksum-Sha256 = checksum recorded at deploy)
//   GET  /artifactory/api/storage/{repo}/{path}   file info or folder children
//   PUT  /artifactory/api/storage/{repo}/{path}?properties=k=v;k2=v2
//   POST /artifactory/api/search/aql              items.find({...}) subset: repo, path ($match glob), name
// Tokens (JFROG_TOKENS): `rw-*` may deploy, `ro-*` read only.
// Demo controls (CRA_MODE=mock): POST /__control/down|up, POST /__control/tamper?path=repo/path (changes bytes, not checksum).
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile, readdir, stat, access } from 'node:fs/promises';
import { dirname, join, normalize } from 'node:path';

const PORT = Number(process.env.PORT ?? '8081');
const DATA = process.env.DATA_DIR ?? '/data';
const MOCK = (process.env.CRA_MODE ?? 'mock') === 'mock';
const TOKENS = new Set((process.env.JFROG_TOKENS ?? 'ro-demo,rw-demo').split(',').map((t) => t.trim()).filter(Boolean));
let down = false;
// Demo evidence (ADR-0020): request counts per token *type* (ro-/rw-) and method. Token values are never recorded.
const usage: Record<string, number> = {};

interface Meta { sha256: string; size: number; created: string; properties: Record<string, string[]> }

const send = (res: ServerResponse, status: number, body: string | Buffer = '', type = 'text/plain'): void => {
  res.writeHead(status, { 'content-type': type });
  res.end(body);
};
const sendJson = (res: ServerResponse, status: number, v: unknown): void => send(res, status, JSON.stringify(v, null, 2), 'application/json');
const readBody = (req: IncomingMessage): Promise<Buffer> =>
  new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
const exists = async (p: string): Promise<boolean> => access(p).then(() => true, () => false);

function safePath(repoPath: string): string | null {
  const clean = normalize(repoPath).replace(/^\/+/, '');
  if (clean.startsWith('..') || clean.includes('/../') || clean.includes('__meta')) return null;
  return clean;
}
const filePath = (rp: string): string => join(DATA, 'files', rp);
const metaPath = (rp: string): string => join(DATA, '__meta', rp + '.json');

function parseProps(s: string): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const part of s.split(';').filter(Boolean)) {
    const [k, v = ''] = part.split('=');
    out[decodeURIComponent(k)] = v.split(',').map(decodeURIComponent);
  }
  return out;
}

function token(req: IncomingMessage): string | null {
  const m = /^Bearer (.+)$/.exec(req.headers.authorization ?? '');
  return m && TOKENS.has(m[1]) ? m[1] : null;
}

async function walk(dir: string, base = ''): Promise<string[]> {
  if (!(await exists(dir))) return [];
  const out: string[] = [];
  for (const e of await readdir(dir, { withFileTypes: true })) {
    const rel = base ? `${base}/${e.name}` : e.name;
    if (e.isDirectory()) out.push(...(await walk(join(dir, e.name), rel)));
    else out.push(rel);
  }
  return out;
}

const glob = (pattern: string): RegExp => new RegExp('^' + pattern.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*') + '$');

await mkdir(join(DATA, 'files'), { recursive: true });

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://local');
    const path = decodeURIComponent(url.pathname);
    if (path === '/healthz' || path === '/artifactory/api/system/ping') return send(res, 200, 'OK');

    if (MOCK && path === '/__stats') return sendJson(res, 200, { usage });
    if (MOCK && path === '/__control/reset-stats' && req.method === 'POST') { for (const k of Object.keys(usage)) delete usage[k]; return send(res, 200, 'reset'); }
    if (MOCK && path.startsWith('/__control/') && req.method === 'POST') {
      if (path === '/__control/down') { down = true; return send(res, 200, 'jfrog down'); }
      if (path === '/__control/up') { down = false; return send(res, 200, 'jfrog up'); }
      if (path === '/__control/tamper') {
        const rp = safePath(url.searchParams.get('path') ?? '');
        if (!rp || !(await exists(filePath(rp)))) return send(res, 404, 'no such artifact');
        const bytes = await readFile(filePath(rp));
        await writeFile(filePath(rp), Buffer.concat([bytes, Buffer.from('\n/* tampered */\n')]));
        return send(res, 200, `tampered ${rp} (checksum metadata left unchanged)`);
      }
      return send(res, 404, 'unknown control');
    }

    if (down) return send(res, 503, 'artifactory unavailable (demo control)');
    const tok = token(req);
    if (!tok) return sendJson(res, 401, { errors: [{ status: 401, message: 'Bad credentials' }] });
    const kind = `${tok.startsWith('rw-') ? 'rw' : 'ro'} ${req.method}`;
    usage[kind] = (usage[kind] ?? 0) + 1;

    // AQL subset
    if (path === '/artifactory/api/search/aql' && req.method === 'POST') {
      const body = (await readBody(req)).toString();
      const m = /items\.find\(([\s\S]*)\)/.exec(body);
      const q = m ? (JSON.parse(m[1]) as { repo?: string; path?: string | { $match: string }; name?: string | { $match: string } }) : {};
      const match = (v: string, c?: string | { $match: string }): boolean => (c === undefined ? true : typeof c === 'string' ? v === c : glob(c.$match).test(v));
      const results = [];
      for (const rel of await walk(join(DATA, 'files'))) {
        const [repo, ...rest] = rel.split('/');
        const name = rest.pop() ?? '';
        const p = rest.join('/') || '.';
        if (match(repo, q.repo) && match(p, q.path) && match(name, q.name)) {
          const meta = JSON.parse(await readFile(metaPath(rel), 'utf8')) as Meta;
          results.push({ repo, path: p, name, size: meta.size, created: meta.created, sha256: meta.sha256 });
        }
      }
      return sendJson(res, 200, { results, range: { start_pos: 0, end_pos: results.length, total: results.length } });
    }

    // storage API
    const st = /^\/artifactory\/api\/storage\/(.+)$/.exec(path);
    if (st) {
      const rp = safePath(st[1]);
      if (!rp) return send(res, 400, 'bad path');
      if (req.method === 'PUT' && url.searchParams.has('properties')) {
        if (!tok.startsWith('rw-')) return sendJson(res, 403, { errors: [{ status: 403, message: 'read-only token' }] });
        if (!(await exists(metaPath(rp)))) return send(res, 404, 'not found');
        const meta = JSON.parse(await readFile(metaPath(rp), 'utf8')) as Meta;
        Object.assign(meta.properties, parseProps(url.searchParams.get('properties') ?? ''));
        await writeFile(metaPath(rp), JSON.stringify(meta));
        return send(res, 204);
      }
      const fp = filePath(rp);
      if (!(await exists(fp))) return sendJson(res, 404, { errors: [{ status: 404, message: 'Unable to find item' }] });
      const s = await stat(fp);
      const [repo, ...rest] = rp.split('/');
      if (s.isDirectory()) {
        const children = (await readdir(fp, { withFileTypes: true })).map((e) => ({ uri: '/' + e.name, folder: e.isDirectory() }));
        return sendJson(res, 200, { repo, path: '/' + rest.join('/'), children });
      }
      const meta = JSON.parse(await readFile(metaPath(rp), 'utf8')) as Meta;
      if (url.searchParams.has('properties')) return sendJson(res, 200, { properties: meta.properties });
      return sendJson(res, 200, { repo, path: '/' + rest.join('/'), size: String(meta.size), created: meta.created, checksums: { sha256: meta.sha256 } });
    }

    // deploy / download
    const dl = /^\/artifactory\/(.+)$/.exec(path);
    if (dl) {
      const [rawPath, ...propParts] = dl[1].split(';');
      const rp = safePath(rawPath);
      if (!rp || !rp.includes('/')) return send(res, 400, 'path must be {repo}/{path}');
      const fp = filePath(rp);
      if (req.method === 'PUT') {
        if (!tok.startsWith('rw-')) return sendJson(res, 403, { errors: [{ status: 403, message: 'read-only token' }] });
        if (await exists(fp)) return sendJson(res, 403, { errors: [{ status: 403, message: `Not enough permissions to overwrite artifact '${rp}' (artifacts are immutable, SPEC-004)` }] });
        const body = await readBody(req);
        await mkdir(dirname(fp), { recursive: true });
        await mkdir(dirname(metaPath(rp)), { recursive: true });
        await writeFile(fp, body, { flag: 'wx' });
        const meta: Meta = { sha256: createHash('sha256').update(body).digest('hex'), size: body.length, created: new Date().toISOString(), properties: parseProps(propParts.join(';')) };
        await writeFile(metaPath(rp), JSON.stringify(meta));
        return sendJson(res, 201, { repo: rp.split('/')[0], path: '/' + rp.split('/').slice(1).join('/'), size: String(body.length), checksums: { sha256: meta.sha256 } });
      }
      if (req.method === 'GET' || req.method === 'HEAD') {
        if (!(await exists(fp)) || (await stat(fp)).isDirectory()) return sendJson(res, 404, { errors: [{ status: 404, message: 'File not found.' }] });
        const meta = JSON.parse(await readFile(metaPath(rp), 'utf8')) as Meta;
        const body = await readFile(fp);
        res.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length, 'x-checksum-sha256': meta.sha256 });
        return res.end(req.method === 'HEAD' ? undefined : body);
      }
      return send(res, 405, 'method not allowed');
    }
    return send(res, 404, 'not found');
  } catch (err) {
    send(res, 500, String(err));
  }
}).listen(PORT, () => console.log(`mock-jfrog on :${PORT}`));
