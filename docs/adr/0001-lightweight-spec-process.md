# ADR-0001: Lightweight spec process
- **Status:** Accepted (2026-11-30)

## Context
The full spec engine from the IDP workspace (90 specs, 7-state lifecycle, readiness/done checklists) suits a
multi-month platform. This POC has about a week and must also stay maintainable afterwards.

## Decision
- Specs only for **stable contracts** (config, plan output, adapters, artifact metadata, manifest, CI template, mocks,
  migration, sample repo), about one page each, ACs in Given/When/Then.
- Lifecycle: `Draft → Approved → Done`. One traceability table in `docs/requirements.md`.
- Tests named after ACs. Internal code has no spec.

## Alternatives rejected
- **Full spec engine:** too slow for the timebox; specs about internals go stale.
- **No specs:** contracts drift, and AI sessions re-derive context each time (more tokens, more rework).

## Consequences
Short specs are cheap to load as context for each task. Fewer review cycles.

## What would change my mind
More contributors or a long-lived product phase → adopt the full engine for the IDP layer.
