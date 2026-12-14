# cra: Rollback

> Part of the cra lifecycle docs: [Development](development.md) · [Testing](testing.md) · [Deployment](deployment.md) · **Rollback** · [one-page HTML version](lifecycle.html)

- **Covers:** every way to undo something in or around cra: a bad app in an environment, a red main, a bad cra
  version, a bad config change, a bad cache entry or artifact.
- **Version described:** cra 1.5.0 (2026-12-04). The rollback job itself was proven on 1.3.x and 1.4.x; the 1.5.0 release route around it is unit-tested only, not yet run on a real pipeline. ✅ built · 🟡 partial · 📐 designed only.
- **Review:** each team has a checklist in §10.

## 1. Pick the right rollback

| What went wrong | Undo | Section | Status |
|---|---|---|---|
| A bad app version is live in prod (or staging, or dev) | Move the environment pointer back | §2 | ✅ |
| main is red after a merge | Revert the merge | §3 | ✅ manual · 📐 automatic (ADR-0025) |
| A new cra version breaks your pipeline | Pin the previous cra version | §4 | ✅ |
| cra has a bad release (platform side) | Ship a patch; teams pin back meanwhile | §5 | ✅ |
| A `release-agent.config.yml` change broke CI | Revert the commit | §6 | ✅ |
| Wrong results served from the remote cache | Purge the entry or turn the remote cache off | §7 | 🟡 |
| A bad artifact was published | Nothing to delete: it never moves forward, and §2 if it reached an environment | §8 | ✅ |

**Prod only changes by a person's action**: a manual promote (which the evidence gate refuses unless the full e2e passed on
staging for exactly that set) or a manual rollback. Nothing in this document changes prod
automatically, including the proposed red-main recovery.

## 2. Roll back an app in an environment ✅

