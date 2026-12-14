# ADR-0016: Contracts stay compatible with a future IDP control plane
- **Status:** Accepted (2026-11-30)

## Context
A later IDP (environment matrix, approvals, canary, rollback UI) would sit on top of this agent.

## Decision
- This agent is the **execution layer**: it publishes artifacts (SPEC-004), writes environment manifests (SPEC-005),
  runs `cra promote` / `cra rollback`, and emits events (`artifact.published`, `pipeline.finished`, `env.promoted`,
  `env.rolled_back`) as CloudEvents JSON.
- An IDP is a **control layer**: it reads those contracts and triggers the same CLI through CI. It never needs
  to write artifacts or manifests itself.
- Not built here: approvals, UI, database, roles.

## Consequences
Artifact metadata carries fields an IDP needs (component, kind, version, gitSha, integrity, entryUrl, pipelineUrl)
even if the POC only uses some of them.

## What would change my mind
If the IDP needs synchronous control (e.g. canary stepping), add a `cra canary` command rather than IDP-side writes.
