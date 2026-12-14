# ADR-0025: Merge safety profiles, and automatic recovery when main goes red
- **Status:** Proposed (2026-12-01). Designed only, not built. Extends ADR-0015 (merge trains) and ADR-0023 (tier fallbacks).
  **Amended 2026-12-02:** decision 3 (recovery without a merge train) and decision 4 (proving the train path). The e2e row
  for no-train repos is built in cra 1.4.0; everything else here is still design.

## Context
ADR-0015 turned merge trains on and tuned them for throughput: up to 8 parallel cars, an opt-in `previous-car` base and
low-risk Renovate updates merging by themselves. That is right for most teams, but not for every product. For a
security-critical product, **what lands on main matters more than how fast it lands**: every commit on main must have
been tested exactly as it lands, nothing may skip the train, and a red main must be fixed without waiting for a person.

Speed still matters for one kind of change: a security fix. A strict train that makes a CVE patch wait an hour behind
feature work is not safe either. So "strict" has to mean *no bypass*, not *slow*.

Teams differ, so this is a choice made at setup, not one global policy.

## Decision 1: three merge safety profiles, chosen at setup
```yaml
# release-agent.config.yml (uses the mergeTrain / fastRevert keys SPEC-001 already reserves)
mergeStrategy: merge-train
mergeTrain:
  profile: strict            # strict | balanced (default) | throughput
fastRevert:
  mode: auto-revert          # notify | revert-mr | auto-revert   (profile default if omitted)
  retries: 1                 # re-runs of a failed main job before it counts as a real failure
```

| | **strict** (security-critical) | **balanced** (default, = ADR-0015 today) | **throughput** |
|---|---|---|---|
| Optimises for | Every main commit tested as it lands; no bypass | Safety with reasonable merge latency | Merge latency |
| Gate | Merge train on `main` **and** `release/*` | Merge train on `main` | Merged-results + fast-revert (Premium). On Free: `up-to-date` + fast-revert (ADR-0023) |
| Gate on GitLab Free (ADR-0023) | Up-to-date required on `main` and `release/*` (doctor ⛔) | Up-to-date required (doctor ⚠️) | Optional on `main`; required on `release/*` |
| Car base | `target` only: the car tests its MR plus every car ahead | `target`; `previous-car` opt-in | – |
| Batching (GitHub merge queue group size) | 1 | 1–3 | up to 5 |
| e2e in a car | Affected, full suites | Affected | Smoke |
| e2e before main **without a train** (built 1.4.0) | Affected on the MR | Affected on the MR | Smoke on the MR (explicit opt-out, doctor warns); merged-results: affected on main before staging |
| Scans in a car | Blocking: gitleaks, Xray, Sonar quality gate | gitleaks + Xray blocking; Sonar at merge | Advisory |
| Skip the train ("merge immediately") | Off. Break-glass only: 2 approvers + audit event | Maintainers, audited | Allowed |
| Max parallel cars | 4 (fewer restarts per failure) | 8 | 20 |
| Security fix lane | **Priority, not less testing.** GitHub: "jump to the top" of the queue (the car still runs). GitLab trains have no priority (OQ-25): break-glass "merge immediately" only with a fresh green merged-results pipeline against current main, 2 approvers and an audit event | Same | Same |
| Renovate merge | A developer reviews and merges (ADR-0014); 2 approvals for build-tool groups | A developer reviews and merges | A developer merges; opt-in auto-merge for test-only tools |
| Red main | Stop the line + **auto-revert** | Revert MR opened, a person merges it | Notice on open MRs |

`cra doctor` reads the profile and checks the GitLab settings match it: merge trains on, "Pipelines must succeed" on,
skip-train off for strict, the max-parallel-cars value. It reports a mismatch as ⛔ for strict and ⚠️ otherwise.
Every profile choice is written into the plan's `reasons`, so nothing changes silently.

## Decision 2: when main fails, retry once, then roll back automatically
Applies to every profile. Only the last step (who merges the revert) changes with `fastRevert.mode`.

