// SPEC-003 Deployer backend: minimal S3 client (path-style, SigV4). Works with any S3-compatible store
// (RustFS locally, AWS S3 in production). No SDK dependency, so the runner image stays small.
import { createHash, createHmac } from 'node:crypto';

export interface S3Client {
  put(bucket: string, key: string, body: Buffer, contentType: string): Promise<void>;
  get(bucket: string, key: string): Promise<Buffer | null>;
}

const sha256 = (b: Buffer | string): string => createHash('sha256').update(b).digest('hex');
const hmac = (k: Buffer | string, s: string): Buffer => createHmac('sha256', k).update(s).digest();
const enc = (s: string): string => encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`);

export function s3Client(opts: { endpoint: string; accessKey: string; secretKey: string; region?: string }): S3Client {
  const region = opts.region ?? 'us-east-1';
  const base = new URL(opts.endpoint);

  async function request(method: 'PUT' | 'GET', bucket: string, key: string, body?: Buffer, contentType?: string): Promise<Response> {
    const path = `/${enc(bucket)}/${key.split('/').map(enc).join('/')}`;
    const now = new Date();
    const amzDate = now.toISOString().replace(/[:-]|\.\d{3}/g, '');
    const day = amzDate.slice(0, 8);
    const payloadHash = sha256(body ?? '');
    const headers: Record<string, string> = { host: base.host, 'x-amz-content-sha256': payloadHash, 'x-amz-date': amzDate };
    if (contentType) headers['content-type'] = contentType;
    const signed = Object.keys(headers).sort();
    const canonical = [method, path, '', ...signed.map((h) => `${h}:${headers[h]}`), '', signed.join(';'), payloadHash].join('\n');
    const scope = `${day}/${region}/s3/aws4_request`;
    const toSign = ['AWS4-HMAC-SHA256', amzDate, scope, sha256(canonical)].join('\n');
    const key4 = hmac(hmac(hmac(hmac(`AWS4${opts.secretKey}`, day), region), 's3'), 'aws4_request');
    const signature = createHmac('sha256', key4).update(toSign).digest('hex');
    headers.authorization = `AWS4-HMAC-SHA256 Credential=${opts.accessKey}/${scope}, SignedHeaders=${signed.join(';')}, Signature=${signature}`;
    delete headers.host;
    return fetch(new URL(path, base), { method, headers, body: body ? new Uint8Array(body) : undefined });
  }

  return {
    async put(bucket, key, body, contentType) {
      const r = await request('PUT', bucket, key, body, contentType);
      if (!r.ok) throw new Error(`S3 PUT ${bucket}/${key}: ${r.status} ${(await r.text()).slice(0, 200)}`);
    },
    async get(bucket, key) {
      const r = await request('GET', bucket, key);
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`S3 GET ${bucket}/${key}: ${r.status} ${(await r.text()).slice(0, 200)}`);
      return Buffer.from(await r.arrayBuffer());
    },
  };
}
