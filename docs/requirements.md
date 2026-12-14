# Requirements & Traceability

Scope: faster, safer CI and release for frontend monorepos. IDs are permanent.
`B` = core requirement · `C` = constraint · `X` = our extension · `N` = non-functional target (proposed).

## 1. Core requirements: what must be covered (B)

| ID | Requirement | Covered by | Demo / evidence |
|---|---|---|---|
| REQ-B01 | Define which stages run, their order, and what runs in parallel | ADR-0004, ADR-0005, SPEC-002, SPEC-006 | Before/after GitLab pipeline graph |
| REQ-B02 | Define what is cached, where, and how the cache stays honest | ADR-0003, ADR-0005, SPEC-001 | Hit ratio; read-only MR token rejected on write; nightly parity check |
| REQ-B03 | Decide what runs vs what is skipped on a given MR | ADR-0004, ADR-0012, SPEC-002 | 3 sample MRs → 3 different child pipelines |
| REQ-B04 | Identify today's longest stage and where it lands in the 10-min version | ADR-0007, ADR-0008, SPEC-009 | Per-stage timing chart, baseline vs optimised |
| REQ-B05 | Show how engineers see what broke and how fast | SPEC-009 | Time-to-first-failure; MR "first failure" comment |
| REQ-B06 | Define what moves out of CI to the engineer's machine | ADR-0013 | lefthook timings; local Cacheiro reads |
| REQ-B07 | Define behaviour on MR vs main vs release branch (amended 2026-12-04, ADR-0027: main stops at dev; staging and prod come from a release candidate on the default branch; `release/*` is for hotfixes only) | SPEC-002 §branch matrix, SPEC-006, ADR-0010, ADR-0015, ADR-0027 | Branch matrix slide + release pipeline run (release candidate and hotfix run on a real pipeline pending) |
| REQ-B08 | Handle the Renovate flood (dozens of dependency MRs per week) | ADR-0014 | Flood run: grouped MRs, separate runner pool |
| REQ-B09 | Address flakiness | SPEC-009 §flake policy, ADR-0008 | Injected flaky test → retried, quarantined, reported |
| REQ-B10 | Record trade-offs and the conditions that would change a decision | All ADRs (alternatives + "what would change my mind") | Docs |

## 2. Constraints (C)

| ID | Constraint | How we honour it |
|---|---|---|
| CON-01 | pnpm, Vite, Vitest, Playwright, TypeScript | Used as given in `acme-ui`. A pnpm monorepo implies **pnpm workspaces**; **Nx** runs on top (the graph tool chosen for this project), package-based style (OQ-24). The design stays graph-tool-agnostic (ADR-0002). Extra tools are additive and measured (ADR-0006) |
| CON-02 | **p50 of a typical MR, not the best case** | Measured over the typical-MR mix (§5), **including queue time** |
| CON-03 | GitLab CI with self-hosted runners | Docker-executor runner we register ourselves; mocks reachable on the same network |
| CON-04 | 12 teams, hundreds of MRs per week | Runner capacity model (SPEC-009), interruptible jobs, merge trains (ADR-0015) |

## 3. Extensions (X)

