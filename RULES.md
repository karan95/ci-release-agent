# Working rules

## 1. Specs before code (lightweight)
- Code that implements a contract (config, plan output, adapters, artifact metadata, env manifest, CI template, mocks)
  needs its spec in status `Approved` in [specs/README.md](specs/README.md). Internal code needs no spec.
- Commits and PRs reference the spec or REQ ID, e.g. `SPEC-002`, `REQ-B03`.
- Name tests after acceptance criteria: `SPEC-002/AC-04: lockfile change forces full plan`.
- If a spec is wrong, update the spec first (one-line change-log entry), then the code.
- Keep specs to about one page. Specs describe contracts, not implementation.

## 2. Source of truth order
1. Accepted ADRs (`docs/adr/`)
2. Approved specs (`specs/`)
3. Requirements (`docs/requirements.md`)
When they conflict, the higher one wins. Record the conflict in `docs/open-questions.md`.

## 3. Generic by default
- Never hard-code the sample repo (`acme-ui`), Nx, GitLab, JFrog, or Cacheiro into planner logic.
  Everything external sits behind an adapter interface (SPEC-003) chosen by config (SPEC-001).
- Unknown or ambiguous situation → the planner runs **everything** (ADR-0012). Never skip a check silently.
- Switching mock → real is configuration only. Mocks implement the real wire contract (ADR-0011).

## 4. Non-disruptive by default
- Every feature must be adoptable in shadow mode (non-blocking) and removable by deleting one `include:`.
- Never change artifact names or versions, or existing release-branch behaviour, without a dual-run path (SPEC-008).

## 5. IDP-compatible
- Artifact metadata (SPEC-004), environment manifests (SPEC-005), and events stay compatible with the future
  IDP control plane (ADR-0016). Do not build approvals, UI, or a database here.

## 6. Hygiene
- No SaaS endpoints, telemetry, or external bots (ADR-0017). Packages only via the configured registry (ADR-0018).
- No secrets, real hostnames, or company names. Use `*.example.internal` and `.env.example`.
- The sample repo is `acme-ui`. Do not reuse names or content from other internal projects.
- Requirement IDs are permanent. Deprecate instead of renumbering.

## 7. Tech for the agent itself
TypeScript (strict), Node LTS, pnpm workspace, Vitest, Zod for schemas. Small, dependency-light packages.
