# ADR-0019: Runner warmth levels (options)
- **Status:** Accepted (2026-11-30)

## Context
On self-hosted runners, queue wait and job start-up count toward p50 (CON-02). Warmer runners cost idle capacity.

## Decision
| Level | What | Cost | Gain | Default |
|---|---|---|---|---|
| **A** | Pre-baked image (Node, pnpm, Playwright browsers) from the internal registry; `pull_policy: if-not-present`; persistent pnpm store volume on the runner host; `pnpm install --offline --frozen-lockfile` | ≈ 0 (disk) | Install minutes → ~20–40 s | **Yes** |
| **B** | Warm pool: GitLab Runner autoscaler keeps `idle_count` machines up in working-hours `periods`, scales to zero off-hours | ≈ N × hourly rate × working hours | Removes 1–3 min of queue + boot at peak | Option |
| **C** | Reuse pre-installed `node_modules` between jobs | Low cost, **isolation risk** | Install ≈ 0 | Protected runners only, never MR (ADR-0017) |

- Decide B with data: `cra report --capacity` uses measured queue time and your instance price
  (example: 300 MRs/week × 3 pipelines × 1.5 min saved ≈ 22 engineer-hours/week, compared with the pool cost).
- Renovate runs on its own pool with no warm capacity (ADR-0014).
- If isolation uses one VM per job (ADR-0021), level B is **required** for the MR pool: pre-booted VMs, each used once, keep the
  < 15 s start-up budget.

- Pools per workload, autoscaling signals and the capacity model: ADR-0026. Kubernetes equivalent of level B: low-priority
  placeholder pods that real jobs evict.
- On a Docker-autoscaler pool, level A's persistent store is a folder on the VM reused for `max_use_count` jobs. Protected pool only until
  OQ-26 is decided; untrusted pools bake the store into the single-use VM image or pod image (read-only in effect: writes land in a
  layer discarded with the VM or pod; copy or clone import, ADR-0026 §3b). Reasoned from how pnpm works, not yet tested.

## What would change my mind
Queue time < 10% of p50 → level B does not pay off.
