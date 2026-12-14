# ADR-0011: Mocks emulate real wire contracts
- **Status:** Accepted (2026-11-30)

## Decision
- Real where cheap: **GitLab** (gitlab.com + our own runner, OQ-05), **SonarQube Community**, **S3-compatible store (RustFS locally; MinIO stopped publishing images in 2025)**, **nginx**.
- Mocked: **Cacheiro** (Nx remote cache API), **JFrog** (REST subset we use), **Snyk** (canned results).
- Each adapter has one contract test suite that runs against the mock now and the real system later.
- Switching = env vars / config only (SPEC-001, SPEC-007).

## Alternatives rejected
Mock GitLab CI: loses the real pipeline graph, MR widget, and test reports, which is exactly what the pipeline owner is accountable for.

## What would change my mind
No access to any GitLab → GitLab CE in Docker (heavier, fully offline).
