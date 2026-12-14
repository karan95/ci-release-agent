// SPEC-007: mock-cacheiro. Implements the Nx self-hosted remote cache API (OpenAPI 1.0.0):
//   GET /v1/cache/{hash}  200 octet-stream | 401 | 403 | 404
//   PUT /v1/cache/{hash}  200 | 401 | 403 (read-only token) | 409 (key exists, never overwritten)
// Tokens (CACHE_TOKENS, comma separated): `ro-*` read-only, `rw-*` read-write (ADR-0003).
// Demo controls (CRA_MODE=mock only): POST /__control/down|up, POST /__control/poison/{hash}, GET /__stats.
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { mkdir, readFile, writeFile, access } from 'node:fs/promises';
import { join } from 'node:path';

const PORT = Number(process.env.PORT ?? '8090');
const DATA = process.env.DATA_DIR ?? '/data';
const MOCK = (process.env.CRA_MODE ?? 'mock') === 'mock';
const TOKENS = new Set((process.env.CACHE_TOKENS ?? 'ro-demo,rw-demo').split(',').map((t) => t.trim()).filter(Boolean));
const HASH = /^[A-Za-z0-9_-]{1,256}$/;

let down = false;
const stats = { hits: 0, misses: 0, puts: 0, rejectedReadOnly: 0, rejectedExists: 0, unauthorized: 0 };

function send(res: ServerResponse, status: number, body: string | Buffer = '', type = 'text/plain'): void {
  res.writeHead(status, { 'content-type': type });
  res.end(body);
}

function readBody(req: IncomingMessage): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on('data', (c: Buffer) => chunks.push(c));
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

async function exists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

function token(req: IncomingMessage): string | null {
  const h = req.headers.authorization ?? '';
  const m = /^Bearer (.+)$/.exec(h);
  return m && TOKENS.has(m[1]) ? m[1] : null;
}

await mkdir(DATA, { recursive: true });

createServer(async (req, res) => {
  try {
    const url = new URL(req.url ?? '/', 'http://local');
    if (url.pathname === '/healthz') return send(res, 200, 'ok');

    if (MOCK && url.pathname.startsWith('/__')) {
      if (url.pathname === '/__stats') return send(res, 200, JSON.stringify({ down, ...stats }), 'application/json');
      if (req.method === 'POST' && url.pathname === '/__control/down') { down = true; return send(res, 200, 'cache down'); }
      if (req.method === 'POST' && url.pathname === '/__control/up') { down = false; return send(res, 200, 'cache up'); }
      const poison = /^\/__control\/poison\/(.+)$/.exec(url.pathname);
      if (req.method === 'POST' && poison && HASH.test(poison[1])) {
        // Simulates an attacker who bypassed the 409 rule (e.g. a bucket-based cache). The nightly parity run must catch it.
        await writeFile(join(DATA, poison[1]), Buffer.from('poisoned-entry'));
        return send(res, 200, `poisoned ${poison[1]}`);
      }
      return send(res, 404, 'unknown control');
    }

    const m = /^\/v1\/cache\/(.+)$/.exec(url.pathname);
    if (!m || !HASH.test(m[1])) return send(res, 404, 'not found');
    if (down) return send(res, 503, 'cache unavailable (demo control)');
    const tok = token(req);
    if (!tok) { stats.unauthorized++; return send(res, 401, 'missing or invalid token'); }
    const file = join(DATA, m[1]);

    if (req.method === 'GET') {
      if (!(await exists(file))) { stats.misses++; return send(res, 404, 'not found'); }
      stats.hits++;
      return send(res, 200, await readFile(file), 'application/octet-stream');
    }
    if (req.method === 'PUT') {
      if (!tok.startsWith('rw-')) { stats.rejectedReadOnly++; return send(res, 403, 'read-only token: this pipeline may read the cache but not write it (ADR-0003)'); }
      if (!req.headers['content-length']) return send(res, 400, 'Content-Length required');
      if (await exists(file)) { stats.rejectedExists++; return send(res, 409, 'record exists and cannot be overwritten'); }
      await writeFile(file, await readBody(req), { flag: 'wx' });
      stats.puts++;
      return send(res, 200, 'stored');
    }
    return send(res, 405, 'method not allowed');
  } catch (err) {
    send(res, 500, String(err));
  }
}).listen(PORT, () => console.log(`mock-cacheiro on :${PORT} (tokens: ${[...TOKENS].map((t) => t.slice(0, 3) + '*').join(', ')})`));
