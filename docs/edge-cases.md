# Requirements coverage and edge cases

**Evidence key:** **CI** = seen in a real GitLab pipeline (link or MR) · **Test** = automated test in `packages/cra/test` ·
**Local** = run against the local stack · **Designed** = in an ADR/spec, not built. Last review: 2026-12-04 (cra 1.5.0; evidence runs are from 1.3.x and 1.4.x unless marked).

## 1. Core requirements, one by one

| ID | Requirement | Answer | Evidence |
|---|---|---|---|
| REQ-B01 | Which stages run, order, what's parallel | Planner → DAG child pipeline, no stage barriers (ADR-0004/0005) | **CI**: MR !4, 3.0 m, all lanes start together |
| REQ-B02 | What's cached, where, how it stays honest | pnpm store, image, Nx task cache (Cacheiro); MR read-only, main writes, 409, nightly parity (ADR-0003) | **CI**: 590 MR writes refused, 256 main writes · nightly parity **Designed** |
| REQ-B03 | What runs vs what's skipped | Affected / minimal / full with fail-safe rules (ADR-0012) | **Test** SPEC-002 AC-1–10 · **CI** 20-MR replay |
| REQ-B04 | Longest stage now and in the 10-min version | Now: test 9.1, build 8.9, e2e 7.5 (serial). After: build apps ~2.3 m; e2e 7.5 m → 13 s smoke | **CI** baseline 3135334733, MR !4 |
| REQ-B05 | How engineers see what broke, how fast | One MR comment with first failure + JUnit; fail-fast lanes; stop on first failure | **CI** MR !24: comment after 1.1 m · first failure 18.4 → 0.9 m (!10) |
| REQ-B06 | What moves to the engineer's machine | lefthook pre-commit (1.1 s) and pre-push affected; CI stays the gate (ADR-0013) | **Local** timing |
| REQ-B07 | main vs MR vs release branch | Branch matrix (ADR-0015). One route to prod (ADR-0027, 1.5.0): main stops at dev; a release candidate (`CRA_CANDIDATE=1`) promotes to staging, runs the full e2e, records signed evidence, then a manual prod promote. Release branches are only for hotfixes | **CI** MR + main. **Test** (SPEC-002 AC-16…19) for the new route, not yet run on a real pipeline. History from the superseded second route (1.4.x): `release/1.1` 9.2 m, staging + e2e green, prod manual |
| REQ-B08 | Renovate flood | Group, schedule, caps, release age, nightly rebase, developer review + merge, own pool, lockfile-aware planning (ADR-0014) | Config + **Test** (renovate lockfile plan) · flood run **Designed** |
| REQ-B09 | Flaky pipeline | Retries count as flakes and are listed in the MR comment, never as plain passes | **CI** MR !27 · quarantine file **Designed** |
| REQ-B10 | Trade-offs, defending decisions, wrong calls | Every ADR ends with "what would change my mind" | Docs |
| CON-02 | p50 of a typical MR, queue included | **4.6 m p50 / 8.4 m p90** over the 60/25/10/5 mix | **CI** MRs !4–!23 |
| CON-03 | GitLab CI, self-hosted runners | Docker executor on our machine, 12 slots | **CI** |
| CON-04 | 12 teams, hundreds of MRs | Interruptible jobs, merge trains, capacity model | **CI** auto-cancel · **CI** real merge train (trial, MRs !56–!63) |

## 2. Planning: what runs

| Edge case | Behaviour | Evidence |
|---|---|---|
| First push of a branch (no previous SHA) | Full plan, reason "base unresolved" | **Test** |
| Shallow clone without the base commit | Planner fetches it (`--depth=200`, then `--deepen`); if still missing → full | Code (context.ts) |
| Graph provider fails | Full plan, reason `graph-error` | **Test** AC-6 |
| Lockfile / CI files / root config changed | Full plan, reason `global-input: …` | **Test** AC-3 · **CI** trial MR !1 |
| Renovate lockfile bump | Affected from the graph, not full | **Test** AC-4 |
| Docs-only change | Lint + secrets only | **Test** AC-5 · **CI** MR !17 |
| `ci::full` label or `CRA_FORCE_FULL=1` | Full plan, reason recorded | Code |
| Stage disabled in config | Removed and listed under `disabled` | **Test** SPEC-001 AC-4 |
| Hub change (31 of 49 projects) | Sharded tests/typecheck/builds; e2e escalates to affected | **Test** AC-2/9 · **CI** MR !23, 9.4 m |
| Only an e2e suite changed (no app) | 1.3.1 ran **no e2e at all** (no preview to test, found in E3). Since 1.3.2 the changed suite runs in full against dev | **Test** · **CI** E3 MR !27: suite ran in full against dev |
| Link the graph can't see (e2e → app) | `implicitDependencies` on e2e projects; nightly full run as safety net | acme-ui config · nightly **Designed** |
| Merged-results / merge-train ref | Base = target branch SHA (always correct) | Code · previous-car mode **Designed** |
| Same inputs twice | Byte-identical plan | **Test** AC-8 |
| Libs that export `dist/`, not source | **Not handled.** App builds skip dependency builds, so they would miss the lib build. acme-ui's libs export source, so it works there (OQ-29, SPEC-002 R-16) | Fix **Designed** |

