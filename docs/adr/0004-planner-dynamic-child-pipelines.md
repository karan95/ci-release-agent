# ADR-0004: Planner generates a dynamic child pipeline
- **Status:** Accepted (2026-11-30)

## Context
Static `.gitlab-ci.yml` with `rules: changes:` cannot express a dependency graph across 50 packages, and it scales badly.

## Decision
A `plan` job (about 20 s) runs `cra plan` (SPEC-002). It writes a child pipeline YAML containing only the needed
jobs (sharded, with `needs:`), which the parent triggers (`trigger: include: artifact:`, `strategy: depend`).

## Alternatives rejected
- **`rules:changes` per package:** no transitive deps; 50 × N rules to maintain.
- **One job running `nx affected -t ...`:** simple, but serial within the job; no per-target visibility in the MR.
- **Run everything always with cache:** still pays job start-up and e2e for every MR.

## Consequences
- The pipeline graph in GitLab reflects exactly what was affected, which helps "what broke".
- Adds one hop (about 20–30 s). The planner becomes critical, hence ADR-0012.

## What would change my mind
If the parent → child overhead dominates small MRs, inline a fast path for docs-only and single-leaf changes.
