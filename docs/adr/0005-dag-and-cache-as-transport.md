# ADR-0005: DAG with `needs:`; outputs move between jobs via the remote cache
- **Status:** Accepted (2026-11-30) · amended 2026-12-02 (how shards are sized; why not one job per project)

## Context
Stage barriers make every job wait for the slowest job of the previous stage. GitLab job artifacts upload and
download slowly for large `dist/` and `node_modules`.

## Decision
- No stage barriers: every job declares `needs:`. Lint, format, typecheck, test, and build start in parallel.
- Build outputs needed downstream (preview, contract checks) are pulled from the **Nx remote cache** by re-running
  the cached task, not by passing GitLab artifacts. Only small files (plan JSON, reports) are GitLab artifacts.
- **Two levels of parallelism.** The planner splits each lane into a few shard jobs (GitLab spreads them across runners), and each
  job runs several Nx tasks at once (`parallelism.nxParallel`). Inside a job, Nx orders tasks by the graph, so a library builds
  before the app that needs it.
- **Shard size, not shard count, is the goal.** Shards are bin-packed by historical duration (SPEC-002 R-5) so each job has
  roughly the same work and none has less than about 60 s. Until timings exist, round-robin with a minimum number of projects
  per shard (built). `maxShards` per lane caps the width (built).
- App build jobs don't wait for a separate library job: they restore library outputs from the cache, or build them, through Nx.
  A cold cache can build a shared library in two jobs at once; that duplicate work is accepted to avoid a barrier.

## Alternatives rejected
- **Classic stages:** simple, slow.
- **One job per affected project and target** (the common "dynamic child pipeline" pattern): every job pays 20–40 s of start-up,
  checkout and install, and a hub change would ask for hundreds of runner slots at once. Queueing then makes p50 worse,
  and GitLab caps how many jobs a single job can list in `needs:`.
- **One big job with `nx affected --parallel=N`** on a large runner: no barrier, but one machine's CPU is the ceiling,
  one failure hides the rest, and nothing spreads across the pool.

## What would change my mind
Measured job start-up > 60 s on our runners → fewer, fatter jobs. Start-up < 10 s (pods with cached images) → smaller shards.
