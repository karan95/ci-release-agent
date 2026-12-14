---
id: SPEC-008
title: Migration stages and cra doctor
status: Approved
implements: [REQ-X07, REQ-X08, NFR-N07]
depends_on: [SPEC-001, SPEC-006]
---
# SPEC-008: Migration stages and `cra doctor`

## 1. Principles (non-disruption)
1. **Opt-in and additive:** one `include:` + one config file. Rollback = remove the include.
2. **Shadow first:** the new pipeline runs non-blocking next to the existing one. On MRs: cache read-only, nothing published.
   On main (revised 2026-12-01): cache writes and dev publishing, into cra's own storage only (principle 7), so shadow timings
   and previews are realistic instead of cold.
3. **Release branches untouched:** existing release branches keep the old pipeline. Only branches cut after cutover switch.
4. **No change to artifact names, versions, or downstream consumers** without a dual-publish period.
5. **Never migrate during a freeze or release window.** Each team picks its own cutover date.
6. **Prod access last** (revised 2026-12-01; was "cache write access last"). In shadow, only protected main writes the
   cache, and only cra's own pipeline reads it. Staging and prod promotion, merge-train settings and removing old jobs come
   after parity is proven.
7. **Isolated storage** (designed 2026-12-01): cra gets its **own JFrog repo** (e.g. `fe-cra-local`) and **own buckets**
   (e.g. `cra-previews`, `cra-envs`). Both pipelines run during shadow, so cra never adds load to, or collides with, the legacy
   repo and buckets. Consumers of the old artifacts switch at stage 5, or the team publishes both ways for a while (principle 4).
8. **Separate runner tag in stages 1–2**, so the shadow pipeline never queues the existing pipeline's jobs.

## 2. Stages and exit criteria
| Stage | Change | Exit criteria |
|---|---|---|
| 0 Assess | `cra doctor` | No blocking findings |
| 1 Shadow | `mode: shadow`; main writes the cache and publishes dev into cra storage | 2 weeks; pass/fail parity with the old pipeline ≥ 99%; no missed failures |
| 2 Advisory | New results visible in MR, old one still the gate | p50 and flake targets met |
| 3 Gating (MR) | New pipeline gates MRs; old one becomes manual | 1 week, no escaped defects to main |
| 4 Main + train | Merge safety profile: merge trains + merged results (Premium) or up-to-date (Free, ADR-0023); main releases to dev only, staging comes with the release candidate (ADR-0027) | Nightly parity clean 1 week; train restarts < 20%; merge latency p50 within NFR-N08 |
| 5 Release | First release candidate on the new pipeline (a hotfix `release/*` branch cut later also uses it) | One full release candidate with evidence + one rollback drill |
| 6 Clean-up | Remove the old pipeline | — |

### 2.1 Storage upkeep (platform, designed 2026-12-01)
- **Preview bucket:** an object lifecycle rule expires previews after 7 days. GitLab's `auto_stop_in` only stops the
  environment; no job deletes the files.
- **JFrog retention:** keep every version referenced by any environment manifest (current or `previous`), plus the last
  30 days. Never delete a version that a rollback could target. A scheduled `cra` retention job is designed, not built.

