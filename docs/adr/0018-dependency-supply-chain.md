# ADR-0018: Dependency supply chain
- **Status:** Accepted (2026-11-30)

## Context
npm supply-chain attacks are routine. Nx itself had malicious versions published to npm in August 2025, which stole
credentials from developer machines and CI. A security review will ask about it.

## Decision
1. **Single registry:** `.npmrc` points at the JFrog npm remote repo (proxy and cache of npmjs). Internal scopes
   (`@acme/*`) resolve **only** from the internal repo, which prevents dependency confusion.
2. **Minimum release age:** new upstream versions are not installable for N days (pnpm `minimumReleaseAge`;
   Renovate `minimumReleaseAge`; JFrog Curation where licensed). Security fixes can be allow-listed.
3. **No install scripts by default:** explicit allow-list (pnpm 11 `allowBuilds`; pnpm 10 `onlyBuiltDependencies`). pnpm blocks lifecycle scripts by default and pnpm 11 fails the install when one is pending.
4. **Frozen lockfile** in CI (`--frozen-lockfile`); lockfile changes need CODEOWNERS review.
5. **Pinned toolchain:** `packageManager` field (corepack), `.nvmrc` / `engines`. Versions are part of the cache hash (ADR-0003).
6. **Scanning:** Xray on lockfile changes + nightly (ADR-0009), including licence policy.
7. **Renovate** self-hosted, grouped, with `minimumReleaseAge` (ADR-0014).
8. **CI token hygiene:** short-lived OIDC tokens; MR jobs have no publish/write tokens (SPEC-006 R-6), so a malicious
   dependency running in an MR job has little to steal.

## What would change my mind
If minimum release age blocks urgent fixes too often → shorten it for patch versions of allow-listed packages.
