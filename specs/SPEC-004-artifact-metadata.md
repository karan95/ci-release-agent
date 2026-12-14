---
id: SPEC-004
title: Artifact layout and metadata
status: Approved
implements: [REQ-X02, REQ-X09]
depends_on: [SPEC-003]
decisions: [ADR-0010, ADR-0016]
---
# SPEC-004: Artifact layout and metadata

## 1. Contract
Layout in JFrog (generic repo, OQ-06): `{repo}/{component}/{version}/`
`bundle.tgz` · `meta.json` · `sbom.cdx.json` · `bundle.tgz.sig` · `provenance.intoto.jsonl` (signed, ADR-0020)

```jsonc
{
  "schemaVersion": 1,
  "component": "checkout",
  "kind": "mfe",                         // mfe | host-shell | lib (generic; ADR-0016)
  "version": "20261130.4521.0+a1b2c3d",   // YYYYMMDD.<pipelineIid>.0+<shortSha> (OQ-13)
  "gitSha": "a1b2c3d...", "branch": "main",
  "builtAt": "2026-11-30T10:00:00Z",
  "pipelineUrl": "https://gitlab.example.internal/...",
  "entry": "assets/index-abc.js",
  "integrity": "sha384-...",             // SRI of entry
  "files": [{ "path": "...", "sha256": "..." }],
  "shared": { "react": "18.3.1" },       // singleton deps for contract checks
  "dependsOn": ["design-tokens@3.2.0"],
  "nxHash": "...",
  "sbom": "sbom.cdx.json", "signature": "bundle.tgz.sig", "provenance": "provenance.intoto.jsonl", "builder": { "runner": "protected-01", "imageDigest": "sha256:..." },
  "scans": { "sonar": "passed", "deps": { "tool": "xray", "high": 0, "critical": 0, "licenceViolations": 0 }, "artifact": { "tool": "xray", "status": "passed" } }
}
```
- **R-1** Versions are immutable. Republishing an existing version fails (SPEC-003 AC-2).
- **R-2** Publish only from post-merge main and release contexts. Never from an MR or a merge-train car (ADR-0015).
- **R-3** Field names are compatible with the IDP's artifact metadata schema; new fields are additive only.
- **R-5 Evidence (ADR-0027, built 1.5.0):** a signed record that a gate passed for this exact version, stored next to the artifact:
  `{component}/{version}/evidence/e2e-full.json` + `.sig`. Fields: `schemaVersion`, `gate`, `result` (`pass`), `component`, `version`,
  `env`, `envRevision`, `composition` (every component → version in that environment when the gate ran), `gitSha`, `pipelineUrl`, `recordedAt`.
  Only the `record evidence` job writes it (same environment and key as `cra:sign`, no repo code). It never replaces an existing record.
- **R-4** Signing and provenance are produced by the separate `cra:sign` job on a protected runner (ADR-0020). Build jobs have no signing rights.

## 2. Acceptance criteria
- **AC-1** Given a main pipeline with 2 affected apps, then 2 artifacts are published with valid `meta.json` (schema-validated).
- **AC-2** Given an MR pipeline or a merge-train car, then nothing is published.
- **AC-3** Given `meta.integrity`, then it matches the SRI of the published entry file.
- **AC-4** Given a published artifact, then `cosign verify-blob` succeeds with the configured key and the provenance names the source commit and protected runner.
- **AC-5** Given a build job, then it has no access to the signing key (KMS call denied).
- **AC-6** Given a passed full e2e on staging, then every pointer in staging has a signed `e2e-full` evidence record whose `composition` equals staging's pointers.

## Change log
| Date | Change |
|---|---|
| 2026-11-30 | Draft |
| 2026-11-30 | Approved (owner) |
| 2026-12-04 | R-5 evidence records, AC-6 (ADR-0027). Built in 1.5.0 |
