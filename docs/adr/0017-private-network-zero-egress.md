# ADR-0017: Private network, no outbound internet from CI and builds
- **Status:** Accepted (2026-11-30)

## Context
Security-sensitive companies keep code, build outputs, and **metadata about repo structure** inside the private network.
Tools like Nx and Turborepo are used for their local features (graph, hashing, orchestration); every SaaS-facing feature
is disabled or self-hosted.

## Decision
| Area | Rule |
|---|---|
| Remote cache | Cacheiro only (ADR-0003). Nx Cloud / Vercel Remote Cache never configured |
| Nx Cloud | `NX_NO_CLOUD=true` in CI and hooks; `neverConnectToCloud: true` in `nx.json`; no `nxCloudId` / access token |
| Telemetry | `DO_NOT_TRACK=1`, `TURBO_TELEMETRY_DISABLED=1` (Turborepo adapter); disable any telemetry in the Nx version in use (OQ-11); our `cra` CLI sends **no** telemetry |
| Packages | Installs only through the JFrog npm remote repo (ADR-0018). CI has no route to public registries |
| Images | Runner/base images from the internal registry only |
| Playwright | Browsers baked into the runner image (or `PLAYWRIGHT_DOWNLOAD_HOST` → internal mirror) |
| Scanning | Self-hosted only: SonarQube (not SonarCloud), JFrog Xray (ADR-0009) |
| Renovate | Self-hosted CLI on our runners, not the hosted app (ADR-0014) |
| Bots / comments | Posted by our own CI job through the internal GitLab API. No external GitLab/GitHub apps |
| Previews | Internal hostnames only, behind SSO/VPN. Never public URLs |
| AI | No AI in the pipeline. Any future failure explanation is advisory and uses an approved internal LLM endpoint only |
| Runners | **Protected runners** for main/release (only they hold write/publish tokens); MR and merge-train jobs run on separate, ephemeral, non-privileged runners (train cars run unmerged code). Isolation details: ADR-0021 |
| Enforcement | Network egress deny-by-default on runners (allow-list of internal hosts); `cra doctor` flags SaaS endpoints in config |

## Alternatives rejected
Nx Cloud SaaS / Vercel Remote Cache: fastest to set up, but data leaves the network.

## Consequences
We own the cache server, sharding, and scanner hosting. That is the cost of data residency, and we state it openly.

## What would change my mind
Nx Enterprise single-tenant / on-prem inside our network → re-evaluate Nx Cloud features. Nx Agents stays out unless security approves a third-party orchestrator (ADR-0002, ADR-0026).
