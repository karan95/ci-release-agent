---
id: SPEC-002
title: Planner (change → plan)
status: Approved
implements: [REQ-B01, REQ-B03, REQ-B07, REQ-X11]
depends_on: [SPEC-001, SPEC-003]
decisions: [ADR-0004, ADR-0005, ADR-0008, ADR-0012, ADR-0014, ADR-0015]
---
# SPEC-002: Planner

## 1. Purpose
`cra plan` turns (context, base, head, changed files, graph) into a platform-neutral **Plan** that an emitter renders.

## 2. Contract
```jsonc
{
  "schemaVersion": 1,
  "context": "mr",                         // mr | merge-train | main | candidate | release | hotfix | nightly | renovate
  "base": "<sha>", "head": "<sha>",
  "mode": "affected",                      // affected | full | minimal
  "reasons": ["affected: 3 projects"],
  "affected": ["checkout", "ui-kit", "..."],
  "cache": "read",                         // read | write | none | verify
  "jobs": [
    { "id": "lint", "kind": "lint", "projects": "*", "needs": [] },
    { "id": "test-1", "kind": "test", "projects": ["ui-kit","checkout"], "needs": [] },
    { "id": "build", "kind": "build", "projects": ["checkout"], "needs": [] },
    { "id": "preview", "kind": "deploy-preview", "needs": ["build"] },
    { "id": "e2e-1", "kind": "e2e", "tier": "smoke", "projects": ["checkout-e2e"], "needs": ["preview"] },
    { "id": "sonar", "kind": "scan", "scanner": "sonar", "needs": [], "gate": "advisory" }
  ],
  "disabled": { "contract": "disabled-by-config" }
}
```
- **R-1 Base resolution:** MR (merged-results) → **first parent** of the merged-results commit (target-branch SHA); merge-train car → target-branch SHA (`mergeTrain.baseMode: target`, default: tests this MR plus the cars ahead, always correct) or **first parent** of the train commit (`previous-car`, opt-in: only this MR's delta); main → last green main SHA (**built 1.4.1**: newest successful pipeline on the branch via `CRA_READ_TOKEN` or `CI_JOB_TOKEN`; never the previous push, because newer main pipelines cancel older ones); hotfix → release head. Fallback: `CI_MERGE_REQUEST_TARGET_BRANCH_SHA` / merge-base (verify variables, OQ-18).
  Shallow clone → fetch what's needed. If unresolvable → `mode: full` (ADR-0012).
- **R-2 Full triggers:** any `globalInputs` change, context `release|nightly|candidate`, `ci::full` label, `CRA_FORCE_FULL`, graph error.
- **R-3 Minimal:** only files matching `docsOnly` globs → lint/format only.
- **R-4 Lockfile:** for `renovate` context (or lockfile-only diff), affected = packages whose resolved importer deps changed.
  If not computable → full.
- **R-5 Sharding:** bin-pack projects by historical duration (from SPEC-009 metrics); fallback = project count. Never more than
  `maxShards`; never a shard with an estimated < 60 s of work. With `parallelism.targetShardMinutes`, the shard count per lane is
  total estimated minutes ÷ target, capped by `maxShards` (ADR-0026, designed).
- **R-6 Branch matrix:** cache mode, e2e tier, and scan gates come from the ADR-0015 table.
- **R-7** Deterministic: same inputs → identical plan (sorted output).
- **R-8** The plan is printed as a human summary and attached as a pipeline artifact.
- **R-9 Job kinds:** `lint`, `format`, `boundaries`, `secrets`, `typecheck`, `test`, `build`, `contract`, `deploy-preview`, `e2e`, `scan`, `publish`.
  `lint`, `format`, `secrets` always run (repo-wide, seconds). The rest follow `mode`.
- **R-10 Risk-based e2e:** with `e2e.mr: risk-based`, the MR runs full affected e2e if it touches a project with ≥ `riskDependents`
  dependents, matches `riskPaths`, has label `e2e::full`, or is a hotfix. The reason is recorded in `reasons`.
- **R-11 Distribution:** only `distribution: cra` is supported (ADR-0002 amended 2026-12-02). Design option, not built: with
  `nx-agents`, the plan would emit one orchestrator job per target group instead of shards.
- **R-13 Pools (designed):** each job gets the runner tag and `NODE_OPTIONS` memory cap of its lane's pool from `runners.pools`
  (lint/typecheck/test/secrets → light, build → heavy, e2e → e2e). Without `runners`, every job uses the `runner-tag` input (built).
- **R-12 Fewer hops:** on MRs, the preview upload and manifest run **inside the build job** (`build+preview`); a separate
  `deploy-preview` job is used only when builds are sharded. Target ≤ 5 sequential jobs on the MR critical path.

- **R-14 Last gate (built 1.4.0):** the resolved merge strategy (`auto` → `merge-train` on Premium/Ultimate, `up-to-date` on
  Free) decides which pipeline is the last full check before main. `merge-train`: MRs smoke (risk-based), main none.
  `up-to-date`: MR and Renovate pipelines run affected e2e; an explicit `e2e.mr: smoke` keeps smoke and adds a reason.
  `merged-results`: main runs affected e2e against dev after `release dev` (ADR-0023, ADR-0025).
- **R-15 One release route (ADR-0027, built 1.5.0):** staging and prod are reached through one route.
  - **`main`** publishes, signs and releases to dev, and stops there. It has no `promote` job.
  - **`candidate`** (a pipeline on the default branch with `CRA_CANDIDATE=1`, started by hand, a schedule or the API): `promote staging`
    (dev → staging, automatic) → `e2e full` shards against staging, uncached → `record evidence` → `promote prod` (**manual**, needs
    `record evidence`). It builds nothing.
  - **`release`** (hotfix branch, ADR-0027 §4): everything, uncached → publish → sign → `release staging` → `e2e full` →
    `record evidence` → `promote prod` (manual, needs `record evidence`).
  - If there is no e2e project, or `e2e` is disabled, no evidence can be recorded, so **no `promote prod` job is emitted** and
    the reasons say why (fail-safe, ADR-0012).
- **R-16 Libraries are consumed from source (assumption, OQ-29):** `build libs` and `build apps` have no `needs` edge and run in
  parallel, and app builds and the contract check run with `--exclude-task-dependencies`. This holds only when libs export their
  source (`"exports": "./src/index.ts"`, as in acme-ui). `build libs` then checks that each lib compiles and produces nothing an
  app uses. For libs that export `dist/`, the planner must instead make `build apps` need `build libs` and pass the lib outputs
  to each app shard. **Designed, not built:** `apps.libsConsumedFrom: source | dist` (SPEC-001) and a `cra doctor` warning.

## 3. Acceptance criteria
- **AC-1** Given a leaf-app change on an MR, then affected = that app (+ its e2e), cache `read`, e2e `smoke`.
- **AC-2** Given a `design-tokens` change, then all dependents are affected.
- **AC-3** Given a `pnpm-lock.yaml` change in a non-renovate MR, then `mode: full` with reason `global-input: pnpm-lock.yaml`.
- **AC-4** Given a renovate MR bumping a dep used by 2 packages, then affected = those 2 packages and their dependents.
- **AC-5** Given a docs-only change, then `mode: minimal`.
- **AC-6** Given the graph provider throws, then `mode: full` with reason `graph-error`.
- **AC-7** Given context `release`, then `mode: full`, cache `none`, e2e `full`.
- **AC-8** Given identical inputs twice, then plans are byte-identical.
- **AC-9** Given an MR touching `design-tokens` with `e2e.mr: risk-based`, then e2e tier is `affected` with reason `risk: dependents>=10`.
- **AC-10** Given `e2e.mr: affected` (kill switch), then every MR runs affected-full e2e.
- **AC-11** Given `baseMode: previous-car` and train cars main+A, main+A+B, main+A+B+C, then car 3 affected = projects affected by C only, and cache mode is `read`.
- **AC-12** Given `baseMode: previous-car`, car 2 is removed and car 3 is rebuilt as main+A+C, then car 3's base is car 1's commit.
- **AC-13** Given `baseMode: target` (default) and car main+A+B+C, then affected = projects affected by A, B, or C, and cache mode is `read`.
- **AC-14** Given `gitlab.tier: free` and a leaf MR, then `e2eTier` is `affected` and the reasons say the MR is the last gate. With `e2e.mr: smoke`, `smoke` plus a reason.
- **AC-15** Given `mergeStrategy: merged-results` on main, then e2e jobs need `release dev` and target dev. Main has no promote job (R-15).
- **AC-16** Given context `candidate`, then jobs are `promote staging` → `e2e full` shards (env staging, cache `none`) →
  `record evidence` → manual `promote prod` needing `record evidence`, and no lint, test or build job.
- **AC-17** Given context `main` with a registry, then no `promote staging` and no `promote prod` job exists, and `release dev` is the last release job.
- **AC-18** Given context `release`, then `promote prod` is manual and needs `record evidence`, which needs every `e2e full` shard.
- **AC-19** Given context `candidate` and no e2e project, then there is no `record evidence` and no `promote prod` job, and a reason says why.

## Change log
| Date | Change |
|---|---|
| 2026-11-30 | Draft |
| 2026-11-30 | Approved (owner) |
| 2026-12-02 | R-5 target shard length, R-11 nx-agents not supported, R-13 pools per lane (ADR-0026). Designed only, not implemented |
| 2026-12-02 | R-14 last gate by merge strategy, AC-14, AC-15. Built and tested in cra 1.4.0 |
| 2026-12-02 | R-1 main base = last green main commit, built in 1.4.1 after a broken main went green in the merge-train run |
| 2026-12-04 | R-15 one release route, AC-16–19, AC-15 and R-14 reworded (ADR-0027, owner decision). Built in 1.5.0 |
| 2026-12-05 | R-16 records the libs-consumed-from-source assumption and the designed `dist` variant (OQ-29). Documentation only, no code change |