## 3. Cache

| Edge case | Behaviour | Evidence |
|---|---|---|
| MR job tries to write the cache | 403, task still succeeds | **CI** (590 refused) |
| Write to an existing key | 409, never overwritten (Nx spec; CREEP) | **Local** mock test |
| Cache server down | **Nx fails hard** ("Misconfigured remote cache endpoint: 503", found in CI run E1). Since 1.3.2 every job probes the cache (`cra cache-check`) and falls back to local caching | **CI** E1 failed on 1.3.1 → **green on 1.3.2**: MR !25, 3.2 m with the cache off (build 2.3 m instead of 0.3) |
| Poisoned entry | Nightly `--skip-nx-cache` run compares outputs, evicts | **Designed** |
| CI dependency cache poisoning | MR/train jobs only download the pnpm store | **Test** (emitter) |
| Lockfile change → empty store cache | Cold install, one shard took ~7 min | **CI** finding · pre-baked store **Designed** |

## 4. Failures and visibility

| Edge case | Behaviour | Evidence |
|---|---|---|
| Unit test fails | MR comment names job, assertion, file:line | **CI** MR !24 (1.1 m) |
| Format/lint fails | Caught by the first lane | **CI** MR !10 (0.9 m) |
| One job fails, others still running | Child pipeline cancels the rest; report still posts | **CI** E2 MR !26: e2e shards cancelled, comment posted, 2.8 m |
| Test fails then passes on retry | Listed as a flake in the comment | **Test** (real output) · **CI** MR !27: "✅ Passed, with flaky tests" |
| Comment token missing | Report job logs "skipping", never fails the MR | Code |
| Fix pushed after a failure | Same comment updated in place to ✅ | **CI** MR !24 |
| Runner restarted mid-job | GitLab shows the job running until timeout; re-run | **CI** finding |

## 5. Release path

| Edge case | Behaviour | Evidence |
|---|---|---|
| A test fails on main | Publish waits for every check, so nothing is released | 1.3.0 **Test** (bug found and fixed) |
| Same version published twice | Refused (immutable) | **Test** · **Local** |
| Artifact tampered in the registry | Refused (digest mismatch), no manifest written | **Test** · **Local** |
| Unsigned / built on an MR branch / signed with another key | Refused | **Test** · **Local** |
| Signing key visible to a build job | Job fails closed (key guard); key scoped to `cra/sign` | 1.3.0 **Test** |
| Promote from an empty environment | Refused: "has no manifest" | Code |
| Rollback with no previous version | Refused: "no previous version" | Code |
| Two promotions at once | Optimistic concurrency on the manifest revision, retry ×3 | Code · concurrent **Test** missing |
| Manual job chained after a manual job | GitLab skips it → in the release candidate, `promote staging` is automatic and only `promote prod` is manual (ADR-0027) | **CI** (fixed in 1.2.0) · RC layout **Test** |
| Promote to prod with no evidence | Refused: `no-evidence`. No `--components` for prod: prod gets the whole tested set | **Test** (SPEC-005 AC-7) |
| Staging changed after the full e2e | Evidence refused (`composition-mismatch`); the RC must be re-run. Two RCs at once can collide, so serialise them | **Test** (SPEC-005 AC-8) |
| Evidence file edited or signed with another key | Refused (`signature-invalid`) | **Test** (SPEC-005 AC-9) |
| Rollback to a version that already ran in prod | No evidence needed, still signature- and provenance-checked | **Test** (SPEC-005 AC-10) |
| No e2e project, or e2e disabled | No evidence can exist, so no `promote prod` job; the plan says why and `cra doctor` reports it | **Test** (SPEC-002 AC-19) |
| Hotfix while main holds unreleased work | Fix on main first, cherry-pick to `release/<x>` cut from the commit in prod (its `gitSha` is in the metadata). The release pipeline rebuilds uncached, runs the full e2e, records evidence, then manual prod | Hotfix planner **Test** (AC-18) · not yet run on a real pipeline |
| Registry or storage down | Release jobs fail with the HTTP status | Code · retries **Designed** |
| Release (hotfix) branch not protected | No protected tokens → publish gets 401 with "is this branch protected?"; nothing released | **CI** E4 (release/1.0) |

