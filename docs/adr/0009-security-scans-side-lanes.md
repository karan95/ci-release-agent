# ADR-0009: Security scans as side lanes (SonarQube, JFrog Xray; Snyk optional)
- **Status:** Accepted (2026-11-30)

## Decision
| Lane | Tool (default) | When | Gate |
|---|---|---|---|
| Code quality / SAST | **SonarQube** (self-hosted) | Every MR, MR analysis | Advisory on MR; quality gate blocks at merge |
| Dependencies, licences | **JFrog Xray** (self-hosted) | Lockfile/manifest changed; nightly full | High/critical or licence violation blocks at merge |
| Built artifact | **Xray** scan of published artifact | main / release publish | Blocks promotion to prod |
| Secrets | **gitleaks** | Every MR (fast) | Blocking (cheap, so it can be) |

- Lanes start right after setup, in parallel. **No other job `needs:` them**, so they never lengthen the critical path.
- `Scanner` adapter (SPEC-003): `xray` (default) · `snyk` (optional, for teams that use it; note it is SaaS unless
  your Snyk setup is approved) · `osv` (offline) · `none`.
- Results uploaded as GitLab security / code-quality reports where possible.

## Alternatives rejected
- **Snyk as default:** sends dependency metadata to SaaS (ADR-0017); duplicates Xray we already have with JFrog.
- **Blocking scans on every push:** adds minutes; duplicate results on every re-push.

## What would change my mind
A compliance rule that requires blocking on every MR → keep it, but scope it to the diff.
