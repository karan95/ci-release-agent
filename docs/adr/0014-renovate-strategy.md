# ADR-0014: Renovate strategy
- **Status:** Accepted (2026-11-30). **Amended 2026-12-01:** no auto-merge; a developer reviews and merges every Renovate MR; Renovate rebases only at night.

## Decision
- **Group** by ecosystem (e.g. `vite+vitest`, `@types/*`, lint tools); monorepo-preset groups.
- **Schedule** off-peak; `prConcurrentLimit` and `prHourlyLimit` cap the flood.
- **No auto-merge (amended 2026-12-01).** A developer from the owning team reviews every Renovate MR and merges it; it then goes
  through the merge train like any MR. Reviewers come from CODEOWNERS (`reviewersFromCodeOwners`). Majors also need approval on
  the dependency dashboard first.
- **Rebase at night only:** `rebaseWhen: behind-base-branch` + `updateNotScheduled: false` inside the off-peak schedule. Open
  Renovate MRs are rebased onto main overnight, their pipelines run on the Renovate pool, and they're green for review in the
  morning. During the day a reviewer can ask for a rebase with the checkbox in the MR description. The train re-tests the MR
  against current main at merge time anyway.
- **Separate low-priority runner pool** (`tags: [renovate]`) so dependency MRs never queue ahead of humans.
- **Affected from lockfile diff:** the planner diffs `pnpm-lock.yaml` importers to find which packages' resolved
  deps changed, instead of treating every lockfile change as global (refines ADR-0012).
- **Self-hosted** Renovate CLI on our runners, pulling through the JFrog npm proxy (ADR-0017).
- `minimumReleaseAge` (e.g. 3 days) before an update MR is opened (ADR-0018).
- Security updates bypass the schedule and the release age.

## Alternatives rejected
- One MR per dependency on the shared pool: dozens of full pipelines a week competing with engineers.
- **Auto-merge devDependency patch/minor** (the original decision, dropped 2026-12-01). In a frontend repo, devDependencies
  are the build toolchain (Vite, its plugins, bundlers and transforms), and they write the shipped bundle, so "dev-only" doesn't
  mean low risk. Several widely used npm packages were compromised in 2025. The 3-day release age catches most of these, not
  all of them. A short human review (release notes, lockfile scope, the cra plan) is the cheaper side of that trade.

## What would change my mind
Grouped MRs that fail too often and are hard to bisect → smaller groups for that ecosystem.
Review load above about 1 hour per team per week → bigger groups, or opt-in auto-merge for test-only tools (not build tools)
in the throughput profile (ADR-0025).
