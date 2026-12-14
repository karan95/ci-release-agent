# ADR-0022: Audit trail and test-data hygiene
- **Status:** Accepted (2026-11-30)

## Decision
**Audit trail**
- Every security-relevant action emits a CloudEvent (ADR-0016) to the **SIEM** via the `EventSink` adapter:
  `artifact.published`, `artifact.signed`, `env.promoted`, `env.rolled_back`, `promotion.refused` (signature/provenance),
  `policy.violation`, `cache.parity_mismatch`, `quarantine.added`.
- Each event includes the actor, approver(s), pipeline ID, commit, artifact digest, and environment. Retention follows organisation policy (OQ-21).
- `cra audit-pack --env prod --since <date>` (renamed 2026-12-04: `cra evidence` is now the job that records the full-e2e gate, ADR-0027) exports an evidence pack (promotions + approvals + signatures + scan results) for auditors.

**Test-data hygiene**
- E2E and component tests use **synthetic data only**. Fixtures are checked by gitleaks and a PII pattern scan.
- Playwright: traces, video, and screenshots only on failure; **secrets masked** (CI masked variables, and request headers
  such as `Authorization` / cookies stripped from traces); test accounts are short-lived and scoped to preview environments.
- CI artifact **retention**: MR reports and traces `expire_in: 7 days`; main/release reports 30 days; release evidence per audit policy.

## What would change my mind
Regulated data needed in tests → separate, access-controlled test environment; never in MR pipelines.
