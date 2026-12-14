# ADR-0026: Execution and runner capacity without a vendor orchestrator
- **Status:** Proposed (2026-12-02), §3b added 2026-12-03. Partly built: shard caps, Nx parallelism, one runner tag per repo, interruptible MR jobs.
  Pools per lane, duration balancing and the capacity report are designed only.

## Context
- No Nx Agents or other third-party orchestrator (ADR-0002, ADR-0017). GitLab and our own runners do all the work.
- 12 teams, hundreds of MRs a week (CON-04). p50 includes queue time (CON-02).
- Measured on the POC runner (1 machine, Docker executor, 12 slots):
  - queueing became the main variable once the work was small (hub MR: 1.2 min waiting; leaf MRs next to it: 6–7.6 min instead of 3.5);
  - about 1 GB per concurrent job, and 8 jobs on 8 GB were OOM-killed (exit 137);
  - `request_concurrency=1` added queue time.
- POC task durations are modelled (sleep), so CPU sizing below is a starting point, to be measured on a real repo.

## Decision

### 1. Who decides what
| Question | Decided by | How |
|---|---|---|
| Which jobs exist, how wide each lane is | **cra** (`cra:plan`) | Affected set → lanes → shards (`maxShards`, bin-packing) |
| What can run at the same time | **cra**, through `needs:` | No stages; a job starts when its `needs` are done (ADR-0005) |
| How many tasks run inside one job | **cra** config | `parallelism.nxParallel` → `nx run-many --parallel` |
| Which machines a job may run on | **cra** sets tags, **GitLab** matches | Runner tag per lane (designed) or per repo (built) |
| When a job actually starts | **GitLab + runner manager** | Job queue, runner `concurrent` / `limit`, free slots |
| How many machines exist | **Autoscaler** | Kubernetes cluster autoscaler, or GitLab docker-autoscaler (fleeting) |

So cra decides how much parallel work a pipeline asks for. The runner fleet decides how much it gets. Anything asked for
beyond free slots waits in the queue, and the wait counts toward p50.

### 2. Runner pools by workload
| Pool (tag) | Lanes | Start size per job | Notes |
|---|---|---|---|
| `fe-light` | plan, lint, format, typecheck, test, secrets, report | 2 vCPU · 4 GB | Most jobs; slim Node image |
| `fe-heavy` | build (+ preview upload) | 4 vCPU · 8 GB | Bundling and type-heavy builds |
| `fe-e2e` | e2e shards | 4 vCPU · 8 GB, larger `/dev/shm` | Playwright image (ADR-0024 B) |
| `renovate` | Renovate MR pipelines | as light/heavy, no warm buffer | Can't starve team MRs (ADR-0014) |
| `train` | merge-train cars | as light/heavy/e2e | Capped (`mergeTrain.maxConcurrentJobs`, ADR-0015) |
| `protected` | main, release, sign, publish, record evidence, promote | as heavy | Separate machines, write/sign rights (ADR-0021) |

- MR, train and Renovate pools: **one ephemeral Kubernetes pod per job** with images cached on nodes, so start-up stays under 15 s (ADR-0021).
  GitLab docker-autoscaler with a warm pool of single-use VMs is the fallback where there is no Kubernetes.
- Memory: request = limit. `NODE_OPTIONS=--max-old-space-size` at about 75% of the pod's memory (3 GB on light, 6 GB on heavy),
  so V8 collects garbage before the container is killed. `nxParallel` is chosen so tasks × memory per task fits the pod.
- Runner manager `request_concurrency` 2–4 (measured).

### 3. Autoscaling
- Scale on **pending jobs / pending pods**, per pool, with a max per pool so one repo can't take the whole cluster.
- Warm buffer in working hours: low-priority placeholder pods keep spare nodes up, and real jobs evict them (ADR-0019 level B).
  Scale towards zero at night, except the pools the nightly and Renovate runs use.
- Spot or preemptible nodes only for MR/train/Renovate pools. MR jobs are `interruptible` (built) and retried once on
  runner system failure (ADR-0025).

