# ADR-0006: Fast toolchain (Oxlint + Oxfmt), adopted only on measured gain
- **Status:** Accepted (2026-11-30)

## Context
Most target repos already use **ESLint + Prettier**. Changing tools must not reformat the repo or break 12 teams' open MRs (SPEC-008).

## Decision
| Task | Tool | Note |
|---|---|---|
| Lint | **Oxlint** | Whole repo in seconds, so no affected logic. Migrated with `@oxlint/migrate`; `eslint-plugin-oxlint` turns off overlapping ESLint rules |
| Format | **Oxfmt**, exact version pinned (OQ-03) | Passes 100% of Prettier's JS/TS conformance tests, so **almost no reformat diff**. `oxfmt --migrate prettier`. Fallback: Prettier via `targets.format` |
| Small ESLint pass (`boundaries`) | ESLint with only the rules Oxlint can't run | See below. Cached by Nx, affected-only |
| Typecheck | `tsc -b` project references; **tsgo** optional (OQ-04) | Measured before adopting |
| Build | Vite (Rolldown-based if available) | |
| Test | Vitest, `--pool=threads`, sharded | |

**What the small ESLint pass keeps**
- `@nx/enforce-module-boundaries`. Tags: `type:app|lib|util`, `scope:<team>`, `access:restricted` (e.g. auth/crypto libs importable
  only by allowed scopes). Running it as an Oxlint JS plugin is an option to try, not the default (unverified).
- **Security rules Oxlint lacks** (unsafe HTML sinks such as `innerHTML` / `dangerouslySetInnerHTML`, `eval`-like calls), OQ-22.
- **typescript-eslint type-aware rules** while the repo is on TS 5.x (Oxlint type-aware linting needs TS 7 / tsgo).

**Why Oxfmt over Biome:** Biome's output differs from Prettier's, so switching means a whole-repo reformat that conflicts
with every open MR. Oxfmt keeps Prettier's output, so the switch is close to a no-op diff.

## Risks
| Risk | Mitigation |
|---|---|
| Oxfmt is beta, not 1.0 | Pin the exact version; Prettier stays as fallback via config |
| No Prettier plugin support (Tailwind and import sorting are built in; others aren't) | `cra doctor` lists Prettier plugins in use; teams with unsupported plugins stay on Prettier for now |
| Prettier `overrides` don't migrate automatically | Migration checklist item (SPEC-008) |
| Oxfmt's default print width is 100 vs Prettier's 80 | `--migrate prettier` writes 80 when the Prettier config doesn't set it; `cra doctor` checks |
| Oxfmt sorts `package.json` keys by default; Prettier doesn't (**found on acme-ui: 27 of 252 files differed, all package.json; every TS/JS/JSON/MD file matched**) | Set `sortPackageJson: false` for Prettier parity; `cra doctor` checks it |
| Oxlint rule gaps for rules teams rely on | Keep them in the small ESLint pass |

Each swap must show a measured improvement on `acme-ui`. The framework works with the stock tools too (CON-01).

## Alternatives rejected
- **Biome (format):** fast, but a whole-repo reformat.
- **Keep ESLint + Prettier everywhere:** correct but slow. They stay available for teams mid-migration.

## What would change my mind
Oxfmt output differs from Prettier on a real repo by more than a handful of files → stay on Prettier until Oxfmt 1.0.