1. **Retry.** Infrastructure failures retry automatically (GitLab `retry: when: [runner_system_failure,
   stuck_or_timeout_failure, api_failure, scheduler_failure, unknown_failure]`). Tests already retry inside the job
   (Playwright `retries: 1`). After that, `cra:main-recover` (protected, `when: on_failure`) re-runs each failed job once
   (`fastRevert.retries`). A job that passes on retry is recorded as a **flake**, not a failure: no revert.
2. **Find the change.** With a merge train every main commit is exactly one MR, so the failing pipeline's SHA names the MR.
   The planner's base for main is the **last green main SHA** (SPEC-002 R-1, built in 1.4.1), so a failure is never
   blamed on a commit whose projects were skipped.
3. **Stop the line** (strict). Every train car runs a cheap `cra:main-guard` job that **waits** (up to 30 min, then fails)
   while main is red. Cars stay on the train instead of being kicked off, and nothing new merges on top of a broken main.
4. **Roll back the code.** The cra bot creates the revert commit (GitLab API `POST /repository/commits/:sha/revert` to a
   branch) and opens a revert MR labelled `cra::revert`. Its merged-results pipeline tests revert + current main. Because
   the line is stopped, that is exactly the tree that will land, so it's as good as a car. Then it merges with
   "merge immediately" (allowed for `cra::revert` only), and the waiting cars restart on the fixed main. A FIFO train
   can't put the revert first; this is how it gets ahead without skipping a test.
   - `auto-revert`: the bot merges it when the car is green.
   - `revert-mr`: a person merges it (balanced default).
   - `notify`: only the comment and notice (throughput default).
5. **Roll back the environment, only if something shipped.** A red main publishes nothing: `publish` already needs every
   check (built, 1.3.0). If a failure comes *after* `release dev` (e.g. a post-deploy check), `cra rollback --env dev`
   restores the previous manifest automatically. **Prod is never rolled back by a main failure**: prod only changes by a
   manual promotion from a release candidate or a hotfix release branch (ADR-0027), and has its own one-click rollback.
6. **Tell people.** MR comment to the author, a "main is red" notice on open MRs, and CloudEvents
   `main.failed`, `main.reverted`, `main.recovered` (ADR-0016, ADR-0022).

**When cra does not auto-revert** (it pages the owners and keeps the line stopped instead):
- The revert doesn't apply cleanly (later commits touched the same lines).
- The failing MR is labelled `security`. Reverting a security fix would put the vulnerability back on main. Fix forward.
- The failure looks like infrastructure, not code: every failed job failed on a runner or system error, or the same jobs
  fail on the previous green SHA. Reverting would not help.
- A revert of this MR was already reverted. A person decides.

## Decision 3: recovery without a merge train (GitLab Free, or Premium without trains)
**If Premium is available, use the merge train**: it prevents "two green MRs break main together" and is the gate the
profiles above assume. Without it, the same intent is built from Free features. For a security product, the order is
**prevent, contain, recover**: a red main should be rare, harmless, and short.

1. **Prevent** (settings + built planner rule): fast-forward or semi-linear merge, "Pipelines must succeed", **squash always**
   (one MR = one commit on main, so the culprit and its revert are unambiguous), and affected e2e on every MR (built 1.4.0).
   With the up-to-date rule, two MRs can't combine untested, so most red mains come from flakes or infrastructure.
2. **Contain** (built): a red main publishes nothing; `publish` needs every check.
3. **Retry** as decision 2 step 1. A pass on retry is a flake: recorded, no revert.
4. **Find the culprit**: `GET /projects/:id/repository/commits/:sha/merge_requests`. With squash + fast-forward the
   failing main SHA is exactly one MR.
5. **Revert MR**: `cra:main-recover` (protected, `when: on_failure`, environment `cra/recover`) creates `cra/revert-<sha>`
   from main, calls `POST /projects/:id/repository/commits/:sha/revert` with `branch=cra/revert-<sha>`, and opens a
   `cra::revert` MR. Its pipeline is a normal MR pipeline on a branch that contains the latest main, so it tests exactly what lands.
6. **Merge**: `auto-revert` sets auto-merge ("merge when pipeline succeeds", Free) through the API. **On a repo with merge trains,
   use the merge-train API instead** (`POST /merge_trains/merge_requests/:iid?when_pipeline_succeeds=true`): proven in run t1,
   plain auto-merge skipped the train even with skip-train off. If main moved, the bot
   rebases (`PUT /merge_requests/:iid/rebase`) first. `revert-mr` leaves it for a person; `notify` only comments.