| ID | Requirement | Covered by |
|---|---|---|
| REQ-X01 | Usable by any FE repo (monorepo or single app, any graph tool, GitLab first, GitHub later) | ADR-0002, SPEC-001, SPEC-003, SPEC-006 |
| REQ-X02 | Build once; promote the same artifact dev → staging → prod; rollback by pointer. Amended 2026-12-04 (ADR-0027): one route, and prod needs signed full-e2e evidence for exactly the set promoted (built 1.5.0, unit-tested, real run pending) | ADR-0010, ADR-0027, SPEC-004, SPEC-005 |
| REQ-X03 | Artifacts in JFrog; remote cache in Cacheiro (data stays in your own cloud) | ADR-0003, ADR-0010, SPEC-003 |
| REQ-X04 | Security scanning (SonarQube, JFrog Xray, gitleaks; Snyk optional) in parallel, off the critical path | ADR-0009 |
| REQ-X05 | Fastest compatible toolchain (Oxlint, fast formatter, optional native TS) | ADR-0006 |
| REQ-X06 | Runs fully locally on mocks; mock → real by config only | ADR-0011, SPEC-007 |
| REQ-X07 | Migration/onboarding guide that does not disrupt teams' existing work or releases | SPEC-008 |
| REQ-X08 | Readiness checker `cra doctor` | SPEC-008 |
| REQ-X09 | Contracts compatible with a future IDP control plane | ADR-0016, SPEC-004, SPEC-005 |
| REQ-X10 | Sample monorepo with realistic graph to validate the POC | SPEC-010 |
| REQ-X11 | Escape hatches: force full run, disable a stage | SPEC-001, SPEC-002 |
| REQ-X12 | No outbound internet: no SaaS cache/cloud/telemetry/bots; internal-only previews; protected runners | ADR-0017, SPEC-001, SPEC-006, SPEC-008 |
| REQ-X13 | Dependency supply chain: single registry, release age, no install scripts, pinned toolchain | ADR-0018, SPEC-001, SPEC-008 |
| REQ-X14 | Generators that scaffold new apps/libs with approved defaults (optional) | SPEC-011 |
| REQ-X15 | Architecture boundaries enforced (module-boundary tags, restricted libs) | ADR-0006, SPEC-010 |
| REQ-X16 | E2E safety nets: risk-based MR tier, on-demand full run, kill switch, train-health alert | ADR-0008, SPEC-001, SPEC-002, SPEC-009 |
| REQ-X17 | Runner warmth levels as options, with a cost model | ADR-0019, SPEC-009 |
| REQ-X18 | Task distribution without a vendor orchestrator (cra + GitLab runners); Nx Agents kept as a design option only | ADR-0002, ADR-0026, SPEC-001, SPEC-002, SPEC-003 |
| REQ-X19 | Merge strategy selectable: merge train (Premium+, recommended), merged-results + fast-revert (Premium), or up-to-date (fast-forward/semi-linear) + fast-revert (any tier). Without a train the MR is the last gate and runs affected e2e (1.4.0). Corrected 2026-12-01, amended 2026-12-02 | ADR-0015, SPEC-001, SPEC-002 |
| REQ-X20 | Signed artifacts + SLSA provenance, verified at every promotion (prod also checks the signed e2e evidence, ADR-0027) | ADR-0020, ADR-0027, SPEC-004, SPEC-005 |
| REQ-X21 | Separation of duties for prod (approver ≠ author ≠ deployer) | ADR-0010, SPEC-005 |
| REQ-X22 | Pipeline hardening: enforced scans, CI-config protection, isolated ephemeral runners | ADR-0021, SPEC-006 |
| REQ-X23 | Audit trail to SIEM + evidence export; synthetic test data, masked traces, retention | ADR-0022, SPEC-006 |
| REQ-X24 | Every paid-tier feature has a named fallback, chosen by config | ADR-0023, SPEC-001 |

## 4. Non-functional targets (N) (proposed, to confirm after the baseline)

| ID | Target | Measured how |
|---|---|---|
| NFR-N01 | MR pipeline **p50 and p90 targets**, set per repo, queue time included | `created_at` → `finished_at` over the typical-MR mix |
| NFR-N02 | First failure signal (lint/format/type) ≤ 3 min after push | Pipeline start → first failed job |
| NFR-N03 | Pipelines failing only because of flakes < 1% | Retry-pass detection (SPEC-009) |
| NFR-N04 | Task cache hit ratio ≥ 80% on a typical MR | Nx/Cacheiro stats |
| NFR-N05 | Pre-commit ≤ 5 s; pre-push ≤ 60 s on a typical change | lefthook timing |
| NFR-N06 | Zero skipped-but-needed checks (no false negatives) | Nightly full run on main vs MR results |
| NFR-N07 | Adoption = one `include:` + one config file; rollback = remove the include | Migration guide dry run |
| NFR-N08 | Merge latency (joined train → merged) p50 ≤ 15 min; train restarts < 20% of car pipelines | GitLab merge-train events (SPEC-009 R-7) |

## 5. Typical-MR mix (definition for CON-02)

| Share | Change type | Example in `acme-ui` |
|---|---|---|
| 60% | One app or leaf library | `apps/checkout` component change |
| 25% | Shared library with several dependents | `libs/data-client` |
| 10% | Hub or global input | `libs/design-tokens`, `pnpm-lock.yaml`, root tsconfig |
| 5% | Docs / non-code | `README.md`, `docs/` |

p50 is computed over a scripted replay of ≥ 20 MRs in these proportions. We report it, never the best case.

## 6. Status roll-up

| Area | Specced | Implemented | Verified |
|---|---|---|---|
| All | ✅ approved 2026-11-30 | 🟡 core built (cra 1.3.0); see specs/README.md | 🟡 headline verified in CI (p50 4.6 m); see docs/edge-cases.md |

## 7. Deliberately out of scope (stated explicitly)
| Item | Why | Where it would go |
|---|---|---|
| Canary / progressive rollout, auto-rollback on health signals | Release governance, not MR speed | Future IDP (ADR-0016) |
| Approvals beyond GitLab protected environments | Same | Future IDP |
| Visual regression, accessibility, bundle-size budgets | Not covered here; each would be a new lane, off the critical path | Later lanes (planner already supports new job kinds) |
| Monorepo split / repo topology changes | The pipeline owner owns the pipeline, not the repo layout | — |
