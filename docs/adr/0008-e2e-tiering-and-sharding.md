# ADR-0008: E2E tiering, sharding, and safety nets
- **Status:** Accepted (2026-11-30)

## Decision
| Context | Playwright scope (config `e2e.*`) |
|---|---|
| MR (default `risk-based`) | `@smoke` for affected apps; **full e2e for affected apps** when the MR is high-risk (below) |
| MR on demand | Manual job **"Run full e2e"** (non-blocking) |
| Merge train | All e2e for affected apps, sharded, blocking |
| main | No e2e (the train already tested this exact tree, ADR-0015) |
| Release candidate (on staging), hotfix release branch, nightly | Full suite, all apps. The first two record signed evidence that gates prod (ADR-0027) |

**High-risk MR** (any of): touches a project with ≥ N dependents (default 10, e.g. `design-tokens`), touches paths listed in
`e2e.riskPaths`, has the label `e2e::full`, or is a hotfix.

- Browsers baked into the image. `retries: 1` in CI. Pass-on-retry = **flake**: reported and quarantined (SPEC-009).
- Trace and video on failure only.

## Safety nets (when tests start failing)
| Situation | Response |
|---|---|
| Flaky shard | Retry that shard only; flake recorded and quarantined with owner and expiry |
| Regression caught on the merge train | MR removed from the train; main stays green; MR author notified with the failing test |
| Train e2e failure rate > 5% over 7 days | Alert. Raise the MR tier: `e2e.mr: affected`. One config commit, no code change ("kill switch") |
| Regression reached main (nightly full run) | Revert, or quarantine with owner. `cra report` shows the suspect commit range |

## Why not all e2e on the merge train
With several MRs per train, failures compound: at a 10% per-MR failure rate, a train of 10 has ≈ 65% chance (1 − 0.9¹⁰)
that something fails. Each failure removes that MR and restarts the pipelines behind it. With about 20 engineers
merging at once that thrashes the train. MR smoke tests catch most failures **before** the train. Fail-fast lane order and a capped train runner pool limit the damage (ADR-0015).

## Alternatives rejected
- Full e2e on every MR: the biggest cost and the main source of flakes.
- All e2e only on the train: train thrash (above).

## What would change my mind
Train failure rate stays > 5% even with `affected` → make `affected` the default MR tier and buy capacity (ADR-0019).
