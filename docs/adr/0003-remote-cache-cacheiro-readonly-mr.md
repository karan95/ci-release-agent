# ADR-0003: Cacheiro remote cache; MRs read-only, protected main writes
- **Status:** Accepted (2026-11-30)

## Context
Most of a typical MR's tasks are unchanged since main. A shared remote task cache turns those into seconds.
Assets must stay inside your own cloud, so Nx Cloud is out. [Cacheiro](https://github.com/rerodrigues/nx-remote-cache-server) is an open-source (MIT) self-hosted Nx remote cache server.

## Decision
**What is cached, and where:**

| Layer | Where | Key |
|---|---|---|
| pnpm store | Runner-local volume + GitLab cache | `pnpm-lock.yaml` hash + pnpm version |
| Runner image (Node, pnpm, Playwright browsers) | Registry, pre-baked | Image tag pinned in config |
| Nx task outputs (lint, typecheck, test, build) | **Cacheiro** (remote) + `.nx/cache` (local) | Nx hash: sources + deps + `namedInputs` + runtime inputs (Node, pnpm, OS) + env vars |

**How it stays honest:**
1. **Write access only from the post-merge `main` pipeline** (protected runner). MR **and merge-train** pipelines get a read-only token (ADR-0015).
   This blocks cache poisoning by MR code.
   Nx published a 2025 security advisory about bucket-based remote caches (anyone with bucket write access can
   poison builds: **CVE-2025-36852 "CREEP"**, CVSS 9.4). Nx deprecated its bucket cache packages on 2026-05-21 for this reason.
   A cache **server** with per-token read/write rights that **never overwrites an existing key (409)** is the fix (Cacheiro).
   Write tokens exist only on protected runners (ADR-0017).
2. Runtime inputs (Node, pnpm versions) and relevant env vars are part of every hash.
3. **Nightly parity run** on main with `--skip-nx-cache`. Output hashes are compared with the cache entries,
   and any mismatch raises an alert and evicts the entry.
4. No caching of tasks with non-deterministic inputs (e2e, network-dependent tests).
5. Cache outage → run without cache (slower, still correct). **Nx does not do this itself**: it fails with "Misconfigured remote cache endpoint" on a 503 (found in CI). `cra cache-check` probes the server before each job and unsets it when unhealthy (1.3.2).

6. **The same attack applies to the CI dependency cache:** the pnpm store in GitLab `cache:` uses `policy: pull` in MR and
   train jobs (they never upload it); only main uploads. "Use separate caches for protected branches" stays enabled.
7. Eviction: size cap + LRU and a TTL (e.g. 14 days) so the cache cannot grow without bound.

## Alternatives rejected
- **GitLab `cache:` only:** per-runner, per-key blobs, no task granularity, slow upload/download.
- **Nx Cloud SaaS:** data leaves your own cloud.
- **MRs write to the cache:** fastest for repeated pushes, but a poisoning risk. MRs still use `.nx/cache`
  on the runner for re-pushes.

## What would change my mind
Hit ratio on MR re-pushes far below target → allow MR writes to a separate, branch-scoped namespace that main never reads.
