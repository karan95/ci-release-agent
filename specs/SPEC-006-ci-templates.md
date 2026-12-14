---
id: SPEC-006
title: CI templates
status: Approved
implements: [REQ-B01, REQ-B07, REQ-X01]
depends_on: [SPEC-002]
decisions: [ADR-0004, ADR-0005, ADR-0013, ADR-0015]
---
# SPEC-006: CI templates

## 1. Purpose
Teams adopt with one line:
```yaml
include:
  - component: $CI_SERVER_FQDN/<group>/ci-release-agent/fe-pipeline@1.0.0
    inputs: { config: release-agent.config.yml, mode: shadow }   # shadow | advisory | gating
```

## 2. Contract
- **R-1 Parent jobs:** `cra:plan` (setup + plan), `cra:run` (trigger child from the plan artifact, `strategy: depend`),
  plus release jobs `cra:publish`, `cra:promote:<env>`, `cra:rollback:<env>` (manual, protected environments).
  `cra:promote:<env>` exists only in release-candidate and hotfix `release/*` pipelines, never on main (ADR-0027); prod promotion
  is manual and needs signed e2e evidence (SPEC-005 R-10).
- **R-2 Inputs:** `config`, `image`, `mode`, `runner-tags`, `renovate-runner-tags`, `train-runner-tags`, `stage-prefix` (avoids clashing with existing stages).
- **R-3 `mode: shadow`** (revised 2026-12-01, designed): **every parent job** (`cra:plan`, `cra:run`, `cra:report`) is
  `allow_failure: true`, so a config error or image pull failure can never block a merge under "Pipelines must succeed".
  Job names are prefixed `cra-shadow:`. No MR comments unless `notify-in-shadow: true`. Existing pipeline untouched (SPEC-008).
  - **MR pipelines:** cache read-only, previews only into cra's own preview bucket, nothing published.
  - **main:** cache writes (protected RW token) and publish → sign → release **dev** into cra's **own** JFrog repo and buckets
    (SPEC-008 §1). This makes shadow timings and previews realistic. No staging or prod jobs, and no promote or rollback jobs, in shadow.
  - *Built today (1.3.2):* the `allow-failure` input applies to `cra:run` only, and there is no `mode` input yet.
- **R-4 Speed defaults:** `interruptible: true` on MR jobs, `GIT_DEPTH` handled by the planner fetch, `NX_DAEMON=false`,
  pnpm store cache keyed by the lockfile (`policy: pull` on MR/train, `pull-push` only on main, ADR-0003), `image` pinned, `pull_policy: if-not-present`.
- **R-5 Rules:** contexts per the ADR-0015 table derived from `CI_PIPELINE_SOURCE`, `CI_MERGE_REQUEST_EVENT_TYPE`
  (`merge_train`), `CI_COMMIT_BRANCH`, and the release-branch pattern (input, default `release/*`, hotfixes only).
  A **release candidate** is a pipeline on the default branch started with `CRA_CANDIDATE=1` (Run pipeline, a schedule, or the API).
  The component's existing workflow rule for the default branch already covers it, so it needs no extra rule or input (ADR-0027).
- **R-6 Secrets:** OIDC `id_tokens` for JFrog/Vault where available. MR pipelines never receive write tokens.
- **R-7 Reports:** JUnit (`artifacts:reports:junit`), coverage, Playwright HTML + traces, SAST/dependency-scanning formats where supported.
- **R-8** Versioned with semver. The framework has its own CI: unit + contract tests, then a component release. Breaking changes → major version, plus a migration note.
- **R-9 (stretch)** GitHub reusable workflow with the same inputs; plan rendered as a matrix.
- **R-10 Privacy (ADR-0017):** every job sets `NX_NO_CLOUD=true`, `DO_NOT_TRACK=1`, `TURBO_TELEMETRY_DISABLED=1`;
  `npm_config_registry` from `registry.npm`. Protected contexts (main, release) run on **protected runner tags** only; merge-train cars run on `train-runner-tags` without write/publish tokens.
- **R-11 Supply chain (ADR-0018):** `pnpm install --frozen-lockfile`; lifecycle scripts only for `onlyBuiltDependencies`.
- **R-12** `cra:e2e-full` manual, non-blocking job on MRs when `e2e.onDemandFull: true`.
- **R-13 Signing:** `cra:sign` runs after publish on `protected` runners only; it executes no repo code (ADR-0020).
- **R-14 Enforcement:** Ultimate → security jobs come from pipeline-execution policies; otherwise `cra:compliance` (required)
  fails if a mandatory lane (gitleaks, Xray, SonarQube) is missing or skipped (ADR-0021, ADR-0023). **On MRs it checks the plan
  (lanes present, ≈ 0 s) and never waits for scan results**; results are checked on the merge train and main.
- **R-15 Runners:** MR/train/renovate jobs use ephemeral, rootless, non-privileged executors; no `docker.sock` mounts; no protected variables.
- **R-16 Retention & masking:** `artifacts:expire_in` from `retention`; Playwright `trace: retain-on-failure`, with auth headers and cookies stripped (ADR-0022).
- **R-17 Tier variants:** templates read `gitlab.tier` and emit the matching variant (ADR-0023).
- **R-18 No global `workflow:`** (designed 2026-12-01). The component must not define `workflow:`. When a repo has no `workflow:`
  block, an included one becomes the repo's, and tag pipelines and plain branch pipelines stop being created. Instead,
  each cra parent job carries its own `rules:` (MR events, default branch, release pattern, schedules; never tags).
  The repo's pipeline types stay exactly as they were. *Built today (1.3.2):* the component sets `workflow:`; the migration
  guide documents a workaround.

## 3. Acceptance criteria
- **AC-1** Given a repo with an existing pipeline and `mode: shadow`, then the existing jobs' results and duration are unaffected and all `cra-shadow:` jobs are non-blocking.
- **AC-2** Given an MR push followed by another push, then the first pipeline's interruptible jobs are cancelled.
- **AC-3** Given an MR pipeline, then no job has access to a cache write token or artifact publish token.
- **AC-4** Given a merge-train pipeline, then cache mode is `read`, nothing is published, the Sonar/Xray gates block, and jobs run on `train-runner-tags`.
- **AC-5** Given any job, then the Nx Cloud and telemetry env vars are set and no job contacts a host outside the allow-list (egress check in the local stack).
- **AC-6** Given an MR that deletes the gitleaks job from `.gitlab-ci.yml` on tier `free`, then `cra:compliance` fails and the MR needs CODEOWNERS approval.
- **AC-7** Given MR artifacts, then they expire after 7 days and traces contain no `Authorization` header.
- **AC-8** Given a repo with no `workflow:` block that runs tag pipelines, when the include is added, then tag pipelines are
  still created and contain no cra jobs.
- **AC-9** Given shadow mode and an invalid `release-agent.config.yml`, then `cra:plan` fails as an allowed failure and the MR
  can still merge with "Pipelines must succeed" on.

## Change log
| Date | Change |
|---|---|
| 2026-11-30 | Draft |
| 2026-11-30 | Approved (owner) |
| 2026-12-01 | R-3 revised (all parent jobs allow failure; shadow main writes cache and publishes dev into cra-only storage); R-18 no global `workflow:`; AC-8, AC-9. Designed, not built |
| 2026-12-04 | R-1 promote jobs only in release-candidate and hotfix pipelines; R-5 release candidate via `CRA_CANDIDATE=1` on the default branch (ADR-0027) |