## 3. `cra doctor` checks (blocking ⛔ / warning ⚠️)
⛔ supported package manager + lockfile present · ⛔ graph provider detects projects · ⛔ required targets exist or are mapped ·
⛔ `nx affected` works with CI clone depth · ⚠️ targets are cacheable (outputs declared) · ⚠️ apps have `outputDir` ·
⚠️ e2e has `@smoke` tags · ⚠️ CODEOWNERS covers projects · ⚠️ no stage-name clash with the existing pipeline ·
⚠️ runner tags exist · ⚠️ Renovate config present · ⚠️ estimated runner-minutes vs current ·
⛔ no Nx Cloud id/token in `nx.json`, no SaaS cache URL (ADR-0017) · ⛔ `.npmrc` registry is the internal registry · ⚠️ internal scopes mapped to the internal registry only ·
⚠️ `packageManager` and Node version pinned · ⚠️ `onlyBuiltDependencies` set · ⚠️ module-boundary tags present on all projects.
⛔ CI component include pinned to a version (not `@main`) · ⚠️ CODEOWNERS covers CI files, lockfile, `.npmrc`, `nx.json` ·
⚠️ `gitlab.tier` matches the instance; lists active fallbacks (ADR-0023) · ⚠️ signing key ref resolvable · ⚠️ prod environment protected with approvers ·
⚠️ runner tags `mr`/`train` are not on the protected pool · ⚠️ artifact retention set.
⚠️ Prettier plugins in use that Oxfmt doesn't support · ⚠️ Prettier `overrides` present (manual migration) · ⚠️ `printWidth` set explicitly · ⚠️ Oxfmt `sortPackageJson: false` (Prettier parity) · ⛔ boundaries lint builds the Nx graph first (the rule silently skips otherwise) ·
ℹ️ Nx workspace style detected (package-based / integrated).
⚠️ repo has no `workflow:` block and runs tag or branch pipelines (until SPEC-006 R-18 ships) · ⚠️ `artifacts.repo` or the
buckets equal the legacy ones in stages 1–4 · ⚠️ cra runner tag equals the existing pipeline's tag in stages 1–2 *(designed 2026-12-01)*.
Output: Markdown report + exit code (non-zero only on ⛔).

## 4. Migration guide deliverable (`docs/migration-guide.md`, written in phase 9)
Overview · readiness checklist · per-stage steps · config reference · rollback · troubleshooting
("job skipped?", "cache miss?", "affected wrong?") · FAQ · RACI · support contact.

The guide MUST include these sections:

**Linter and formatter migration (ESLint + Prettier → Oxlint + Oxfmt), three steps, each separately reversible**
1. Add Oxlint next to ESLint (`@oxlint/migrate`; `eslint-plugin-oxlint` turns off overlapping ESLint rules). Both run; nothing is reformatted.
2. Shrink ESLint to the small pass (boundaries, security, type-aware on TS 5.x). Compare findings for a week.
3. Switch Prettier → Oxfmt (`oxfmt --migrate prettier`) in a **quiet window** (not during a release or freeze). If any files
   change, land them in **one** reformat commit and add its SHA to `.git-blame-ignore-revs`. Teams with unsupported Prettier
   plugins skip this step.

**Nx workspace style**
- Package-based (default, recommended) and integrated repos both work with no changes: affected detection works with both.
- Moving from integrated to package-based is **optional and never required to adopt**. If a team chooses it: move one library
  at a time (add `package.json` + `workspace:*` deps, drop its tsconfig path alias), with affected-only CI keeping each step small.
- Repos on plain pnpm workspaces or Turborepo use the matching `graph.provider` and need no Nx at all.

## 5. Acceptance criteria
- **AC-1** Given `acme-ui` with the baseline pipeline, when stage 1 is applied, then the baseline jobs are unchanged (diff of job list = only `cra-shadow:` additions).
- **AC-2** Given a repo with no lockfile, then `cra doctor` exits non-zero with a ⛔ finding.
- **AC-5** Given `nx.json` with `nxCloudId`, then `cra doctor` reports ⛔ with the fix.
- **AC-3** Given removal of the `include:`, then the pipeline equals the pre-migration pipeline.
- **AC-4** Given the guide, then a dry run on a second sample repo (single-app, non-Nx) completes stages 0–3.

## Change log
| Date | Change |
|---|---|
| 2026-11-30 | Draft |
| 2026-11-30 | Approved (owner) |
| 2026-12-01 | Shadow main writes cache + publishes dev into cra-only storage; principle 6 → prod access last; principles 7 (isolated storage) and 8 (separate runner tag); storage upkeep; stage 4 tier-aware; new doctor checks. Designed, not built |
| 2026-12-04 | Stages 4 and 5 reworded: main stops at dev, staging and prod come from the release candidate; release branches are hotfix-only (ADR-0027) |
