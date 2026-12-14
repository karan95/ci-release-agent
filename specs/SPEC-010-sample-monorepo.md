---
id: SPEC-010
title: Sample monorepo acme-ui generator
status: Approved
implements: [REQ-X10, CON-01]
decisions: [ADR-0002, ADR-0006]
---
# SPEC-010: Sample monorepo `acme-ui` generator

## 1. Purpose
A realistic, tunable monorepo that validates the agent. It is **not** part of the framework; it is a consumer of it.

## 2. Contract
- **R-1** `pnpm generate --profile=<demo|scale>` writes `examples/acme-ui/` deterministically (same seed, same repo).
- **R-2** `demo` profile ≈ 50 projects:
  `apps/` 8 Vite MFEs + 1 host shell · `libs/` 1 `design-tokens` (**hub**: everything depends on it),
  1 `ui-kit`, about 15 shared libs (utils, data-clients, feature libs), 1 `contracts` · plus e2e projects per app.
- **R-3** Graph includes diamond dependencies, a 4-level chain, and at least 2 leaf-only apps.
- **R-4** Toolchain: **pnpm workspaces + Nx, package-based style** (each package has `package.json`, `workspace:*` deps; Nx plugins for Vite,
  Vitest, Playwright; OQ-24), targets `lint, format, boundaries, typecheck, test, build, e2e, contract`, **Oxlint + Oxfmt** plus the small ESLint pass (ADR-0006),
  TypeScript project references, Vite, Vitest, Playwright, Oxlint.
- **R-5** Workload knobs per project (`acme.workload.json`): test count, per-test ms, build padding ms.
  This makes the baseline realistic without huge code. Padding is disclosed in the README.
- **R-6** Exactly one deliberately flaky Playwright test (fails about 20%), tagged `@flaky-demo`.
- **R-7** Projects tagged `type:app|lib`, `scope:<team>` (12 teams) for module boundaries and CODEOWNERS.
  One `libs/auth-crypto` tagged `access:restricted`, importable only by allowed scopes. A replay MR violates it (boundaries lane fails).
- **R-9** Registry and supply-chain settings per ADR-0018 (`.npmrc` → npm-proxy, `onlyBuiltDependencies`, `packageManager` pinned).
- **R-8** `scripts/replay-mrs` creates ≥ 20 branches matching the typical-MR mix (requirements §5).

## 3. Acceptance criteria
- **AC-1** Given profile `demo`, when generated, then `nx show projects` lists 48–55 projects and `nx graph` has a hub with all apps depending on it.
- **AC-2** Given a fresh clone, when `pnpm i && nx run-many -t lint typecheck test build`, then all pass.
- **AC-3** Given `scripts/replay-mrs`, then branches exist in the 60/25/10/5 mix.
- **AC-4** Given the same seed twice, then the outputs are byte-identical.

## Change log
| Date | Change |
|---|---|
| 2026-11-30 | Draft |
| 2026-11-30 | Approved (owner) |
| 2026-11-30 | Build findings: TS pinned to 6.0.3 (nx + typescript-eslint need < 7); versions chosen >= 3 days old (minimumReleaseAge blocked same-day releases); pnpm 11 uses `allowBuilds` (nx only); Oxfmt `sortPackageJson: false` for Prettier parity; boundaries lint runs `nx show projects` first (rule silently skips without a graph); rule is transitive, so apps shipping restricted libs are tagged trusted. 49 projects; deterministic (AC-4) |
