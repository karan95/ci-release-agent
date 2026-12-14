// SPEC-003 ArtifactStore: JFrog Artifactory generic repo over REST (same calls against mock-jfrog and real JFrog).
export interface ArtifactStore {
  put(path: string, body: Buffer, props?: Record<string, string>): Promise<void>;
  get(path: string): Promise<Buffer | null>;
  exists(path: string): Promise<boolean>;
  /** Checksum recorded by the registry at deploy time (not recomputed). */
  recordedSha256(path: string): Promise<string | null>;
}

export class ArtifactRejected extends Error {}

export function jfrog(o: { url: string; repo: string; token: string }): ArtifactStore {
  const base = o.url.replace(/\/$/, '');
  const auth = { Authorization: `Bearer ${o.token}` };
  const url = (p: string, props?: Record<string, string>): string => {
    const enc = p.split('/').map(encodeURIComponent).join('/');
    const matrix = props ? Object.entries(props).map(([k, v]) => `;${encodeURIComponent(k)}=${encodeURIComponent(v)}`).join('') : '';
    return `${base}/artifactory/${o.repo}/${enc}${matrix}`;
  };
  return {
    async put(path, body, props) {
      const r = await fetch(url(path, props), { method: 'PUT', headers: auth, body: new Uint8Array(body) });
      if (r.status === 401) throw new ArtifactRejected(`JFrog ${path}: 401 no valid token. Publish tokens are protected variables: is this branch protected (main, release/*)?`);
      if (r.status === 403 || r.status === 409) throw new ArtifactRejected(`JFrog refused ${path}: ${(await r.text()).slice(0, 200)}`);
      if (!r.ok) throw new Error(`JFrog PUT ${path}: ${r.status}`);
    },
    async get(path) {
      const r = await fetch(url(path), { headers: auth });
      if (r.status === 404) return null;
      if (!r.ok) throw new Error(`JFrog GET ${path}: ${r.status}`);
      return Buffer.from(await r.arrayBuffer());
    },
    async exists(path) {
      const r = await fetch(url(path), { method: 'HEAD', headers: auth });
      return r.ok;
    },
    async recordedSha256(path) {
      const r = await fetch(`${base}/artifactory/api/storage/${o.repo}/${path.split('/').map(encodeURIComponent).join('/')}`, { headers: auth });
      if (!r.ok) return null;
      return ((await r.json()) as { checksums?: { sha256?: string } }).checksums?.sha256 ?? null;
    },
  };
}