### 3b. Warm dependency store on reused VMs (docker-autoscaler)
Applies where the executor is GitLab's docker-autoscaler. Level A of ADR-0019 (a persistent pnpm store on the runner host)
becomes: a folder on the VM's local SSD, mounted into every job container (`volumes = ["/cache:/cache"]`), on a VM that serves
several jobs in a row (`max_use_count`, `capacity_per_instance = 1`). The first job on a VM fills the store and the Docker
image cache; later jobs get a fresh container and run `pnpm install --offline --frozen-lockfile` with `store-dir=/cache/pnpm-store`.
At `max_use_count` or after `idle_time` the autoscaler replaces the VM, which bounds disk growth and drift.

Trust split, because reuse carries disk state between jobs and `node_modules` files are hard links into the store:
- **protected pool:** allowed, read-write, `max_use_count` 20–50. Only merged code runs there.
- **untrusted pools (MR, train, Renovate):** ADR-0021 stands: isolated, single-use VMs. The warm store comes from the VM image
  (baked, refreshed on a schedule like the runner image), with copy or clone import instead of hard links;
  misses go to the internal registry. This keeps every job's writes from surviving it.
  "Read-only" means **read-only in effect**: pnpm needs to write to its store when a package is missing, so the baked store sits in
  the image or pod's writable layer (not a read-only mount) and whatever a job writes is discarded with the single-use VM or pod.
  Design reasoning only, not tested on a runner pool. Two things to know when it is built: hard links only work when the store and the
  workspace are on the same filesystem (otherwise pnpm copies), and a lockfile change since the last bake makes only the changed packages cold.
- **full reuse of untrusted VMs with a read-write store:** needs a security decision (OQ-26), as an exception to ADR-0021.

Config (designed, SPEC-001): `runners.pools.<name>.warmStore: { dir, mode: rw | ro, import: hardlink | copy }`. Built today:
`store-dir .pnpm-store` in the job workspace, filled from GitLab's `cache:` (pull-only on MRs). Measure cold against warm install
per pool before choosing `max_use_count`, and check `verify-store-integrity` on our pnpm version.

### 4. Capacity model
```
busy slots at peak  = peak pipelines per hour × runner-minutes per pipeline ÷ 60
slots needed        = max( busy slots ÷ target utilisation (0.6–0.7),  widest single plan )
```
- Runner-minutes per pipeline come from measured jobs. POC estimate: leaf ≈ 5.5, hub ≈ 33, typical mix ≈ 10 (baseline: 38).
- Above about 70% utilisation, queue time grows fast. The widest plan sets the floor: a hub MR with 18 jobs on 12 slots queued 1.2 min.
- `cra report --capacity` (designed, ADR-0019) prints p50 queue time, slot utilisation and runner-minutes per pool per day.

### 5. Very large repos (hundreds of projects)
In this order, cheapest first:
1. **Keep the affected set small**: boundaries, few hubs, small `globalInputs`, lockfile-aware planning (SPEC-002 R-4).
2. **Balance shards by duration**, with a target shard length (`parallelism.targetShardMinutes`) instead of a fixed count (SPEC-002 R-5).
3. **Split long e2e suites by test file** with Playwright `--shard`, sized from past timings (architecture §07, idea).
4. **More pools and higher per-pool caps**, guided by the capacity report.
5. **Check GitLab instance limits** before a lane gets wide: how many jobs one job can list in `needs:`, and pipeline size.
   Keep fan-in (report, deploy) in the parent pipeline or behind a single job.
6. Only if 1–5 aren't enough: a **self-hosted pull-based worker queue** (N identical jobs pull ready tasks from a queue that
   respects the graph). Idea only; it is a distributor we would own and secure.

## Alternatives rejected
- **One pool, one machine size:** too small for e2e (OOM) or too expensive for lint.
- **One job per project and target:** start-up overhead and queueing (ADR-0005).
- **Nx Agents:** ADR-0002.
- **Bazel-style remote execution** (self-hosted Buildbarn / BuildBuddy): strong at scale, but it means rewriting every
  frontend build into Bazel rules. Far too invasive for 12 teams on Nx and Vite.

## Consequences
- Platform owns a capacity dashboard and per-pool budgets. Teams don't size runners; they get pools.
- Static assignment means one slow job can still set the pipeline's length. Duration balancing and the shard minimum keep that small.

## What would change my mind
- p50 queue time < 10% of p50 with one pool → per-lane pools aren't worth the extra moving parts yet.
- Duration-balanced shards still leave a straggler > 2× the median job on typical MRs → revisit the worker-queue idea (§5.6).
