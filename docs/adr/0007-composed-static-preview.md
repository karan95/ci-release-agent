# ADR-0007: Composed static preview environment
- **Status:** Accepted (2026-11-30)

## Context
Hypothesis: today's longest segment is preview deploy + Playwright (about 15–20 min). Vite apps build to static assets.

## Decision
- Preview = static upload to object storage plus a **preview manifest** (SPEC-005): affected apps point at this
  MR's build, and everything else points at the last green main versions.
- Preview deploy starts **right after the affected builds**, in parallel with unit tests.
- `auto_stop_in: 2 days` and a stop job clean up previews.

## Alternatives rejected
- **Full ephemeral environment (k8s namespace per MR):** minutes of spin-up and costly at hundreds of MRs per week.
- **Wait for unit tests before deploy:** safer, but adds about 3 min to the critical path.

## Consequences
Some previews are wasted on MRs whose unit tests fail. That is cheap compared with minutes on every MR.

## What would change my mind
Apps that need server-side runtime → use a shared preview backend with per-MR routing, not a full env.
