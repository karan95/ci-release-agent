# ADR-0015: Merge trains
- **Status:** Accepted (2026-11-30). The settings below are the **balanced** profile. ADR-0025 (Proposed) adds a `strict`
  profile for security-critical products and automatic recovery when main goes red. **Without a train** (GitLab Free), the MR
  is the last gate and runs affected e2e (ADR-0023, built 1.4.0). **Proven on a real train** (GitLab trial, 2026-12-02,
  ADR-0025 decision 4): a semantic conflict between two green MRs was caught in a car; cars took 0.8–6.7 m. Automation must
  add MRs with the merge-train API: plain auto-merge skipped the train.

## Context
With hundreds of MRs per week, two MRs that are each green against main can break main together (semantic conflict).
A merge train tests each MR against **main + every MR queued ahead of it**, and merges in queue order.

How GitLab runs it:
- **Speculative, parallel cars:** car 1 = main+A, car 2 = main+A+B, car 3 = main+A+B+C, all running at once.
- **Failure:** the failing car is removed. Every car **behind** it is cancelled and rebuilt without it (main+A+C).
  Cars ahead are unaffected.
- **Burst:** 10 MRs queued in a minute = 10 pipelines at once. GitLab caps parallel pipelines per train at **20 by default**,
  **configurable since GitLab 19.0** (`max_pipelines_per_merge_train`, OQ-17). Extra MRs wait.
- Requires **merged results pipelines** and a paid GitLab tier (OQ-16). GitHub's equivalent is the merge queue,
  which also supports grouping/batching.

## Decision
1. **Enable merge trains on `main`** (and on `release/*` for hotfix MRs). "Pipelines must succeed" is required to join.
2. **MR pipelines are merged-results pipelines** (MR + current main). That catches most conflicts before the train.
3. **Affected base for a car:** default = target branch (the car tests its MR plus every car ahead: broader, always correct).
   Opt-in `baseMode: previous-car` = only this MR's delta (projects not affected by it have the same inputs as in the car ahead,
   which already tests them). Enable it only after the commit parentage is verified (OQ-18).
4. **Trains don't write the cache and don't publish.** A car can be removed after it runs, so its outputs may never
   reach main. Cache writes and artifact publishing happen only in the **post-merge main pipeline** (ADR-0003, ADR-0010).
5. **Fail fast inside a car:** cheap lanes (lint, boundaries, typecheck) first. A failing car fails in about 2 min rather
   than at the end of e2e, which limits how many restarts it triggers.
6. **Cap restart cost:** set the project's **max parallel pipelines per merge train** (GitLab 19.0+, default here 8) so one
   failure restarts at most 7 cars. Train pipelines also run on a **dedicated runner pool** (`train-runner-tags`) with a concurrency
   limit, which is the only cap on GitLab < 19.0 and keeps trains from starving MR pipelines.
7. **Renovate MRs join the train only when a developer merges them** (ADR-0014, amended 2026-12-01), one at a time, so
   dependency bursts can't restart engineers' cars.
8. **Measure the train:** merge latency (queued → merged), restarts per day, wasted runner-minutes (SPEC-009).

## Fallback when merge trains are unavailable
Merged-results pipelines are Premium too (corrected 2026-12-01), so there are two fallbacks:
- **Free: `mergeStrategy: up-to-date`.** Merge method fast-forward or semi-linear, plus "Pipelines must succeed". An MR can
  only merge if it contains the latest main, so its pipeline tested exactly what lands: a train with one car, run by hand.
- **Premium without trains: `mergeStrategy: merged-results`.** Each MR is tested merged with main, but not with MRs merging at the same time.

Both add **fast-revert**:
if the post-merge main pipeline fails, `cra` opens a revert MR for the offending merge, pings the author, and posts a
"main is red" notice on open MRs. Two MRs can still break main together, but main is red for minutes, not hours.

## Branch matrix
| Context | Base for affected | Scope | Cache | E2E | Scans | Publish / deploy |
|---|---|---|---|---|---|---|
| MR (merged results) | target-branch SHA (first parent) | affected | read | risk-based (ADR-0008) | advisory | preview |
| Merge train car | target SHA (default) / previous car (opt-in) | affected | **read** | affected-full | blocking | **car preview** (internal, ephemeral; removed when the car merges or is removed). Never JFrog |
| main (post-merge) | last green main | affected | **write** | — (the train tested this exact tree) | — | **publish to JFrog** → dev. Stops at dev (ADR-0027) |
| Release candidate (default branch, `CRA_CANDIDATE=1`) | — (builds nothing) | full | none (Nx cache off) | full, on staging | blocking | promote dev → staging, then **record signed evidence**; manual promote to prod needs it |
| Hotfix release branch (`release/*`, after the hotfix MR merges) | — | **full, uncached** | none | full | blocking | publish → staging → record evidence → promote to prod (manual, protected) |
| Hotfix MR → release train | previous car / release head | affected | read | affected-full | blocking | — (merge, then the release branch pipeline above) |
| Nightly | — | full, `--skip-nx-cache` | verify | full | full | — |
| Renovate MR | target SHA + lockfile diff | affected | read | smoke | Xray (deps) | — |

## Alternatives rejected
- **Merged-results pipelines only (no train):** each MR is tested against main but not against MRs merging at the same time,
  so semantic conflicts still land.
- **Serial queue (one pipeline at a time):** safe but throughput collapses at peak. Merge latency = queue length × pipeline time.
- **Train writes the cache:** removed cars would leave entries for code that never merged, and write tokens would sit in
  pipelines running unmerged code (ADR-0003, ADR-0017).

## Consequences
- Main pipelines redo the train's work for the affected projects (with cache hits for everything else). It adds runner minutes,
  but nobody waits on it: the MR has already merged.
- Merge latency becomes a metric we own (NFR-N08).

## What would change my mind
- Restarts > 20% of train pipelines → batch (GitHub merge queue groups; on GitLab, smaller trains per area or longer MR tier).
- Measured cache misses on main hurt staging deploy latency → let **train cars write to a separate namespace** that only
  main reads after merge, with the merged SHA checked.
