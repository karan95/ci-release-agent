# ADR-0012: Fail-safe planner
- **Status:** Accepted (2026-11-30)

## Decision
The planner produces a **full** plan (everything runs) when:
- a global input changed (lockfile, root configs, CI files, `release-agent.config.yml`, toolchain versions);
- the base SHA cannot be resolved, or the graph provider errors;
- the context is a release candidate, hotfix release branch, nightly, or schedule (amended 2026-12-04, ADR-0027: release branches are hotfix-only);
- the `ci::full` label or `CRA_FORCE_FULL=1` is set.
Every plan records its `mode` and `reason`, shown in the MR.

## Why
A slower pipeline is acceptable. A wrongly skipped check that breaks main is not. That loses trust in the system.

## What would change my mind
Global-input full runs are too frequent (e.g. every lockfile bump) → use per-package lockfile diff (ADR-0014).