An environment is a manifest that points at versions ([Deployment §4](deployment.md#4-the-model-build-once-sign-promote-by-pointer)).
A rollback moves the pointer back to a version that is already built, published and signed. **Nothing is rebuilt.**

### One click: undo the last change to prod

Every main, release candidate and `release/*` (hotfix) pipeline has a manual job **`rollback prod (undo last change)`**. Press play on the newest one.
Any pipeline works: the job reads prod's current manifest, not anything from its own pipeline.

Rollback is exempt from the evidence gate that guards `promote prod` (ADR-0027): the version already ran in prod. It is
still verified like any deploy (see below).

It moves back **every micro-frontend the latest prod change moved**, each to the version it replaced, and nothing else.
In the evidence run: prod checkout v2 → v1, with every other component left as it was.

### Targeted: one component, or an older version

Run the same job with variables (GitLab: *Run job* → variables):

| Variable | Effect |
|---|---|
| `ROLLBACK_COMPONENT=checkout` | Only `checkout`, back to its previous version |
| `ROLLBACK_COMPONENT=checkout` + `ROLLBACK_TO=20261128.37.0+9f1e2d3c` | `checkout` to that exact version |

Find versions in the environment's `manifest.json` (`components`, `previous`), in JFrog under `<component>/`, or in GitLab
*Operate → Environments → prod*.

### What happens

1. Reads `envs/prod/manifest.json`, works out the target versions.
2. **Verifies each target exactly like a deploy**: signature, provenance, protected ref, every file digest. If one check fails,
   the rollback is refused and the manifest is left unchanged.
3. Copies the files, writes manifest revision N+1 (`previous` and `lastChanged` updated, optimistic-concurrency check),
   logs a `cra.env.rolled_back` event.
4. Users get the old version on their next page load (the manifest is served `no-cache`).

The job has no dependency install, so it is seconds of work plus the wait for a runner.

### Things to know

| Situation | What to do |
|---|---|
| **Pressing one-click twice** flips back to the bad version, because `previous` holds one step only | Use `ROLLBACK_TO` for anything beyond one step |
| The bad change was to the **host shell** | One-click doesn't cover the shell. Run with `ROLLBACK_COMPONENT=shell` and `ROLLBACK_TO=<version>` |
| The last change only **added** a new micro-frontend | Nothing to go back to: the job says so. Remove it from the shell's routes and fix forward |
| Rolling back **staging or dev** | No job is generated for them. Run `cra rollback --env staging` from a job with the same credentials (snippet in §4), or promote again |
| Two people act at once | The second write sees the revision moved, re-reads and retries (3×). Nothing is lost |

## 3. main is red: roll back the code

### What already protects you ✅

- **A red main ships nothing.** `publish` needs every check job to pass, so a failing main never reaches dev, staging or prod.
- **No environment needs undoing.** On main, nothing runs after `release dev` (main has no promote jobs since 1.5.0), so a failure always happens before anything is released.

### Today: revert by hand ✅

1. Open the merged MR → **Revert** → GitLab opens a revert MR.
2. It runs a normal MR pipeline (and the merge train, if you use one). Merge it when green.
3. Tell the author. The original change comes back as a new MR with the fix.

Until main is green, every new MR is tested on top of the broken commit, so fix main first.

### Without a merge train (GitLab Free) ✅ prevention · 📐 automatic revert
Prevention is built: the MR must contain the latest main (fast-forward or semi-linear merge + "Pipelines must succeed"),
squash makes one MR one commit, and every MR runs affected e2e because nothing runs after it (cra 1.4.0). So two MRs can't
combine untested, and most red mains come from flakes or infrastructure. Recovery is the manual revert above today.
The automatic version for repos without a train is designed in ADR-0025 decision 3: find the MR by its commit, open and
auto-merge a `cra::revert` MR, and fail `cra:main-guard` in MR pipelines while main is red (about 1–2 weeks of work).
**If GitLab Premium is available, use the merge train**: it's the recommended gate.

### Proposed: automatic recovery 📐 (ADR-0025, Proposed)

[ADR-0025](adr/0025-merge-safety-profiles-and-main-recovery.md) adds this, depending on the merge safety profile a team picks at setup:

1. **Retry.** Runner and system errors retry automatically. Each failed job re-runs once. A pass on retry is recorded as a flake, and nothing is reverted.
2. **Stop the line** (strict). New train cars wait instead of merging on top of a broken main.
3. **Revert.** cra opens a `cra::revert` MR, tests it against current main, then either merges it itself (`auto-revert`, strict)
   or leaves it for a person (`revert-mr`, balanced). `notify` (throughput) only posts a notice.
4. **Environments.** Dev is rolled back only if something was released before the failure. **Prod is never touched.**

No automatic revert when: the failing MR is labelled `security` (fix forward instead), the revert conflicts, the failure looks like
infrastructure, or the MR was already reverted once. The owners are paged instead. Open question OQ-25: GitLab bot
permissions for skip-train and approvals.

## 4. Roll back cra in your repo ✅

Three levels, from smallest to largest. Each is one MR in your repo.

| Level | Change | Effect |
|---|---|---|
| **Pin back** | `fe-pipeline@1.5.0` → `@1.4.1`, and `inputs.image` to the same version | Previous cra behaviour, everything else kept |
| **Stop blocking** | `inputs: { allow-failure: true }` | cra keeps running and reporting, but can't block a merge (shadow mode) |
| **Remove** | Delete the `include:` and restore your previous `.gitlab-ci.yml` (acme-ui keeps it as `.cra-baseline.gitlab-ci.yml`) | Back to your old pipeline |

**After removing cra, environments keep serving.** Manifests and artifacts are plain files in S3 and JFrog, so prod
doesn't change. But the generated promote and rollback jobs go away with the include. Keep a break-glass job until
you've decided how you'll deploy instead:

```yaml
# Same command the generated rollback job runs. Needs release-agent.config.yml and cra-signing.pub.pem in the repo.
cra:rollback:
  image: cra-runner:1.5.0
  tags: [<your-runners>]
  rules: [{ if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH, when: manual }]
  environment: { name: prod }            # change to staging / dev as needed
  script:
    - cra rollback --env prod ${ROLLBACK_COMPONENT:+--component "$ROLLBACK_COMPONENT"} ${ROLLBACK_TO:+--to "$ROLLBACK_TO"}
```

## 5. cra has a bad release (platform team) ✅

1. **Never move or delete a tag.** Repos pinned to it keep working, and a moved tag would change their pipeline without an MR.
2. Tell the repos that already upgraded to pin back (§4). [Deployment §3](deployment.md#3-rolling-a-new-version-out) waves
   keep this list short.
3. Ship the fix as the next patch (for example `1.5.1`), through wave 0 again.
4. **Keep old runner images.** Pinning back only works if `cra-runner:<old>` can still be pulled. Don't prune the last few versions.

## 6. A config change broke CI ✅

- Revert the commit. `release-agent.config.yml` is a global file, so the MR that changes it runs **everything**. Most bad
  config is caught on that MR, before merge.
- An invalid config fails the `cra:plan` job loudly (`config error: …`, with the closest valid key suggested). It never
  falls back to skipping work.

## 7. Wrong results from the remote cache 🟡

- **MR pipelines can't write the cache** (read-only token), so only a protected main pipeline can store a bad entry.
- **Cache down** needs no action: jobs fall back to the local cache. Slower, still correct (evidence run: MR !25).
- **A bad entry:** entries are never overwritten, so purge that hash on the cache server. For a quick stop, set
  `cache.provider: none` in config. That change runs everything uncached, and you can turn it back on once the entry is purged.
- 📐 The nightly pipeline runs uncached (`verify`) so differences from main can be found. It isn't scheduled yet, and the comparison is designed only.

## 8. A bad artifact was published ✅

- **Published versions are immutable** (SPEC-004 R-1): the same version can't be uploaded twice, and nothing is deleted. A bad
  version just never gets promoted.
- If it already reached an environment → §2. Then fix forward: the next main pipeline publishes a new version. To get the fix to prod
  quickly while main holds other unreleased work, use the hotfix path ([Deployment §5](deployment.md#5-what-deploys-from-each-pipeline)):
  fix on main first, cherry-pick to `release/<x>`, and the same evidence gate applies.
- Anything **changed after signing** (a file swapped in JFrog, a wrong key, an MR-built artifact) is refused by every deploy,
  promote and rollback. Evidence: all four refused, no manifest written.

## 9. Known gaps (rollback)

| Gap | Effect | Planned fix |
|---|---|---|
| 🟡 **Rotating the signing key breaks rollback.** Verification uses one public key, so after a rotation, every older version fails verification and can't be restored | You lose rollback exactly when you rotated because of an incident | Before any rotation: a key ring (current + previous public keys), and re-sign versions that are still live |
| 🟡 `previous` holds one step; one-click toggles | A second click re-applies the bad version | Keep a short history per component; one-click walks back, never forward |
| 🟡 Host shell not covered by one-click | Shell rollbacks need the version typed in | Track the shell in `previous` and `lastChanged` like any component |
| 🟡 Rollback job only for prod | Staging and dev need a hand-written job | Generate `rollback staging` and `rollback dev` too |
| 📐 Red-main recovery is manual | A broken main blocks every merge until someone reverts | ADR-0025 (Proposed): decisions 2 (with a train) and 3 (without, ~1–2 weeks) |
| 📐 Cache purge has no cra command | Purging needs access to the cache server | `cra cache purge <hash>` on a protected job, or rely on nightly parity |
| 🟡 No rollback drill on a schedule | First real use could be during an incident | Quarterly drill on staging: promote, roll back, check the event |

## 10. Review checklist

| Team | Check |
|---|---|
| **SRE / on-call** | §1 is the runbook. §2: one-click and targeted rollback, and the "Things to know" table. §9: the key-rotation gap |
| **FE teams** | §2: you can undo a bad release yourself, one component at a time. §4: you can pin back or remove cra in one MR |
| **Security** | §2: rollbacks are verified like deploys, so an attacker can't "roll back" to a tampered build. §3: security fixes are never auto-reverted. §9: key ring before any rotation |
| **Platform / CI** | §5: never move tags, keep old images. §9: which gaps to fix before wider rollout |
| **Release managers** | §1: prod changes only by a person. §3: how a red main is handled today and under ADR-0025 |
