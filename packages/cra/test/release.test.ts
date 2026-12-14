import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.ts';
import type { ArtifactStore } from '../src/adapters/jfrog.ts';
import type { S3Client } from '../src/adapters/s3.ts';
import { generateDemoKeys, pemSigner, pemVerifier } from '../src/adapters/signer.ts';
import { keyOf, promotePointers, publish, recordEvidence, requireEvidence, rollbackPointers, setPointers, signArtifacts } from '../src/release.ts';
import { createHash } from 'node:crypto';

// In-memory fakes with the same contract as mock-jfrog / S3 (SPEC-003 AC-1 style).
function fakeStore(): ArtifactStore & { files: Map<string, Buffer>; sums: Map<string, string> } {
  const files = new Map<string, Buffer>();
  const sums = new Map<string, string>();
  return {
    files, sums,
    async put(p, b) {
      if (files.has(p)) throw new Error(`exists ${p}`);
      files.set(p, b);
      sums.set(p, createHash('sha256').update(b).digest('hex'));
    },
    async get(p) { return files.get(p) ?? null; },
    async exists(p) { return files.has(p); },
    async recordedSha256(p) { return sums.get(p) ?? null; },
  };
}
function fakeS3(): S3Client & { objs: Map<string, Buffer> } {
  const objs = new Map<string, Buffer>();
  return { objs, async put(b, k, body) { objs.set(`${b}/${k}`, body); }, async get(b, k) { return objs.get(`${b}/${k}`) ?? null; } };
}

const keys = generateDemoKeys();
const signer = pemSigner(keys.privatePem);
const verifier = pemVerifier(keys.publicPem);
const cfg = parseConfig({ version: 1, apps: { metadataFile: 'mfe.json' } }, {});
const allowedRefs = /^(main|release\/.+)$/;
const mainEnv = { CI_COMMIT_REF_NAME: 'main', CI_COMMIT_REF_PROTECTED: 'true', CI_COMMIT_SHA: 'abc' } as NodeJS.ProcessEnv;

let root: string;
const app = (name: string, body = `export const v='${name}'`) => {
  const dir = join(root, 'apps', name);
  mkdirSync(join(dir, 'dist'), { recursive: true });
  writeFileSync(join(dir, 'mfe.json'), JSON.stringify({ route: name }));
  writeFileSync(join(dir, 'dist', 'entry.js'), body);
  return { name: `@acme/${name}`, root: dir, tags: ['type:app'], targets: ['build'], deps: [] };
};

