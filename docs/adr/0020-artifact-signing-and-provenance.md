# ADR-0020: Artifact signing and provenance (required)
- **Status:** Accepted (2026-11-30)

## Context
"Build once, promote" (ADR-0010) only holds if nobody can swap the artifact between build and prod.
A security review will ask: *how do you know prod runs exactly what main built?*

## Decision
1. **Sign every published artifact** with cosign (`sign-blob`) using a **KMS-backed key** (`awskms://`, `gcpkms://`,
   `hashivault://`). The key never leaves KMS. Mock mode uses a local key pair.
2. **Provenance attestation** (SLSA provenance v1, in-toto) per artifact: source repo + commit, pipeline/job ID, runner, builder image
   digest, config digest, input lockfile hash, and output digests. Signed with the same key.
   GitLab's runner-generated provenance metadata can be used instead where available.
3. **Sign in a separate job:** build jobs don't hold signing rights. A dedicated `cra:sign` job on a protected runner
   (no repo code executed: it only downloads, digests, and signs) has KMS access via OIDC `id_tokens`. Build scripts
   and dependencies therefore cannot sign anything.
4. **Verify at every promotion:** `cra promote` / `cra rollback` refuse an artifact whose signature is invalid, or whose provenance
   was not built from a protected branch on a protected runner, or whose digests don't match (SPEC-005).
   *Amended 2026-12-04 (ADR-0027):* `cra promote --to prod` also checks the signed `e2e-full` evidence record (SPEC-004 R-5)
   for every pointer and refuses on `no-evidence`, `composition-mismatch` or `signature-invalid`. The evidence is signed by
   the same key in its own job that runs no repo code (item 3). Rollback is exempt.
5. Signatures and attestations stored next to the artifact in JFrog (SPEC-004).

## Level
Roughly **SLSA Build L2** out of the box (signed, platform-generated provenance). L3 needs the hardened, isolated
build runners of ADR-0021 and provenance the build cannot forge (item 3). We can claim progress toward L3 when we name both.

## Alternatives rejected
- **Checksums only:** detects corruption, not tampering by someone with registry write access.
- **Signing inside the build job:** any dependency's script in that job could sign a malicious artifact.

## What would change my mind
JFrog-native signing/evidence adopted organisation-wide → use it behind the same `Signer` interface.
