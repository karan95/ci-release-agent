---
id: SPEC-011
title: Nx generators for approved scaffolding (optional)
status: Draft (designed only)
implements: [REQ-X14]
depends_on: [SPEC-001, SPEC-010]
decisions: [ADR-0006, ADR-0017, ADR-0018]
---
# SPEC-011: Generators (`@acme/nx-plugin`), optional

## 1. Purpose
New apps and libs start compliant, so teams don't copy-paste config. It also makes onboarding (SPEC-008) and a future
IDP "new component" flow a single command. Kept **generic**: templates and defaults come from config, not code.

## 2. Contract
- **R-1** `nx g @acme/nx-plugin:mfe <name> --scope=<team>` creates a Vite app with:
  targets (`lint, format, boundaries, typecheck, test, build, e2e`) with declared `inputs`/`outputs` (cacheable),
  tags (`type:app`, `scope:<team>`), Vitest and Playwright config with one `@smoke` test,
  security headers / CSP meta defaults, a CODEOWNERS entry, and a `release-agent` app entry (outputDir).
- **R-2** `nx g @acme/nx-plugin:lib <name> --scope=<team> [--restricted]` creates a library with tags and (if restricted)
  `access:restricted` plus the boundary rule update.
- **R-3** Generated code passes `cra doctor` and every lane with no edits.
- **R-4** Templates are versioned with the plugin; a `migrations.json` updates existing projects when defaults change
  (Nx migrations), so teams are not left behind.
- **R-5** No network access during generation (ADR-0017).
- **R-6** Turborepo / non-Nx repos: same templates exposed through `cra scaffold` (stretch).

## 3. Acceptance criteria
- **AC-1** Given `nx g ...:mfe payments --scope=team-a`, then `nx affected -t lint boundaries typecheck test build e2e` passes.
- **AC-2** Given `--restricted`, then importing the lib from a disallowed scope fails the boundaries lane.
- **AC-3** Given a generated app, then `cra doctor` reports no findings for it.

## 4. Out of scope
Starter MR / repo creation (future IDP).

## Change log
| Date | Change |
|---|---|
| 2026-11-30 | Draft |