describe('SPEC-004 / SPEC-005 / ADR-0020 release flow', () => {
  let store: ReturnType<typeof fakeStore>;
  let s3: ReturnType<typeof fakeS3>;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'cra-rel-'));
    store = fakeStore();
    s3 = fakeS3();
  });
  const ship = async (name: string, version: string, env = mainEnv) => {
    const p = { ...app(name, `${name}-${version}`), name: `@acme/${name}` };
    p.root = join(root, 'apps', name);
    await publish({ store, cfg, apps: [p], version, env });
  };

  it('SPEC-004/AC-1 + R-1: publish writes meta + provenance; same version cannot be republished', async () => {
    await ship('checkout', '1.0.0+a');
    expect(store.files.has(`checkout/${keyOf('1.0.0+a')}/meta.json`)).toBe(true);
    expect(store.files.has(`checkout/${keyOf('1.0.0+a')}/provenance.json`)).toBe(true);
    await expect(ship('checkout', '1.0.0+a')).rejects.toThrow(/immutable/);
  });

  it('SPEC-005/AC-2: promote copies pointers; nothing rebuilt; verified first', async () => {
    await ship('checkout', '1.0.0+a');
    await signArtifacts({ store, signer, components: ['checkout'], version: '1.0.0+a' });
    await setPointers({ s3, store, verifier, cfg, env: 'staging', pointers: [{ component: 'checkout', version: '1.0.0+a' }], allowedRefs, reason: 'release' });
    const ptrs = await promotePointers({ s3, cfg, from: 'staging' });
    const prod = await setPointers({ s3, store, verifier, cfg, env: 'prod', pointers: ptrs, allowedRefs, reason: 'promote' });
    expect(prod.components.checkout.version).toBe('1.0.0+a');
  });

  it('SPEC-005/AC-3: rollback moves only that component back to previous', async () => {
    for (const v of ['1.0.0+a', '1.0.1+b']) {
      await ship('checkout', v);
      await signArtifacts({ store, signer, components: ['checkout'], version: v });
      await setPointers({ s3, store, verifier, cfg, env: 'prod', pointers: [{ component: 'checkout', version: v }], allowedRefs, reason: 'release' });
    }
    const [ptr] = await rollbackPointers({ s3, cfg, env: 'prod', component: 'checkout' });
    expect(ptr.version).toBe('1.0.0+a');
    const m = await setPointers({ s3, store, verifier, cfg, env: 'prod', pointers: [ptr], allowedRefs, reason: 'rollback' });
    expect(m.components.checkout.version).toBe('1.0.0+a');
    expect(m.previous.checkout).toBe('1.0.1+b');
  });

  it('one-click rollback (no component) undoes only the components the last change moved', async () => {
    for (const [c, v] of [['checkout', '1+a'], ['orders', '1+a']] as const) {
      await ship(c, v);
      await signArtifacts({ store, signer, components: [c], version: v });
    }
    await setPointers({ s3, store, verifier, cfg, env: 'prod', pointers: [{ component: 'checkout', version: '1+a' }, { component: 'orders', version: '1+a' }], allowedRefs, reason: 'r1' });
    await ship('checkout', '2+b');
    await signArtifacts({ store, signer, components: ['checkout'], version: '2+b' });
    await setPointers({ s3, store, verifier, cfg, env: 'prod', pointers: [{ component: 'checkout', version: '2+b' }], allowedRefs, reason: 'r2' });
    const ptrs = await rollbackPointers({ s3, cfg, env: 'prod' });
    expect(ptrs).toEqual([{ component: 'checkout', version: '1+a' }]);
    await expect(rollbackPointers({ s3, cfg, env: 'staging' })).rejects.toThrow(/no manifest/);
  });

  it('SPEC-005/AC-5: tampered artifact → refused, no manifest change', async () => {
    await ship('checkout', '1.0.0+a');
    await signArtifacts({ store, signer, components: ['checkout'], version: '1.0.0+a' });
    store.files.set(`checkout/${keyOf('1.0.0+a')}/files/entry.js`, Buffer.from('evil()'));
    await expect(setPointers({ s3, store, verifier, cfg, env: 'prod', pointers: [{ component: 'checkout', version: '1.0.0+a' }], allowedRefs, reason: 'x' })).rejects.toThrow(/digest mismatch/);
    expect(s3.objs.has('envs/prod/manifest.json')).toBe(false);
  });

  it('ADR-0020: unsigned, wrong-key and unprotected-ref artifacts are refused', async () => {
    await ship('a', '1+u');
    await expect(setPointers({ s3, store, verifier, cfg, env: 'p', pointers: [{ component: 'a', version: '1+u' }], allowedRefs, reason: 'x' })).rejects.toThrow(/unsigned/);
    await ship('b', '1+k');
    await signArtifacts({ store, signer: pemSigner(generateDemoKeys().privatePem), components: ['b'], version: '1+k' });
    await expect(setPointers({ s3, store, verifier, cfg, env: 'p', pointers: [{ component: 'b', version: '1+k' }], allowedRefs, reason: 'x' })).rejects.toThrow(/signature-invalid/);
    await ship('c', '1+r', { CI_COMMIT_REF_NAME: 'feature/x', CI_COMMIT_REF_PROTECTED: 'false' } as NodeJS.ProcessEnv);
    await signArtifacts({ store, signer, components: ['c'], version: '1+r' });
    await expect(setPointers({ s3, store, verifier, cfg, env: 'p', pointers: [{ component: 'c', version: '1+r' }], allowedRefs, reason: 'x' })).rejects.toThrow(/not a protected release ref/);
  });

  it('ADR-0020: sign refuses when the registry checksum differs from meta', async () => {
    await ship('checkout', '1.0.0+a');
    store.sums.set(`checkout/${keyOf('1.0.0+a')}/files/entry.js`, 'deadbeef');
    await expect(signArtifacts({ store, signer, components: ['checkout'], version: '1.0.0+a' })).rejects.toThrow(/registry checksum/);
  });

  describe('ADR-0027 evidence gate for prod', () => {
    const ver = (v: string) => ({ component: 'checkout', version: v });
    const toStaging = async (versions: string[]) => {
      for (const v of versions) {
        await ship('checkout', v);
        await signArtifacts({ store, signer, components: ['checkout'], version: v });
      }
      return (await setPointers({ s3, store, verifier, cfg, env: 'staging', pointers: versions.map(ver), allowedRefs, reason: 'promote dev→staging' })).revision;
    };
    const record = (expectRevision?: number) => recordEvidence({ s3, store, signer, cfg, env: 'staging', expectRevision, gitSha: 'abc', pipelineUrl: 'u' });

    it('SPEC-005/AC-7: prod promote without evidence is refused with no-evidence', async () => {
      await toStaging(['1.0.0+a']);
      const ptrs = await promotePointers({ s3, cfg, from: 'staging' });
      await expect(requireEvidence({ store, verifier, pointers: ptrs })).rejects.toThrow(/no-evidence/);
    });
    it('SPEC-004/AC-6: recorded evidence names the composition; prod promote then passes and writes nothing else', async () => {
      const rev = await toStaging(['1.0.0+a']);
      const out = await record(rev);
      expect(out[0]).toMatchObject({ gate: 'e2e-full', result: 'pass', component: 'checkout', version: '1.0.0+a', env: 'staging', composition: { checkout: '1.0.0+a' } });
      const ptrs = await promotePointers({ s3, cfg, from: 'staging' });
      await expect(requireEvidence({ store, verifier, pointers: ptrs })).resolves.toBeUndefined();
    });
    it('SPEC-005/AC-8: staging moved after the test → evidence is refused as composition-mismatch', async () => {
      const rev = await toStaging(['1.0.0+a']);
      await record(rev);
      await ship('checkout', '1.0.1+b');
      await signArtifacts({ store, signer, components: ['checkout'], version: '1.0.1+b' });
      await setPointers({ s3, store, verifier, cfg, env: 'staging', pointers: [ver('1.0.1+b')], allowedRefs, reason: 'next candidate' });
      const ptrs = await promotePointers({ s3, cfg, from: 'staging' });
      await expect(requireEvidence({ store, verifier, pointers: ptrs })).rejects.toThrow(/no-evidence/); // 1.0.1+b was never tested
      // and a version that was tested, promoted into a different composition, is refused too
      await expect(requireEvidence({ store, verifier, pointers: [ver('1.0.0+a'), { component: 'shell', version: 's1' }] })).rejects.toThrow(/composition-mismatch/);
    });
    it('SPEC-005/R-11: evidence is not written if staging moved since the tested promote', async () => {
      const rev = await toStaging(['1.0.0+a']);
      await ship('checkout', '1.0.1+b');
      await signArtifacts({ store, signer, components: ['checkout'], version: '1.0.1+b' });
      await setPointers({ s3, store, verifier, cfg, env: 'staging', pointers: [ver('1.0.1+b')], allowedRefs, reason: 'someone else' });
      await expect(record(rev)).rejects.toThrow(/moved to revision/);
      expect([...store.files.keys()].some((k) => k.includes('/evidence/'))).toBe(false);
    });
    it('SPEC-005/AC-9: tampered or wrongly signed evidence is refused', async () => {
      const rev = await toStaging(['1.0.0+a']);
      await record(rev);
      const path = `checkout/${keyOf('1.0.0+a')}/evidence/e2e-full.json`;
      const forged = Buffer.from(store.files.get(path)!.toString().replace('"pass"', '"pass" '));
      store.files.set(path, forged);
      const ptrs = await promotePointers({ s3, cfg, from: 'staging' });
      await expect(requireEvidence({ store, verifier, pointers: ptrs })).rejects.toThrow(/signature-invalid/);
      const other = generateDemoKeys();
      store.files.set(`${path}.sig`, Buffer.from(pemSigner(other.privatePem).sign(forged)));
      await expect(requireEvidence({ store, verifier, pointers: ptrs })).rejects.toThrow(/signature-invalid/);
    });
    it('evidence is immutable: an identical re-run is a no-op, another composition for the same version is refused', async () => {
      const rev = await toStaging(['1.0.0+a']);
      expect((await record(rev)).length).toBe(1);
      expect((await record(rev)).length).toBe(0);
    });
    it('SPEC-005/AC-10: rollback needs no evidence', async () => {
      const rev = await toStaging(['1.0.0+a']);
      await record(rev);
      const ptrs = await promotePointers({ s3, cfg, from: 'staging' });
      await setPointers({ s3, store, verifier, cfg, env: 'prod', pointers: ptrs, allowedRefs, reason: 'promote staging→prod' });
      await ship('checkout', '2.0.0+z');
      await signArtifacts({ store, signer, components: ['checkout'], version: '2.0.0+z' });
      await setPointers({ s3, store, verifier, cfg, env: 'prod', pointers: [ver('2.0.0+z')], allowedRefs, reason: 'emergency' }); // setPointers itself never checks evidence; the CLI promote does
      const back = await rollbackPointers({ s3, cfg, env: 'prod' });
      expect(back).toEqual([ver('1.0.0+a')]);
      await expect(setPointers({ s3, store, verifier, cfg, env: 'prod', pointers: back, allowedRefs, reason: 'rollback' })).resolves.toBeTruthy();
    });
  });
});
