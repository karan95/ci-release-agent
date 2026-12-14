# ADR-0023: Tier-aware features with fallbacks
- **Status:** Accepted (2026-11-30). **Corrected 2026-12-01:** merged-results pipelines are Premium too, so the Free fallback for
  keeping main green is `up-to-date` (fast-forward or semi-linear merge + "Pipelines must succeed"), not merged-results.
  **Amended 2026-12-02 (built in cra 1.4.0):** without a merge train, the MR is the last full check before main, so it runs
  affected e2e instead of smoke. Automatic revert stays designed (ADR-0025); today a red main is reverted by hand.

## Context
Several controls need a paid GitLab tier. The framework must work for any team (REQ-X01), so every such feature has a
fallback that keeps the same intent on a lower tier.

## Decision
`gitlab.tier: free | premium | ultimate` in config (SPEC-001). `cra doctor` warns if the configured tier disagrees with what
the instance reports, when the API allows checking. The template and planner pick the variant automatically.

| Feature | Premium / Ultimate | Fallback (lower tier) | Gap we accept |
|---|---|---|---|
| Keep main green (ADR-0015) | **Merge trains (Premium): the recommended gate whenever Premium is available**, and required for strict repos that can buy it | **`up-to-date`**: merge method fast-forward or semi-linear (Free) + "Pipelines must succeed" (Free) + squash, and **the MR runs affected e2e** (built 1.4.0). An MR must contain the latest main to merge, so its pipeline tested exactly what lands. Red main: revert by hand today; automatic revert designed (ADR-0025 decision 3) | Serial: after each merge, other ready MRs rebase and re-run (cheap with affected + cache, ~minutes). At peak, authors queue. A self-hosted merge bot that automates rebase → wait → merge would need its own ADR |
| Prod separation of duties (ADR-0010) | Deployment approvals on protected env (Premium) | Manual job restricted to the release-approver group + `cra` check approver ≠ author | Approval lives in our job log, not in GitLab's approval UI |
| Enforced scans (ADR-0021) | Pipeline/scan execution policies (Ultimate) | Required `cra:compliance` job + CODEOWNERS on CI files (security as required approvers) | A malicious MR could still edit the job, but needs security-team approval to merge |
| CODEOWNERS approvals | Code owner approval rules (Premium) | `cra:compliance` checks that a listed owner approved (via API) | Advisory until merge |
| Security report widgets | Security dashboard / MR security widget (Ultimate) | Scan summary in the `cra` MR comment + JUnit / code-quality reports | Less UI, same data |
| Merge latency metrics | Merge-train events | Measured MR "approved → merged" from the API | Same metric, computed by us |
| Bot tokens (metrics read + MR comments) | Separate service-account tokens per purpose (least privilege) | **Trial limit found: one project access token.** One `api`-scoped Reporter token for both; the CI copy is environment-scoped to `cra/report` | Local copy is broader than `read_api` |

### Free tier: "branch must contain the latest main" is a platform rule (design, 2026-12-01)
It's a project setting, so it applies to everyone, and it protects other teams, not the person merging. It is
not left to individual developers. Required level by merge safety profile (ADR-0025):

| Profile | `main` | `release/*` | `cra doctor` (designed) |
|---|---|---|---|
| strict | Required (fast-forward or semi-linear + "Pipelines must succeed") | Required | ⛔ if off |
| balanced (default) | Required | Required | ⚠️ if off |
| throughput | Optional: merge commits + fast-revert allowed | Required | ℹ️ |

`mergeStrategy: auto` resolves to `up-to-date` on Free. Doctor reads `merge_method` and
`only_allow_merge_if_pipeline_succeeds` from the project API (needs a read-only token in the doctor job). If peak-hour
rebase queues become the bottleneck, the answer is Premium merge trains, not relaxing the rule.

### Without a train, the MR is the last gate (built, cra 1.4.0)
With a merge train, the car runs affected e2e on exactly what lands, so MRs can run smoke and main runs no e2e. Without a
train, nothing runs between the MR and main. Found 2026-12-02: the planner still assumed a train, so on Free an ordinary
change reached dev having run only smoke e2e.

| Resolved `mergeStrategy` | Last full check before main | MR e2e | main e2e |
|---|---|---|---|
| `merge-train` (Premium, `auto` on Premium/Ultimate) | the train car | smoke (risk-based → affected) | none |
| `up-to-date` (Free, `auto` on Free) | the MR itself | **affected** (explicit `e2e.mr: smoke` = throughput opt-out, reported and warned by doctor) | none: the MR tested this exact tree |
| `merged-results` (Premium, no up-to-date rule) | main after merge | smoke (risk-based) | **affected, against dev** (main stops at dev; staging is reached by the release candidate, ADR-0027) |

Cost on acme-ui (20-MR replay, MRs !28–!47): p50 4.6 → **5.2 min**, leaf MRs 3.7 → 5.0 min, p90 7.3 min; one hub MR at
10.2 min, a third of it queueing (docs/results). Renovate MRs follow the same rule.

Every fallback is named in the plan output (`reasons: ["tier=free: merge-train → up-to-date"]`), so nothing degrades silently.

## What would change my mind
If a fallback's gap is unacceptable for a team (e.g. a regulated product), that team must be on the higher tier. `cra doctor` reports it as ⛔ for that team.