7. **Stop the line**: no train cars to hold, so `cra:main-guard` runs in every MR pipeline and **fails** with "main is red,
   waiting for !N" while the last main pipeline is red. "Pipelines must succeed" then blocks the merge. The fast-forward rule
   makes this hold: once the revert lands, every open MR must rebase, and the rebase re-runs the guard on a green main.
8. Same "when cra does not auto-revert" rules as decision 2.

**Effort (estimate):** retry ~0.5 day · culprit lookup ~0.5 day · revert MR ~1–2 days · auto-merge + rebase ~1 day ·
main-guard ~1 day · skip rules ~1 day · GitLab API mock + tests + evidence run ~2–3 days. **About 1–2 weeks.**
Hard parts: telling code failures from infrastructure failures, and the bot token (push + merge on main), which lives only
in `cra/recover` on protected runners and is audited like the signing key.

**Evidence plan:** on acme-ui (gitlab.com Free), merge an MR that breaks a test only on main (via a time-bombed test), then
measure: time main was red, revert MR number and pipeline, guard failures on open MRs, and main green again.

## Decision 4: prove the merge-train path once (done 2026-12-02)
Run on a GitLab Ultimate trial (docs/results, `tools/train-evidence.sh`). Run t2 (MRs !56–!63): two MRs that each pass alone
but break together; the second one's car failed typecheck and was removed, main never saw it. Cars: leaf 3.8–5.5 m, shared
6.0 m, rename 6.7 m, docs 0.8 m; up to 5 at once. Not observed: car restarts (no car was queued behind the failure).
Run t1 found two problems first: plain auto-merge skipped the train (rule above), and a cra bug let a broken main go green
(fixed in 1.4.1, SPEC-002 R-1).

## Alternatives rejected
- **Serial train (one car at a time):** what lands is just as safe as strict with 4 parallel cars, because each car still
  tests main + every car ahead. It's only slower.
- **Bypass for security fixes ("merge immediately"):** the riskiest change gets the least testing. Priority in the train instead.
- **Roll back prod when main fails:** main doesn't deploy to prod. Coupling them would turn every red main into a prod change.
- **Revert without any pipeline:** the revert would land untested. It's usually safe, but "usually" isn't the bar here.
- **A guard that fails cars while main is red:** every MR on the train gets kicked off and its author has to re-add it.

## Consequences
- Strict costs merge latency. A car runs about as long as an MR pipeline with affected e2e (acme-ui: 7.6–9.4 min for hub
  changes). 4 cars ≈ 4 merges per car-time with no failures, and each failure restarts at most 3 cars. A stopped line holds every
  merge for the time of one revert pipeline (≈ an MR pipeline, p50 4.6 min on acme-ui).
- The cra bot needs a token that can push a branch and open and merge an MR on main. That token lives only in a protected
  environment `cra/recover`; it's the most privileged token cra holds, so it's audited like the signing key.
- GitLab approval rules apply to the revert MR. For `auto-revert`, the security team must approve a policy that exempts
  `cra::revert` MRs from the bot (OQ-25). Until then, strict falls back to `revert-mr` and pages the owners.

## What would change my mind
- Auto-reverts that turn out to be wrong (the failure was infrastructure, or a fix-forward was close) more than about once
  a month → `revert-mr` becomes the strict default.
- Strict trains whose merge latency p50 passes about 30 min → add capacity to the train pool before relaxing any rule.

## Implementation sketch (when accepted)
SPEC-001: `mergeTrain.profile`, `fastRevert.mode`, `fastRevert.retries`. SPEC-002: main base = last green SHA.
SPEC-006: `retry:` on main jobs, `cra:main-recover`, `cra:main-guard`. SPEC-008: doctor checks per profile.
SPEC-009: merge latency per profile, and auto-revert count.
Decision 3 adds: SPEC-006 `cra:main-guard` in MR pipelines when the strategy isn't `merge-train`; SPEC-008 doctor checks squash
and fast-forward / semi-linear; SPEC-003 a `ScmApi` adapter (find MR by SHA, revert to branch, open / rebase / auto-merge MR)
with a mock for tests.
