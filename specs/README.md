# Specs (lightweight process, ADR-0001)

- One spec = one **stable contract**, about one page. Internal code has no spec.
- Lifecycle: `Draft → Approved → Done`. Only the owner marks `Approved`.
- Rules use MUST / SHOULD / MAY and are numbered `R-n`. ACs are Given/When/Then, numbered `AC-n`.
- Test names start with the AC: `SPEC-002/AC-04 ...`.
- Change = edit + one change-log line. A behaviour change sends the spec back to `Draft`.

Template: [_template.md](_template.md)

## Index (build order)

Spec status follows the lifecycle; the last column is what is actually built and evidenced. Detail per edge case: [../docs/edge-cases.md](../docs/edge-cases.md).

| ID | Title | Implements | Depends on | Status | Implementation (2026-12-04, cra 1.5.0) |
|---|---|---|---|---|---|
| [SPEC-010](SPEC-010-sample-monorepo.md) | Sample monorepo `acme-ui` generator | REQ-X10, CON-01 | — | Approved | ✅ Done: AC-1–4 |
| [SPEC-001](SPEC-001-config-schema.md) | `release-agent.config.yml` schema | REQ-X01, X11, X12, X13 | — | Approved | 🟡 Partial: AC-1–5 done · AC-6–11 designed (scanner adapters, nx-agents refused, merged-results fallback, tier fallbacks, signing keyRef, runner pools) |
| [SPEC-003](SPEC-003-adapter-interfaces.md) | Adapter interfaces | REQ-X01, X03, X06 | 001 | Approved | 🟡 Partial: AC-2–3 done · AC-1 shared contract suite missing |
| [SPEC-007](SPEC-007-mocks-and-local-stack.md) | Mocks + local stack | REQ-X06 | 003 | Approved | 🟡 Partial: AC-1–2 done · AC-3 run pending · AC-4 designed · mock-xray/snyk/siem, SonarQube not built |
| [SPEC-002](SPEC-002-planner.md) | Planner: change → plan | REQ-B01, B03, B07 | 001, 003 | Approved | 🟡 Partial: AC-1–10 done · AC-14–15 (last gate by merge strategy) done in 1.4.0 · AC-15–19 (single release route, ADR-0027) built in 1.5.0, unit-tested, real pipeline run pending · AC-11–13 (previous-car base) designed · R-5 duration balancing and R-13 pools designed |
| [SPEC-006](SPEC-006-ci-templates.md) | CI templates (GitLab component; GitHub stretch) | REQ-B01, B07, X01 | 002 | Approved | 🟡 Partial: AC-2, AC-3, AC-5 (env vars) done · AC-1 shadow demo, AC-4 train, AC-6 compliance, AC-7 masking, egress check designed · R-3 (all parent jobs allow failure) and R-18 (no global `workflow:`) designed 2026-12-01 |
| [SPEC-009](SPEC-009-failure-reporting-and-metrics.md) | Failure reporting, flakes, metrics | REQ-B04, B05, B09 | 006 | Approved | 🟡 Partial: AC-1, AC-3, AC-4 done · AC-2 parser done, CI run pending · quarantine file designed |
| [SPEC-004](SPEC-004-artifact-metadata.md) | Artifact layout + metadata | REQ-X02, X09 | 003 | Approved | 🟡 Partial: AC-1–5 done (AC-5 via scoped environment + fail-closed key guard, 1.3.0) · AC-6 (signed e2e-full evidence record, ADR-0027) built in 1.5.0, unit-tested, real pipeline run pending |
| [SPEC-005](SPEC-005-environment-manifest.md) | Environment + preview manifest, promote/rollback | REQ-X02, X09 | 004 | Approved | 🟡 Partial: AC-1–3, AC-5 done · AC-7–10 (evidence gate for prod, ADR-0027) built in 1.5.0, unit-tested, real pipeline run pending · AC-4 concurrency untested · AC-6 approvals designed |
| [SPEC-008](SPEC-008-migration-and-doctor.md) | Migration stages + `cra doctor` | REQ-X07, X08, X12, X13, N07 | all | Approved | 🟡 Partial: doctor + guide done (AC-2, AC-3, AC-5) · AC-1 shadow demo, AC-4 second repo designed · isolated storage, storage upkeep, revised shadow (2026-12-01) designed |
| [SPEC-011](SPEC-011-generators.md) | Nx generators for approved scaffolding (optional) | REQ-X14 | 001, 010 | Draft (designed only) | 📐 Designed only |
