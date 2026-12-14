// SPEC-003 Signer (ADR-0020). ECDSA P-256 / SHA-256, DER signature in base64: the format `cosign sign-blob` produces and
// `cosign verify-blob --key pub.pem --signature x.sig blob` checks. POC key comes from env (PEM); production uses
// cosign with a KMS key ref (hashivault:// awskms://) behind this same interface.
import { createPrivateKey, createPublicKey, generateKeyPairSync, sign, verify } from 'node:crypto';

export interface Signer {
  sign(payload: Buffer): string;
}
export interface Verifier {
  verify(payload: Buffer, signatureB64: string): boolean;
}

export function pemSigner(privatePem: string): Signer {
  const key = createPrivateKey(privatePem);
  return { sign: (payload) => sign('sha256', payload, key).toString('base64') };
}

export function pemVerifier(publicPem: string): Verifier {
  const key = createPublicKey(publicPem);
  return {
    verify: (payload, sig) => {
      try {
        return verify('sha256', payload, key, Buffer.from(sig, 'base64'));
      } catch {
        return false;
      }
    },
  };
}

/** Local demo keys (mock mode only). */
export function generateDemoKeys(): { privatePem: string; publicPem: string } {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  return {
    privatePem: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString(),
    publicPem: publicKey.export({ type: 'spki', format: 'pem' }).toString(),
  };
}
