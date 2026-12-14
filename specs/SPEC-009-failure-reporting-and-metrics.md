---
id: SPEC-009
title: Failure reporting, flakes, metrics
status: Approved
implements: [REQ-B04, REQ-B05, REQ-B09, NFR-N01..N04]
depends_on: [SPEC-006]
decisions: [ADR-0008]
---
# SPEC-009: Failure reporting, flakes, metrics

## 1. Purpose
Engineers see **what broke, where, and why** in one place within minutes. We can prove the p50.

## 2. Contract
- **R-1 Fail fast:** lint and format jobs are first in the DAG and finish in < 1 min. Failures don't wait for other lanes.
- **R-2 MR comment (one, updated in place):** status per lane; **first failure** with project, task, and log excerpt
  (last 30 relevant lines, ANSI stripped); links to job, JUnit test, Playwright trace; and the plan summary
  (mode, reasons, affected count, cache hit %).
- **R-3 Flake policy:** a test that fails then passes on retry → recorded as a flake (test id, job, SHA).
  After ≥ 3 flakes in 7 days → added to `quarantine.json` (runs, never blocks). An owner (CODEOWNERS) is notified; quarantine expires after 14 days unless renewed.
- **R-4 Metrics:** each pipeline writes `cra-metrics.json`: queue time, per-job duration, per-task cache hit/miss,
  plan mode, context, flake count. Collected into a store (JSON in the S3 store for the POC; Prometheus stretch).
- **R-5 Report:** `cra report` → p50/p90 by context and change type, per-stage durations, hit ratio, flake rate,
  time-to-first-failure, before/after baseline. Output Markdown + a chart.
- **R-6 Capacity model:** `cra report --capacity` estimates runner-minutes per week from MR volume × average plan.
  Includes queue-time share of p50 and the warm-pool cost vs engineer-hours trade-off (ADR-0019), from a configured instance price.
- **R-7 Train health:** merge-train failure rate (7-day), **merge latency** (queued → merged, p50/p90), **restarts per day**, and **wasted runner-minutes** from cancelled cars. E2E failure rate > 5% → alert that recommends `e2e.mr: affected` (ADR-0008); restarts > 20% → ADR-0015 review.

## 3. Acceptance criteria
- **AC-1** Given a type error in one lib, then the MR comment names the project and file within 3 min of push.
- **AC-2** Given the `@flaky-demo` test failing then passing, then it is reported as a flake, not a pass.
- **AC-3** Given 20 replayed MRs (typical mix), then `cra report` prints p50/p90 including queue time.
- **AC-4** Given baseline and optimised runs, then the report shows per-stage before/after.

## Change log
| Date | Change |
|---|---|
| 2026-11-30 | Draft |
| 2026-11-30 | Approved (owner) |
