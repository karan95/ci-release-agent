# ADR-0013: Local hooks for speed; CI stays authoritative
- **Status:** Accepted (2026-11-30)

## Decision
| Hook | Runs | Budget |
|---|---|---|
| pre-commit (lefthook) | Oxlint + formatter + gitleaks on **staged files** | ≤ 5 s |
| pre-push | `nx affected -t typecheck test --base=origin/main` | ≤ 60 s typical |
| editor | TS server, Vitest watch | — |

Developers get a **read-only** Cacheiro token, so local runs reuse CI results.
CI re-checks everything; with the cache that costs seconds. Hooks can be skipped (`--no-verify`). They are a convenience, never the gate.

## Alternatives rejected
Move checks out of CI entirely: unverifiable, inconsistent machines, easily bypassed.

## What would change my mind
Never. The gate stays in CI. Only the budget of what runs locally changes.
