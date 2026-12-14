# ADR-0027: One release route, gated by signed full-e2e evidence
- **Status:** Accepted (2026-12-04, owner decision). Built in cra 1.5.0 and unit-tested. **Not yet run on a real pipeline**
  (results README, "Single release route"). Supersedes the two-route flow in ADR-0010 (amended 2026-12-04) and closes OQ-27.

## Context
ADR-0010 and the planner had two ways to reach staging and prod:
- **Daily:** main → dev → manual promote staging → manual promote prod (pointer moves, affected checks only).
- **Release branch:** `release/*` builds everything uncached → staging → full e2e → manual prod.

Nothing required prod to come from the second route, so a version could reach prod without ever running the full suite
(OQ-27). The release-branch route also rebuilt, which weakens "build once, test that exact artifact". For a security
product both are wrong: the gate in front of prod must not depend on which button someone pressed.

## Decision
**1. One route to prod** (ADR-0010: environments move by pointer, nothing is rebuilt between them):

```
every merge to main:   checks → publish → sign → verify → release dev          (stops here, affected work only)
release candidate:     promote staging → full e2e on staging (uncached) → record evidence → ▶ promote prod
```

**2. The release candidate (RC)** is a pipeline on the default branch with `CRA_CANDIDATE=1` ("Run pipeline" by a release
manager, a schedule, or the API). It builds nothing. It promotes what dev runs to staging, runs the **full** e2e suite there
with the Nx cache off, and, if every shard passes, a `record evidence` job writes a signed record per component version
(SPEC-004 R-5). The RC is a decision about a specific set of versions, not a branch.

**3. Prod requires evidence** (SPEC-005 R-10). `cra promote --to prod` refuses unless, for every pointer, a signed `e2e-full`
record exists, passes, and its `composition` equals the full set being promoted. Prod gets the whole tested set, never a subset.
If staging changed after the test, the promote is refused (`composition-mismatch`). The promote job is manual, runs in the
protected `prod` environment, and separation of duties (approver ≠ author, ADR-0010) applies on top.
Rollback is exempt: it moves to a version that already ran in prod (still signature- and provenance-checked).

**4. Hotfix** is the same gate on a shorter path. It exists because main may already hold unreleased work:
1. Fix on **main first** (hotfix MR, normal gates); then cherry-pick to `release/<x>`, cut from the commit that is in prod
   (its `gitSha` is in the artifact metadata). Fixing the release branch only would reintroduce the bug on the next RC.
2. The cherry-pick is a **hotfix MR into `release/<x>`**: affected checks, preview and affected e2e (ADR-0015 matrix).
3. After merge, the `release/*` pipeline builds **everything, uncached**, publishes, signs, releases to staging,
   runs the full e2e, records evidence and offers the manual `promote prod`. Same evidence gate, same approvers.
4. Hotfix pipelines are the only builds on a release branch. `release/*` is not a way to ship normal work.

**5. Nightly** stays what it was: full uncached rebuild and full e2e against dev. It is a health check for cache honesty
and for what main's affected-only runs may have missed. It is not a path to prod. (Designed, not built: compare the nightly
build's file digests with the published artifact's to detect cache poisoning.)

**6. No evidence, no prod.** With no e2e project, or `e2e` disabled, no evidence can exist, so the planner emits no
`promote prod` job and says why (ADR-0012). `cra doctor` reports it.

## Design options kept, not built
- **A. Evidence on every merge:** staging and full e2e automatically after each main merge. Right when full e2e is cheap
  (minutes). Here a full run is long enough that doing it per merge would queue the runners (ADR-0026).
- **B. Scheduled RC:** run the RC pipeline nightly or at a fixed time. This already works: it is the same pipeline with a schedule.
- **C. Ring or canary rollout:** prod in rings (internal, 5%, 25%, all) with health gates and automatic rollback. IDP scope (ADR-0016).
- **D. Release branch for every release:** the old second route. Kept as a fallback for products with long-lived supported
  versions; it needs an explicit decision per repo, not a default.
- **E. Evidence for more gates:** scans (Xray), SBOM, approvals recorded in the same signed record (SPEC-004 R-5 is additive).

## Alternatives rejected
- **Keep two routes and document them:** the gap in OQ-27 stays.
- **Require the release branch for prod, build there:** rebuilds what was tested; a different artifact reaches prod.
- **Run the e2e inside the manual promote job:** that job holds environment write credentials, and e2e runs repo code
  and dependencies. A job that runs repo code must not hold deploy keys (ADR-0021).
- **Make `promote staging` a manual job and the e2e depend on it:** GitLab skips jobs that need an unrun manual job.

## Consequences
- Main pipelines no longer have promote jobs; "promote" lives in the RC and hotfix pipelines.
- Every prod release costs one full e2e run on staging, once per RC. Measured full-suite times are in the results README.
- Releasing becomes an explicit act (run the RC), which is what an audit wants to see: who, when, which set, which result.
- Two concurrent RCs can collide on staging. The evidence job records the revision `promote staging` wrote and refuses
  if staging moved (SPEC-005 R-11). Serialise RCs with a protected-environment rule or a human convention.

## What would change my mind
- Full e2e takes < 5 min at scale → option A (evidence on every merge), and the RC step disappears.
- A regulated customer needs several supported versions in parallel → option D for that repo.
- Teams cut RCs so rarely that dev and prod drift far apart → schedule the RC (option B) and alert on age.
