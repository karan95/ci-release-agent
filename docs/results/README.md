# Results: before vs after (acme-ui on GitLab, self-hosted runner)

All numbers come from the GitLab API (`node tools/report.ts`), so anyone can re-run them. Wall time = pipeline created → finished,
**queue time included** (CON-02). Project: `acme-ui`, a private project on gitlab.com (pipeline ids below are from it, so the links are not public; `tools/acme-ui-generator` recreates the repo). Runner: 1 machine, Docker executor, 12 job slots.

## How to reproduce "before" and "after"

| | Pipeline definition | How to run it |
|---|---|---|
| **Before** (baseline) | `acme-ui/.cra-baseline.gitlab-ci.yml`, tag **`baseline-v1`** (commit `ce466d7`) | Branch from `baseline-v1`, open an MR: it runs the 8 serial stages |
| **After** (optimised) | `acme-ui/.gitlab-ci.yml` = one `include:` of `ci-release-agent/fe-pipeline@<version>` | Any MR from `main` |
| Measure | `tools/report.ts` | `node tools/report.ts --ids <pipeline ids> --label <name>` |

Workload: tasks sleep for the time in `acme.workload.json` before running the real tool, so a small repo behaves like a
large one. Cached tasks skip it, like real work. **Read every number with that in mind.** The tools, the graph, the cache, the
runners, and GitLab itself are real.

## Headline (measured on GitLab, queue time included)

| | Before (baseline) | After (ci-release-agent 1.1.0) |
|---|---|---|
| **MR wall time p50** | **37.8 m** (3 runs) | **4.6 m** (20-MR typical mix, waves of 5) |
| MR wall time p90 | 38.6 m | 8.4 m |
| Worst MR | 38.6 m | 9.4 m (hub change, 18 jobs) |
| Time to first failure | 18.4 m | **0.9 m** (format error, fail-fast lint lane) |
| Leaf MR vs hub MR | 37.8 m vs 37.8 m (runs everything) | 3.7 m vs 8.5 m (runs what changed) |

| Change type | Share | MRs | p50 | max |
|---|---|---|---|---|
| leaf | 60% | 12 | **3.7 m** | 7.6 m |
| shared | 25% | 5 | **6.8 m** | 8.4 m |
| hub / global | 10% | 2 | **8.5 m** | 9.4 m |
| docs | 5% | 1 | **3.5 m** | 3.5 m |

Detail: [baseline.md](baseline.md) · [optimised.md](optimised.md) · [optimised-by-type.md](optimised-by-type.md) · pipeline ids in `optimised-ids.txt`.
Reproduce: `node tools/report.ts --ids $(cat docs/results/optimised-ids.txt) --label after`.

**Read the variance honestly:** leaf MRs !11–!13 (5.8–7.6 m vs ~3.5 m) shared a wave with the 19-job hub MR; queue p90 reached
~3 m on 12 slots. Queueing, not work, is now the main variable: runner capacity (ADR-0019) is the next lever.
**Fixed since:** MR !10 failed lint at 0.9 m but the pipeline ran 8.5 m because other lanes continued. Auto-cancel on the first
failure is now on: in the 1.4.0 replay, MR !34 failed lint and the whole pipeline stopped at 1.5 m.

## No merge train: MRs run affected e2e (cra 1.4.0, MRs !28–!47)

acme-ui is on gitlab.com Free, so there is no merge train. Up to 1.3.2 the planner assumed one: MRs ran smoke e2e and main
ran none, so an ordinary change reached dev without its full e2e suites. 1.4.0 makes the MR the last gate (ADR-0023,
SPEC-002 R-14). Same 20-MR mix, same waves of 5, same runner (12 slots).

| | 1.1.0 (smoke on MRs, train assumed) | **1.4.0 (no train: affected e2e on MRs)** |
|---|---|---|
| **MR wall time p50** | 4.6 m | **5.2 m** |
| MR wall time p90 | 8.4 m | **7.3 m** |
| Worst MR | 9.4 m (hub) | **10.2 m** (hub, design-tokens): 3.0–3.5 m of it queueing for slots; ≈ 6.7 m without the queue |
| Time to first failure | 0.9 m | 1.5 m (the same replay artefact, MR !34; the rest cancelled at once) |

