---
id: SPEC-005
title: Environment and preview manifest; promote and rollback
status: Approved
implements: [REQ-X02, REQ-X09]
depends_on: [SPEC-004]
decisions: [ADR-0007, ADR-0010, ADR-0016]
---
# SPEC-005: Environment manifest, promote, rollback

## 1. Contract
```jsonc
{
  "schemaVersion": 1,
  "environment": "staging",               // dev | staging | prod | preview-<mr>
  "revision": 42,
  "updatedAt": "...", "updatedBy": "pipeline:123",
  "components": {
    "checkout": { "version": "1.4.0+a1b2c3d", "entryUrl": "...", "integrity": "sha384-..." }
  },
  "previous": { "checkout": "1.3.9+9f8e7d6" }
}
```
- **R-1 Preview** = latest green `main`-derived manifest (dev), overlaid with this MR's affected builds.
- **R-2 `cra promote --from staging --to prod`** copies pointers. It never rebuilds, and verifies every
  artifact exists and `integrity` matches before writing. `--components` is refused for prod (R-10).
- **R-3 `cra rollback --env prod --component checkout [--to <version>]`** defaults to `previous`. Target in < 30 s.
- **R-4 Writes** use optimistic concurrency (`revision`); a conflict → re-read and retry, never overwrite.
- **R-5** Every promote/rollback emits a CloudEvent (ADR-0016) and keeps manifest history (object versioning or Git).
- **R-6** prod writes only from a protected environment job (manual), and only through the release candidate or hotfix pipeline (ADR-0027).
- **R-7** After every promote or rollback, an `@smoke` Playwright run hits the target env. A failure marks the deployment failed
  and offers a one-click `cra rollback` job. Automatic rollback on health signals is IDP scope (ADR-0016).
- **R-8 Verify before write:** promote/rollback MUST verify signature, provenance (protected branch + protected runner), and digests.
  Failure → refuse, emit `promotion.refused` (ADR-0022).
- **R-9 Approvals:** prod requires `promotion.approvals.prod` approvals from `approverGroups`. Approver ≠ MR author ≠ deployer.
  Premium+: GitLab deployment approvals. Lower tier: approver-group job + `cra` identity check (ADR-0023).
- **R-10 Evidence gate (ADR-0027, built 1.5.0):** promoting **into prod** MUST find, for every pointer, a signed `e2e-full` evidence
  record (SPEC-004 R-5) that passes, whose version matches, and whose `composition` equals the full set being promoted. Otherwise
  refuse with `no-evidence` or `composition-mismatch` and emit `promotion.refused`. Prod receives the whole tested set, never a
  subset. Rollback is exempt: it moves to a version that already ran in prod.
- **R-11 Record revision:** `cra promote` and `cra release` MAY write `{ env, revision }` to a file (`--record`). `cra evidence --from`
  refuses when that environment moved since, so evidence is never written for a composition that was not the one tested.

## 2. Acceptance criteria
- **AC-1** Given an MR changing `checkout`, then the preview manifest has the MR build for `checkout` and dev versions for all others.
- **AC-2** Given promote staging → prod, then prod pointers equal staging's and no build job ran.
- **AC-3** Given rollback of `checkout` in prod, then only `checkout` changes and the edge serves the previous version.
- **AC-4** Given two concurrent promotes, then both land in sequence and neither overwrites the other.
- **AC-5** Given an artifact with a tampered bundle, then promote is refused with `signature-invalid` and no manifest changes.
- **AC-6** Given the MR author approves their own prod deploy, then promote is refused with `separation-of-duties`.
- **AC-7** Given a prod promote and no evidence for one component, then it is refused with `no-evidence` and prod's manifest is unchanged.
- **AC-8** Given evidence whose `composition` differs from staging's pointers (staging moved after the test), then it is refused with `composition-mismatch`.
- **AC-9** Given evidence with an invalid signature, then it is refused as `signature-invalid`.
- **AC-10** Given a rollback in prod, then no evidence is required.

## Change log
| Date | Change |
|---|---|
| 2026-11-30 | Draft |
| 2026-11-30 | Approved (owner) |
| 2026-12-04 | R-10 evidence gate for prod, R-11 record revision, AC-7–10, R-2 and R-6 reworded (ADR-0027). Built in 1.5.0 |
