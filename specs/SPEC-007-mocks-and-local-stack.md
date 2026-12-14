---
id: SPEC-007
title: Mocks and local stack
status: Approved
implements: [REQ-X06]
depends_on: [SPEC-003]
decisions: [ADR-0011]
---
# SPEC-007: Mocks and local stack

## 1. Purpose
`docker compose up` gives a full local environment. The GitLab runner joins the same network.

## 2. Contract
| Service | Real or mock | Wire contract |
|---|---|---|
| `gitlab-runner` | Real (Docker executor), registered to gitlab.com project (OQ-05) | — |
| `mock-cacheiro` | Mock | Nx self-hosted cache API: `GET /v1/cache/{hash}` (200 tar / 404), `PUT /v1/cache/{hash}` (200 / 403 read-only / 409 exists), bearer token. Backed by a file volume in the POC |
| `mock-jfrog` | Mock | `PUT/GET/HEAD /artifactory/{repo}/{path}`, `GET /artifactory/api/storage/{repo}/{path}`, `PUT ...;prop=v` properties, `POST /artifactory/api/search/aql` (subset). Bearer token |
| `mock-xray` | Mock | Subset of the Xray REST API: scan build/artifact, get violations (canned by package/version, incl. licence) |
| `mock-snyk` | Mock (optional adapter) | `POST /test` with lockfile → canned findings by package name |
| `npm-proxy` | Real (Verdaccio) as stand-in for the JFrog npm remote repo | npm registry API; uplink to npmjs **only in mock mode**; `@acme/*` served locally only |
| `sonarqube` | Real (Community) | — |
| `s3` | Real (RustFS 1.0.7; MinIO no longer publishes images) | S3 API: `previews`, `envs` buckets (anonymous read via edge only) |
| `edge` | Real (nginx) | Serves `/{env}/manifest.json` and assets; `/preview/{mr}/...` |
| `mock-siem` | Mock | HTTP collector for CloudEvents; `GET /events` for the demo |
| signing | Real cosign with a local key pair (`file://`) as stand-in for KMS | `CRA_SIGNING_KEY_REF` switches to `kms://` |
| `metrics` | Real (Prometheus + Grafana) **stretch**; else JSON + static chart | — |

- **R-1** Tokens: `ro-*` read-only, `rw-*` read-write (to demo ADR-0003). mock-cacheiro **never overwrites**: `PUT` on an existing hash → `409`, even with `rw-` (required by the Nx spec).
- **R-2** Demo controls (HTTP `POST /__control/*`, mock only): `cache/down`, `cache/poison <hash>`, `jfrog/down`, `xray/add-vuln <pkg@ver>`, `snyk/add-vuln <pkg>`, `jfrog/tamper <component@version>` (to demo a refused promotion).
- **R-3** All hostnames are `*.example.internal` aliases. `.env.example` lists every variable.
- **R-4** Mock-only endpoints are absent when `CRA_MODE != mock`.
- **R-5** Runner containers sit on an internal Docker network; an egress check logs any connection outside the stack (ADR-0017).

## 3. Acceptance criteria
- **AC-1** Given `docker compose up`, then all health checks pass within 2 min.
- **AC-2** Given an `ro-` token, when an Nx task writes to the cache, then 403 and the task still succeeds.
- **AC-3** Given `cache/down`, then the pipeline runs uncached and stays green (ADR-0003 §5).
- **AC-4** Given `cache/poison`, then the nightly parity run detects and evicts the entry.

## Change log
| Date | Change |
|---|---|
| 2026-11-30 | Draft |
| 2026-11-30 | Approved (owner) |
| 2026-11-30 | Build: RustFS replaces MinIO (images discontinued); mock-cacheiro stores on a file volume; npm-proxy = Verdaccio 6.11.3. Real Nx 24 client verified against mock-cacheiro (ro token: 16/16 remote hits, writes rejected 403) |