| Change type | 1.1.0 p50 | **1.4.0 p50** | 1.4.0 max |
|---|---|---|---|
| leaf (12) | 3.7 m | **5.0 m** | 7.3 m |
| shared (5) | 6.8 m | **7.1 m** | 8.7 m |
| hub (2) | 8.5 m | **10.2 m** (1 success; MR !34 failed lint at 1.5 m) | 10.2 m |
| docs (1) | 3.5 m | **3.1 m** | 3.1 m |

**What it costs:** about **+1.3 min on a leaf MR**. The e2e job grows from ~0.2 m (smoke) to ~1.0 m (the app's full suite),
and those MRs hold runner slots longer, so their wave queues more. The p50 target still holds with room to spare.
**What it doesn't change:** queueing is still the main variable. The slowest MR (10.2 m) spent about a third of its time
waiting for a runner, which is the capacity lever (ADR-0019, ADR-0026), not more pipeline work.
**Read honestly:** 1.1.0 → 1.4.0 also includes other fixes (fail-open cache, auto-cancel), so only the leaf delta is a clean
measure of the e2e change. With a merge train (Premium), MRs go back to smoke and the train runs affected e2e.

Detail: [optimised-1.4.0.md](optimised-1.4.0.md) · [optimised-1.4.0-by-type.md](optimised-1.4.0-by-type.md) · ids in `optimised-1.4.0-ids.txt`.
Reproduce: `node tools/report.ts --ids $(paste -sd, docs/results/optimised-1.4.0-ids.txt) --label after-1.4.0`.

## Real merge train (GitLab Ultimate trial, cra 1.4.1, MRs !56–!63)

ADR-0025 decision 4. acme-ui on a GitLab trial: merged-results pipelines + merge trains on, "Pipelines must succeed", squash
required, skip-train off; `gitlab.tier: ultimate` while the trial lasts. 8 MRs added to the train through the merge-train API
(`tools/train-evidence.sh t2`). Two of them conflict only semantically: **A** (!57) renames the format function in
`libs/utils-format` and updates its callers; **B** (!58) adds a new caller of the old name. Each passes on its own.

| MR | What | Its own MR pipeline | Train car | Result |
|---|---|---|---|---|
| !62 | docs | ✅ | ✅ 0.8 m | merged |
| !57 | **A**: rename (affects its consumers) | ✅ | ✅ 6.7 m | merged |
| !58 | **B**: new caller of the old name | ✅ 3145546674 | ❌ 3145578884: typecheck, stopped at 3.3 m | **removed from the train, never reached main** |
| !56, !61, !59, !63 | leaf | ✅ | ✅ 3.8 · 5.1 · 5.2 · 5.5 m | merged |
| !60 | shared | ✅ | ✅ 6.0 m | merged |

- **The train caught what no single pipeline could:** B's own pipeline was green; its car (main + A + B) failed typecheck.
  Main never saw the broken combination.
- **Car time ≈ an MR pipeline with affected e2e:** leaf 3.8–5.5 m, shared 6.0 m, the rename 6.7 m, docs 0.8 m. Up to 5 cars ran at once.
- **Merge lead time (MR opened → merged):** A 13.9 m (MR pipeline + car), docs 4.3 m. The other five took 29–33 m because of a
  bug in the evidence script (a duplicate constant from run t1), fixed and re-pushed mid-run; those numbers say nothing about the train.
- **Not observed:** car restarts. When B's car failed, no car was queued behind it, so GitLab had nothing to restart.
- cra detected every car as `merge-train` (affected e2e, read-only cache) from GitLab's `merge_train` event.

**Run t1 (MRs !48–!55), what went wrong, and what it taught:**
1. **Auto-merge set by push option skipped the train.** `-o merge_request.merge_when_pipeline_succeeds` merged each MR straight
   to main when its own (stale) merged-results pipeline passed, with "allow skipping the train" off. No cars ran. A and B both
   landed and main broke (TS2305). Rule since: automation adds MRs with the merge-train API (ADR-0025).
2. **cra bug: a broken main went green and published to dev.** Newer main pipelines cancel older ones, and main compared with
   the previous push, so the commits that brought in A and B were never checked (pipeline 3145436679: 9 of 49 projects).
   Reverted by hand (rollback.md §3). **Fixed in 1.4.1:** main compares with the last green main commit (via `CI_JOB_TOKEN`;
   full plan if it can't be found). Verified on acme-ui after run t2: three main pipelines were cancelled by newer merges, and the last one
   (3145660413) used `base for main = 35d4940 (last green main: pipeline 3145650502 (CI_JOB_TOKEN))`, so it checked 12 of 49
   projects, every merge since the last green run. Green, and the code compiles.

Data: [merge-train-t2.json](merge-train-t2.json).

## Single release route (cra 1.5.0)

ADR-0027 (2026-12-04): **one route to prod**, gated by signed full-e2e evidence. Status, stated plainly:
**built in cra 1.5.0 and unit-tested; not yet run on a real GitLab pipeline.** acme-ui is still pinned to component 1.4.1.
No number in this README measures the new route.

**What is built**
- main: checks → publish → sign → verify → release dev, and stops. No promote jobs on main.
- Release candidate (RC): a pipeline on the default branch started with `CRA_CANDIDATE=1` (Run pipeline, a schedule, or the API).
  It builds nothing: promote staging → full e2e on staging (Nx cache off, shards) → `record evidence` (its own job, signing
  environment, no repo code, writes signed per-version records) → manual `promote prod` (protected environment, approver is not the author).
- `cra promote --to prod` refuses (`no-evidence`, `composition-mismatch`, `signature-invalid`) unless every pointer has signed,
  passing `e2e-full` evidence for exactly the full set being promoted. No `--components` for prod. Rollback is exempt
  (that version already ran in prod) but is still checked for signature and provenance.
- Hotfix: fix on main first, cherry-pick to `release/<x>` cut from the commit in prod, hotfix MR into it (affected checks, preview,
  affected e2e); after merge the `release/*` pipeline builds everything uncached → publish → sign → staging → full e2e → evidence →
  manual prod. Release branches are only for hotfixes.
- No e2e project, or e2e disabled: no evidence, so no `promote prod` job, and the plan says why.
- Nightly is unchanged: a full uncached rebuild and full e2e against dev, a cache-honesty check, not a path to prod. Comparing the
  nightly build's digests with the published artifact is designed, not built.

**Unit-tested (67 tests pass in 5 files; re-run 2026-12-04, typecheck clean)**
- planner: candidate plan and hotfix (`release/*`) plan, no promote on main, no promote prod without e2e
- evidence gate: prod refused with no evidence; recorded evidence names the composition and then the promote passes; evidence is immutable; rollback needs no evidence
- composition mismatch: staging changed after the test, so the evidence is refused; evidence is not written if staging moved since the tested promote
- tamper: a modified or wrongly signed evidence record is refused (`signature-invalid`)
- context: candidate detection (default branch plus `CRA_CANDIDATE=1`; ignored on a feature branch) and the last-green-main base
- emitter: the generated GitLab YAML for the RC and hotfix pipelines (job order, needs, environments, manual prod)

**Next step: run it on acme-ui.** Pin acme-ui to 1.5.0, then run and record:
1. An RC pipeline: promote staging, full e2e, record evidence. Wall time and queue time per job, as above.
2. A prod promote attempted without evidence: expected to be refused. Then the manual promote with evidence: expected to succeed.
3. A rollback of prod to the previous version.
4. A hotfix pipeline from a `release/<x>` branch, including the full uncached build.

Until those run, treat the single route as designed and unit-tested, not proven. Cost to expect: one full e2e per RC.

## Evidence runs (cra 1.3.2)
| Run | Result |
|---|---|
| Cache server down | MR !25 green in 3.2 m (local cache fallback) |
| First failure | MR !26: e2e shards cancelled, comment still posted, 2.8 m |
| Flaky e2e | MR !27: "✅ Passed, with flaky tests", flake named |
| Release branch (**superseded route**) | `release/1.1` 9.2 m full uncached → staging → e2e full → manual prod. Measured on the earlier two-route design (a release branch used for a normal release); not evidence for the single route below |
| Full plan, warm cache | main 1.8 m (49 projects) vs 8.8 m cold |
| Rollback | prod checkout v2 → v1 with one click, only checkout moved |

## Measured so far

| Run | Pipeline | What | Wall time | Notes |
|---|---|---|---|---|
| Baseline #1 | 3135227012 | 8 serial stages | **18.4 m to the first failure** | Failed at `test` (Vitest 5 s timeout, our bug). An engineer waited 18 min to learn a unit test failed |
| Baseline #2 | 3135334733 | 8 serial stages, everything | **38.6 m** | install 0.3 · lint 4.2 · typecheck 5.5 · **test 9.1** · **build 8.9** · contract 2.5 · deploy 0.1 · **e2e 7.5** (queue ≈ 0). Longest: test, build, e2e = 26 of 38 min, all serial |
| Baseline samples | MR !2 (leaf), MR !3 (hub) | 8 serial stages | **37.8 m each** | Leaf and hub identical: baseline runs everything, whatever changed |
| Optimised, worst case | 3135334852 | **Full plan, cold cache** (MR changed `.gitlab-ci.yml`), 19 jobs | **8.8 m** | Includes 2.2 m queueing for a slot (18 jobs on 12 slots) |
| Optimised main | 3135354924 | Full plan on `main`: builds, publishes `dev`, writes cache | **6.1 m** | No e2e on main (the train tested it, ADR-0015) |
| Typical-MR replay | MRs !4–!23 (60/25/10/5 mix) | Optimised 1.1.0 | **p50 4.6 m / p90 8.4 m** | 19 success, 1 real failure caught at 0.9 m (replay wrote unformatted JSON) |

## Proven behaviours (with evidence)

| Claim | Evidence |
|---|---|
| MR pipelines can't write the cache (ADR-0003, CVE-2025-36852) | mock-cacheiro stats after the trial: **129 write attempts rejected (403)**, 128 writes from protected `main` |
| Unchanged work comes from the cache | Real Nx 24 client, RO token: **16/16 remote hits**, outputs restored |
| Stale pipelines are cancelled | Trial pipeline 3135326413 auto-cancelled when a newer commit arrived (`interruptible`) |
| Build once, promote by pointer | Local: publish → sign → release → promote, rollback in < 1 s |
| Tampered / unsigned / MR-built / wrong-key artifacts never reach an environment | All four refused; no manifest written (all-or-nothing) |
| Signatures are standard | `cosign verify-blob` (v2.4.1) **Verified OK**; modified payload → invalid signature |
| Composed preview | MR rebuilt 1 app; 7 others reused from `dev`; Playwright passed in a real browser |
| Module boundaries enforced | Restricted-lib leak caught; the Nx rule silently skips without a project graph, so we build it first |

## Findings (things that went wrong, and what we changed)
1. **Vitest default 5 s timeout** failed the first baseline: local checks ran with the simulated workload off. Lesson: validate under real load.
2. **Child pipelines from MR pipelines were empty**: jobs without `rules:` get legacy `only: [branches, tags]`, and MR refs are neither.
3. **Component YAML**: `$[[ inputs.x ]]` inside a YAML flow list (`[...]`) breaks parsing.
4. **Runner memory**: about 1 GB per concurrent job. 8 jobs on an 8 GB VM → OOM (exit 137). Size runners by concurrency × memory.
5. **Runner `request_concurrency=1`** adds queue time with long polling. Set 2–4.
6. **Supply chain rules work**: same-day releases of Oxlint/Oxfmt were blocked by `minimumReleaseAge`.
7. **MinIO stopped publishing images**: swapped for RustFS with no code change (S3 interface).
8. **Trial = one project access token**: metrics and MR comments had to share one token; enterprise uses one service account per purpose (ADR-0023).
9. **Cold installs are the long tail**: a lockfile change made one shard spend about 7 min in `pnpm install` (empty store cache, cold proxy). Pre-baked store (ADR-0019 A) addresses it.
10. **A job that `needs` an unrun manual job is skipped**: promote prod is now chained from release dev, not from the manual promote staging.
11. **Nx does not fail open when the remote cache is down** (`Misconfigured remote cache endpoint: 503`). I had assumed it would. cra now probes the cache before each job and falls back to local caching (1.3.2).
12. **An MR that changes only an e2e suite ran no e2e**: no app changed, so no preview, so no target. Now the suite runs in full against dev (1.3.2).
13. **Required variables on a manual job are an incident trap**: GitLab only offers the variables form before the first run. Rollback is now one click (1.3.1).
14. **Publish waited only for the build on main**: a failing test could have reached dev. Now it waits for every check (1.3.0).

## Superseded: measured on the two-route design
The `release/1.0` and `release/1.1` runs in [evidence.txt](evidence.txt) (9.2 m full uncached → staging → full e2e → manual prod)
used a release branch for a normal release. That was the second route in the old design (ADR-0010 before 2026-12-04, OQ-27).
It stays as history: it shows what a full uncached build plus full e2e costs on this runner, not how the new route behaves.