## 6. GitLab platform

| Edge case | Behaviour | Evidence |
|---|---|---|
| Child pipeline from an MR pipeline is empty | Every job has explicit `rules` | **CI** (fixed) · **Test** |
| `$[[ inputs.x ]]` inside a YAML `[...]` list | Block lists only | **CI** (fixed) |
| Newer push to the same MR | Older pipeline auto-cancelled | **CI** 3135326413 |
| Trial: one project access token | One Reporter `api` token, environment-scoped in CI | ADR-0023 |
| No merge trains on the tier | Free: `up-to-date` (fast-forward/semi-linear + pipelines must succeed + squash) and **every MR runs affected e2e** (the MR is the last gate). Premium without trains: merged-results, and main runs affected e2e against dev. Fast-revert designed; revert by hand today | **Test** (5 planner tests, 1.4.0) · **CI** 1.4.0 replay · revert **Designed** (ADR-0023, ADR-0025 decision 3) |
| Train restarts cascade | Max 8 parallel per train (GitLab 19) + train pool (strict profile: 4) | **Designed** |
| main red after merge | Infra failures auto-retry; each failed job re-runs once; pass on retry = flake, no revert | **Designed** (ADR-0025) |
| main still red after retry | Stop the line (cars wait), revert MR tested against current main, merged by the bot (`auto-revert`) or a person (`revert-mr`) | **Designed** (ADR-0025) |
| Red main and environments | Nothing published (publish needs every check); a failure after `release dev` → `cra rollback --env dev`; prod never touched | publish gate **Test** · dev auto-rollback **Designed** |
| Revert conflicts, failing MR labelled `security`, or failure looks like infra | No auto-revert: owners paged, line stays stopped (security fixes are fixed forward) | **Designed** (ADR-0025) |
| Someone skips the train | strict: off; break-glass needs 2 approvers + audit event; `cra doctor` flags the setting | **Designed** (ADR-0025, OQ-25) |

## 7. Runners, supply chain, toolchain

| Edge case | Behaviour | Evidence |
|---|---|---|
| 8 jobs on 8 GB | OOM, exit 137 → ~1 GB per concurrent job | **CI** finding |
| `request_concurrency = 1` | Jobs wait for the long poll → set 4 | **CI** finding |
| Same-day package release | Install refused (3-day minimum age) | **Local** |
| Dependency with an install script | Install fails until allow-listed | **Local** (pnpm 11) |
| Internal scope requested from public registry | Proxy serves `@acme/*` locally only | Config · test **Designed** |
| Vitest 5 s default timeout | Raised to 30 s | **CI** finding |
| Oxfmt sorts `package.json` | `sortPackageJson: false` | **Local** finding |
| Nx boundary rule with no graph | Silently skips → graph built first; `cra doctor` checks it | **Local** finding |
| Restricted lib reached transitively | Rule is transitive → shipping apps tagged trusted | **Local** |
| TypeScript 7 | Nx and typescript-eslint need < 7 → pinned 6.0.3 | Finding |

## 8. Evidence runs (cra 1.3.1 → 1.3.2), log in `docs/results/evidence.txt`
| Run | 1.3.1 | 1.3.2 |
|---|---|---|
| E1 cache down | ❌ Nx failed on 503 | ✅ MR !25 green, 3.2 m |
| E2 first failure cancels the rest | ✅ MR !26: e2e cancelled, comment posted, 2.8 m | – |
| E3 flaky e2e | ❌ e2e-only change ran no e2e | ✅ MR !27 flake listed |
| E4 release branch (1.4.x route) | ❌ unprotected branch → 401 (correct) | ✅ `release/1.1` 9.2 m → staging + e2e → ▶ prod (revision 4). History: the second release route, superseded by ADR-0027 in 1.5.0 |

### Evidence runs on 1.4.0 and 1.4.1 (2026-12-02)
| Run | Result |
|---|---|
| E5 20-MR replay, no merge train (1.4.0, affected e2e on MRs) | ✅ MRs !28–!47: p50 5.2 m, p90 7.3 m, leaf 5.0 m; one hub MR 10.2 m (a third queueing) |
| E6 merge train, run t1 (push-option auto-merge) | ❌ MRs !48–!55 skipped the train; A + B landed, main broke; main pipeline 3145436679 **green** (base = previous push). Reverted by hand |
| E7 fix: main base = last green main commit (1.4.1) | ✅ after 3 cancelled main pipelines, 3145660413 used the last green (3145650502) and checked 12 of 49 projects |
| E8 merge train, run t2 (merge-train API) | ✅ MRs !56–!63: B's own pipeline green, its car (main + A + B) failed typecheck at 3.3 m, removed; main never saw it. Cars 0.8–6.7 m |
