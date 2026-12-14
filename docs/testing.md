# cra: Testing

> Part of the cra lifecycle docs: [Development](development.md) · **Testing** · [Deployment](deployment.md) · [Rollback](rollback.md) · [one-page HTML version](lifecycle.html)

- **Covers:** (A) how cra itself is tested before a release, and (B) what cra tests in a team's repo, and when.
- **Version described:** cra 1.5.0 (2026-12-04). The evidence runs in §4 were done on 1.3.2 and 1.4.x. The 1.5.0 single release route is unit-tested (67 tests) but **not yet run on a real GitLab pipeline**. ✅ built · 🟡 partial · 📐 designed only.
- **Review:** each team has a checklist in §9.

## Part A: testing cra itself

### 1. Four levels

| Level | What it proves | How to run | Time | Status |
|---|---|---|---|---|
| **Unit** | Planner, emitter, release flow and MR report give the right output for a given input | `pnpm test` | < 1 s | ✅ 39 tests, 4 files |
| **Types** | Strict TypeScript, erasable syntax only | `pnpm typecheck` | ~5 s | ✅ |
| **Local stack** | Real clients work against the mocks: real Nx ↔ mock-cacheiro, S3 → edge → shell → MFE, publish → sign → release | `docker compose up -d`, then the commands in [Development §4](development.md#4-the-inner-loop) | Minutes | ✅ manual |
| **Real GitLab** | The emitted YAML runs on GitLab with a real runner: MR replay, evidence runs, metrics | `tools/replay-mrs.ts`, `tools/evidence-runs.sh`, `tools/report.ts` against acme-ui | 10–60 min | ✅ manual |

The real-GitLab level is not optional for emitter or template changes. Two of our worst bugs passed every unit test and
only failed on GitLab:
- Child pipelines started from an MR came out empty, because jobs without `rules:` get the legacy `only: [branches, tags]`.
- `$[[ inputs.x ]]` inside a YAML flow list broke parsing.

### 2. What the unit tests cover

Test names start with the acceptance criterion they prove, so a spec can be traced to its tests with one `grep`.

| File | Tests | Covers |
|---|---|---|
| `planner.test.ts` | 34 | SPEC-002 AC-1…AC-19: leaf, hub, lockfile, Renovate, docs-only, graph error → full, release, determinism, kill switch. Main → publish → sign → release dev, and stops (no promote jobs). Release candidate → promote staging → full e2e → record evidence → manual promote prod, builds nothing. Hotfix release branch → full uncached → staging → e2e → evidence → manual prod. No e2e project → no prod job. Nightly. MRs never publish. SPEC-001 AC-1…AC-5: defaults, literal token rejected, closest-key hint, SaaS host rejected |
| `emit-gitlab.test.ts` | 10 | Every job has explicit `rules`. MRs get only the read-only cache token and a pull-only pnpm cache. Sign and publish run in scoped environments, and every job that runs repo code fails closed if it can see the signing key. Cache probe and fallback. Stop on first failure. Telemetry off |
| `release.test.ts` | 14 | Published versions are immutable. Promote copies pointers and rebuilds nothing. **Prod promote is refused without signed e2e-full evidence for the whole set (`no-evidence`, `composition-mismatch`, tampered evidence); rollback needs none** (SPEC-005 AC-7…AC-10, SPEC-004 AC-6). Rollback moves only the chosen component, and one-click rollback undoes only the last change. **Tampered, unsigned, wrong-key and unprotected-ref artifacts are refused, and the manifest doesn't change** |
| `context.test.ts` | 7 | Which commit a pipeline compares with, and which context it is (MR, main, release, candidate, nightly) |
| `notify.test.ts` | 2 | A test that failed and then passed on retry is reported as a flake |

The release tests use in-memory fakes of the same `ArtifactStore` and `S3Client` interfaces the real adapters implement.

### 3. What to test for each kind of change

| Change | Minimum before merge | Before a release tag |
|---|---|---|
| Planner (`planner.ts`, `context.ts`) | Unit test named after the AC. Diff `plan.json` for 3 sample changes: leaf, hub, lockfile | MR replay: p50 and p90 not worse than [the last results](results/README.md) |
| Emitter or template | Unit test + **one real pipeline on acme-ui** for each context you touched | MR + main + release-candidate (+ hotfix release-branch) pipelines all green |
| Release flow (`release.ts`, adapters) | Unit tests, including the refusal cases (tamper, missing or mismatched evidence) | Local publish → sign → release → promote → rollback, then one tamper attempt (must be refused) |
| Config schema | `SPEC-001/AC-n` test, plus one invalid-config test | `cra doctor` on acme-ui |
| Mock | A real client against it (Nx, AWS CLI, curl for the JFrog REST subset) | Same pipeline green against the mock and, where you can reach it, the real service |
| Runner image | `docker run cra-runner:<v> cra --help`; Playwright version = `@playwright/test` in acme-ui | One full acme-ui main pipeline on the new image |

### 4. Evidence runs (last run on 1.3.2; the release-route rows are history)

[tools/evidence-runs.sh](../tools/evidence-runs.sh) replays the risky situations on GitLab and writes
[results/evidence.txt](results/evidence.txt). Re-run it before any minor or major release.

| Situation | Expected | 1.3.2 result |
|---|---|---|
| Cache server down | Slower, still green (local cache fallback) | MR !25 green in 3.2 min |
| A job fails | Other jobs cancelled, MR comment still posted | MR !26: e2e shards cancelled, comment posted, 2.8 min |
| Flaky e2e test | Pass, with the flake named | MR !27: "✅ Passed, with flaky tests" |
| Release branch (history: the second release route of the 1.4.x design, superseded in 1.5.0) | Full uncached build → staging → full e2e → manual prod | `release/1.1` 9.2 min, promoted to prod |
| Release candidate and evidence gate (1.5.0) | Promote staging → full e2e → signed evidence → manual prod; refused without evidence | **Not yet run on a real pipeline.** Unit-tested only |
| Rollback | One click, only the changed component moves | prod checkout v2 → v1 |
| Tampered artifact | Refused, no manifest change | Refused (all four refusal cases) |

Performance: `node tools/report.ts --ids <pipeline ids>` gives wall-time p50 and p90 with queue time included (CON-02).
The current numbers are 4.6 min p50 and 8.4 min p90 on the 20-MR typical mix, against 37.8 min p50 before.

## Part B: what cra tests in your repo

### 5. What runs for each kind of pipeline

The planner picks the jobs. "Affected" means the changed projects plus everything that depends on them (from the Nx graph).

| Pipeline | Lint + format + boundaries, secrets | Typecheck, unit tests | Build | e2e | Cache |
|---|---|---|---|---|---|
| **MR** | ✅ always | Affected | Affected apps + preview | **With a merge train: smoke**, raised to **affected** when a changed project has ≥ 10 dependents, a file matches `e2e.riskPaths`, the MR has the `e2e::full` label, or the e2e tests themselves changed; full e2e offered as a manual job. **Without a train (GitLab Free): affected** on every MR, because the MR is the last gate (1.4.0) | Read only |
| **Renovate MR** | ✅ | Affected from the graph (a lockfile change alone doesn't force full) | Affected | Smoke with a train · affected without | Read only |
| **Hotfix MR** (into `release/<x>`) | ✅ | Affected | Affected + preview | Affected | Read only |
| **Docs-only MR** | ✅ | – | – | – | Read only |
| **Merge-train car** 🟡 | ✅ | Affected | Affected | Affected (config `e2e.mergeTrain`) | Read only |
| **main** | ✅ | Affected since the last green main commit (1.4.1) | Affected → publish → sign → dev. Stops at dev | None: the train, or without a train the up-to-date MR, already tested this exact tree. With `merged-results`: affected, against dev | **Writes** |
| **Release candidate** (`CRA_CANDIDATE=1` on the default branch) | – | – | Nothing (promotes what dev runs) | **Full**, against staging, Nx cache off, sharded. Then signed evidence for prod | None |
| **release/\*** (hotfix, after merge) | ✅ | **Everything** | Everything, uncached | **Full**, against staging, then evidence | None |
| **Nightly** 📐 | ✅ | Everything | Everything | Full, against dev | Verify |

Anything unclear (graph error, base commit missing, a global file changed, `ci::full` label) → everything runs (ADR-0012).
The reason is written in `plan.json` and in the MR comment.

### 6. How tests run

| Topic | How |
|---|---|
| Parallel work | Typecheck and unit tests split into up to 4 shards, app builds into 3, e2e into 3 (`parallelism.*.maxShards`). See [architecture §6](architecture.html#parallel) |
| Fail fast | The first failing job cancels the rest of the child pipeline (`auto_cancel: on_job_failure: all`). The MR comment still names the first failure |
| Flaky tests | Playwright retries a failed test once. A pass on retry is reported as **"passed, with flaky tests"** and the test is named, so it can't hide |
| Results | JUnit reports from Vitest and Playwright show in the MR test tab. Playwright `test-results/` (traces, if your config keeps them on failure) are kept for 7 days |
| e2e target | MR → its own composed preview (rebuilt apps + every other app from dev). release candidate and hotfix release → staging. Nightly → dev |
| Changed tests | If only an e2e suite changed, that suite runs in full against dev, with no app rebuilt |
| Local checks | lefthook: lint, format and gitleaks on staged files before commit (≤ 5 s); affected typecheck + unit tests before push (≤ 60 s). CI still re-checks everything (ADR-0013) |

### 7. Adopting without risk

New teams start in **shadow mode**: `inputs.allow-failure: true` means cra runs next to your existing pipeline and can't
block a merge. Compare both for a week, then make it blocking. Steps are in the [migration guide](migration-guide.md).

### 8. Known gaps (testing)

| Gap | Effect | Planned fix |
|---|---|---|
| 🟡 No CI for cra itself | Part A levels run by hand before a tag | See [Development §8](development.md#8-known-gaps-development) |
| 📐 No shared adapter contract suite (SPEC-003 AC-1) | A real adapter could drift from its mock | One suite run against mock and real backend |
| 🟡 A big e2e suite can't be split: the e2e shard unit is a whole e2e project | A 40-min MFE suite stays 40 min on one runner | Split by test file (Playwright `--shard`). See [architecture §7](architecture.html#mfe) |
| 📐 Nightly isn't scheduled; it is a cache-honesty check, not a path to prod. Comparing its file digests with the published artifact is designed only | A bad cache entry isn't caught automatically | Pipeline schedule + compare nightly (uncached) with main (cached) |
| 📐 No retry of failed main jobs before red | One flake can turn main red | ADR-0025 (Proposed): retry once, then recover. See [Rollback §3](rollback.md#3-main-is-red-roll-back-the-code) |
| ✅ ~~main's base is the previous push~~ | Proven harmful in the merge-train run: cancelled main pipelines let a broken main go green and publish to dev | **Fixed in 1.4.1**: last green main commit via the API (`CI_JOB_TOKEN`), full plan if unknown |
| 🟡 Renovate can bump `@playwright/test` without the image's browsers | e2e fails with a browser mismatch | Group Playwright with the image version in Renovate |

### 9. Review checklist

| Team | Check |
|---|---|
| **Platform / CI** | §3: the minimum before merge is enough for a component many repos depend on. §8: which gaps block wider rollout |
| **FE teams** | §5: with a merge train, is smoke e2e on MRs enough for your app? If not, set `e2e.mr: affected` or add `e2e.riskPaths`. Without a train, MRs already run affected e2e. Tag one fast test per app `@smoke` |
| **QA** | §6 flake handling: a flake is reported, never silently retried away. §8: big suites need split-by-file before the 10-min target holds for you |
| **Security** | §2: refusal cases are unit-tested. §5: MRs only read the cache, and gitleaks runs on every pipeline |
| **SRE** | §4: cache outage = slower, not red. Re-run the evidence runs after any runner or storage change |
