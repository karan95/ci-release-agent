# Migration guide: onboarding a repo to ci-release-agent

**For:** front-end team leads and engineers who own a repo's CI.
**Hands-on time:** about 2 hours for your repo, after the platform team has done its one-time setup.
**Calendar time:** 4–6 weeks, mostly waiting while the new pipeline runs alongside the old one.
**Promise:** adopting it never blocks your work, your open MRs or your releases. You can undo every step by reverting one commit.
**New to cra? Start here:** [how-cra-works.html](how-cra-works.html) is a visual, end-to-end tour: architecture, how the planner decides, an example repo, before vs after, cache, branches and release.
Platform team or reviewer? [architecture.html](architecture.html) covers the internals: parts and credentials, plugins, parallelism, integrations, nightly + Renovate, gaps.
**HTML version:** [migration-guide.html](migration-guide.html) has the same content plus checklists that remember your progress.

---

## 0. What you get
- MR pipelines that run only what your change affects, in parallel, from a shared cache. Measured as pipeline created → finished, queue time included.
- One MR comment that says what ran, what failed first and why. Flaky tests are listed by name, never hidden.
- Each build happens once. It is signed, and the same artifact moves dev → staging → prod. Dev follows every merge to main. Staging and prod follow only a **release candidate** that ran the full e2e suite and recorded signed evidence. Rollback is one click.
- Secure defaults: no SaaS, no telemetry, a read-only cache for MRs, and signed artifacts that are checked before every promotion.

**Reference migration:** `acme-ui` (49 projects) went from **37.8 → 4.6 min p50** and **38.6 → 8.4 min p90**. Time to first failure dropped from 18.4 to 0.9 min. The numbers and evidence runs are in [results/README.md](results/README.md).

## 1. Can my repo onboard today?

| Area | Supported now | Not yet (designed only) |
|---|---|---|
| CI system | GitLab CI with self-hosted runners | GitHub Actions emitter |
| Package manager | **pnpm** (workspaces, committed `pnpm-lock.yaml`) | npm, yarn: the config accepts them, but the pipeline installs with pnpm |
| Monorepo graph | **Nx**, package-based (default) or integrated | Turborepo, plain pnpm workspaces, single-app repos |
| Test and build tools | Anything that runs as an Nx target. Map the names in config. Built on Vite, Vitest, Playwright and TypeScript 6 | – |
| App shape | Micro-frontends with a host shell (composed preview) and plain apps | – |
| GitLab tier | Ultimate and Premium. On Free, the core pipeline works | Free-tier fallbacks for merge trains, approvals and scan policies |
| Scanners | gitleaks secrets lane | SonarQube, Xray and Snyk side lanes |

**Versions:** Vite, Vitest, TypeScript, ESLint and Nx run at **whatever version your repo installs**. cra doesn't pin them.
Only two things come from the runner image, Node and the Playwright browsers. §15 covers what to do when yours differ.

**Hard constraints** (check them before you start):
1. **Playwright matches the image exactly.** Browser binaries are tied to the version. Today's image: Playwright 1.65.1. Otherwise see §15.
2. **Node major version matches the image.** Otherwise see §15.
3. **The lockfile is committed**, and `pnpm install --frozen-lockfile` passes on a clean clone.
4. **No Nx Cloud.** Remove `nxCloudId` or the access token from `nx.json`. Builds must not leave the network.
5. **Every dependency is reachable through the internal registry.** CI has no internet access.
6. **Tool-to-tool limits inside your repo still apply.** They come from your tools, not from cra. For example, TypeScript 7 needs Nx and typescript-eslint versions that support it.

If your repo uses Turborepo, npm or yarn, or has no monorepo tool at all, it isn't ready yet. §15 shows how that support would be added on request.

## 2. Who does what, once versus per repo

**Platform team, once per organisation** (already done for the demo):

| Piece | Notes |
|---|---|
| Self-hosted runners with a tag | Allow ~1 GB RAM per concurrent job, set `request_concurrency = 4`, and give Renovate its own pool. **During stages 1–2, cra gets its own tag**, so it never queues your existing jobs |
| `cra-runner` image in the internal registry | Pinned version, with Playwright, pnpm and cra pre-installed |
| Cacheiro (Nx remote cache) | One read-only and one read-write token per repo |
| JFrog generic repo **for cra only** (e.g. `fe-cra-local`) | Not your existing repo: both pipelines run during shadow, so cra must not add load to it or collide with its artifact names. One read-only and one publish token per repo. Retention keeps every version an environment points at, plus 30 days (designed) |
| Object storage and edge, **cra-only buckets** (e.g. `cra-previews`, `cra-envs`) | Hold previews and the dev, staging and prod environments. A lifecycle rule expires previews after 7 days: GitLab stops the preview environment, but nothing deletes the files |
| Internal npm proxy | Internal scopes resolve only internally |
| Signing key pair | Per org or per repo. The private key lives in a protected variable or KMS |
| Published `fe-pipeline` component | Each tagged version is immutable. Teams pin one |

**Your team, per repo:** everything in §3 onwards.

## 3. Stages

| Stage | You do | Move on when | Undo |
|---|---|---|---|
| **0 Assess** | Run `cra doctor` and fix the ⛔ items | No ⛔ left | – |
| **1 Shadow** | Add the include with `allow-failure: true`. Add the cache write token and the JFrog/signing variables for **cra's own** repo and buckets, so main warms the cache and publishes dev (§6.5) | 2 weeks have passed, results match the old pipeline ≥ 99%, and no failure was missed | Revert the include commit |
| **2 Advisory** | Engineers read the new MR comment; the old pipeline is still the gate | p50 and flake rate meet target | Revert |
| **3 Gating (MR)** | Set `allow-failure: false` and make the old MR jobs `when: manual` | 1 week with nothing broken on main | Set `allow-failure: true` again |
| **4 main + train** | Pick a merge safety profile (§6.4). Premium: turn on merged results and merge trains. Free: merge method fast-forward + "Pipelines must succeed" | Nightly parity is clean for 1 week and train restarts are < 20% | Turn the train or fast-forward setting off |
| **5 Release** | Start the first release candidate on the new pipeline (a pipeline on `main` with `CRA_CANDIDATE=1`), then promote prod after the full e2e passed | One full release (candidate to prod) and one rollback drill done | Release from the old pipeline |
| **6 Clean up** | Delete the old pipeline jobs | – | `git revert` |

**Rules that keep this safe:**
- The new setup is **additive**: one `include:` and one config file. You don't edit your existing jobs until stage 3.
- **Existing release branches keep the old pipeline.** In cra, release branches are only for hotfixes, and only hotfix branches cut after stage 5 use the new pipeline.
- Artifact names and versions that downstream consumers depend on **don't change**, unless you publish both ways for a while.
- **Never cut over during a freeze.** Your team picks the date.
- **Prod access comes last.** In shadow, only protected `main` writes the cache, and it publishes only into cra's own repo and buckets, which serve no users. Staging and prod promotion come after the results match. (Changed 2026-12-01: earlier versions held all write tokens until stage 4, which kept shadow cold and its previews broken. SPEC-008.)
- **cra uses its own storage** until stage 5 (§2). Whatever reads your old artifacts switches at stage 5, or you publish both ways for a while.

## 4. Stage 0: readiness check with `cra doctor`
`cra doctor` reads your repo and reports, **without changing anything**, what blocks adoption and what to fix later.
It never needs tokens and never talks to GitLab, the cache or JFrog. You can run it before any other step.

### 4.1 What you need
- **Nothing to install in the repo.** `cra` ships inside the `cra-runner` image; there's no npm package to add.
- **Locally:** Docker, plus pull access to the `cra-runner` image in the internal registry. The image and tag come from the platform team; the examples below use `cra-runner:1.5.0`.
- **Network:** the internal npm proxy, so `pnpm install` can work. CI has no internet, so test the same way.
- **Config file: optional.** Without `release-agent.config.yml`, doctor uses the defaults (Nx, pnpm, `gitlab.tier: free`). If your task names differ from `typecheck`, `test` and `build`, add the `targets:` mapping first, or those checks report ⛔.

Doctor installs dependencies first because it reads the Nx graph, which needs `node_modules`.

### 4.2 Run it
**Option 1: locally, with Docker** (about 20 s on acme-ui's 49 projects with a warm proxy):
```bash
cd your-repo
docker run --rm -v "$PWD:/w" -w /w \
  -e npm_config_registry=https://jfrog.internal.example/artifactory/api/npm/npm-remote/ \
  cra-runner:1.5.0 sh -c 'pnpm install --frozen-lockfile --reporter=silent && cra doctor --out cra-doctor.md'
echo "exit code: $?"
```

**Option 2: as a one-off CI job**, if you can't run Docker locally. Push this on a branch; it doesn't touch your pipeline's other jobs:
```yaml
cra:doctor:
  image: cra-runner:1.5.0
  tags: [<your-runner-tag>]
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
  allow_failure: true
  script:
    - pnpm install --frozen-lockfile --reporter=silent
    - cra doctor --out cra-doctor.md
  artifacts:
    when: always
    paths: [cra-doctor.md]
```
Remove the job after stage 0, or keep it: it's cheap and it catches regressions such as someone adding Nx Cloud back.

**Flags:** `--config <file>` for a config elsewhere (default `release-agent.config.yml`); `--out <file>` to save the report as Markdown as well as printing it.

### 4.3 Reading the result
The report is one Markdown table, worst first. The last line says **Ready** or **Not ready**.

| Mark | Meaning | Exit code | What to do |
|---|---|---|---|
| ⛔ | Blocks adoption: the pipeline would fail or break a security rule | **1** | Fix before stage 1 |
| ⚠️ | Works, but slower, noisier or less safe | 0 | Plan the fix; most belong in stages 1–2 |
| ℹ️ | Information: what was detected | 0 | Read it |
| ✅ | Passed | 0 | – |

Exit code 1 means at least one ⛔. That makes doctor usable as a CI gate.

**Real output: a repo before migration** (acme-ui at `baseline-v1`, shortened):
```text
⛔ 0  ⚠️ 4  ℹ️ 3  ✅ 15
| ⚠️ | registry   | no internal registry configured        | set registry.npm in release-agent.config.yml or .npmrc |
| ⚠️ | CODEOWNERS | present but every line commented out   | set real groups |
| ⚠️ | Renovate   | no Renovate config                     | group, schedule, cap PRs, release age (ADR-0014) |
| ⚠️ | local hooks| none                                   | lefthook pre-commit + pre-push affected (ADR-0013) |
| ℹ️ | component  | not adopted yet (no fe-pipeline include) | add the include in shadow mode first |
| ℹ️ | GitLab tier| free; active fallbacks: merge train → up-to-date (fast-forward or semi-linear merge, pipelines must succeed) + affected e2e on every MR; automatic revert is designed, revert by hand today; … |
| ℹ️ | Last full check before main | up-to-date: the MR itself: it must contain the latest main, and runs affected e2e (ADR-0023, ADR-0025) |
**Ready** for SPEC-008 stage 1 (shadow mode).
```

**Real output: a repo with blockers** (the same repo with Nx Cloud, a public registry and an unpinned include added):
```text
⛔ 3  ⚠️ 3  ℹ️ 2  ✅ 14
| ⛔ | Nx Cloud         | nx.json has nxCloudId               | remove it and set "neverConnectToCloud": true |
| ⛔ | registry         | .npmrc points at a public registry  | point it at the internal registry |
| ⛔ | component pinned | fe-pipeline@main is not a version   | pin a release |
exit code: 1
```

**Real output: after migration** (acme-ui today): `⛔ 0  ⚠️ 1  ℹ️ 2  ✅ 19`. Only the commented-out CODEOWNERS warning is left.

### 4.4 Every check
| Check | ⛔ when | ⚠️ when | Fix |
|---|---|---|---|
| lockfile | No `pnpm-lock.yaml`, `package-lock.json` or `yarn.lock` | – | Commit the lockfile |
| graph | Nx finds no projects, or fails | – | `pnpm install`; check the workspace config |
| target typecheck / test / build | No project has the target | – | Map the name in `targets:` |
| Nx Cloud | `nx.json` has a cloud id, token or cloud runner | `neverConnectToCloud` not set | Remove it; set `"neverConnectToCloud": true` |
| registry | `.npmrc` points at a public registry | No registry configured | Internal registry in `.npmrc` or `registry.npm` |
| component pinned | The include uses a branch, such as `@main` | – | Pin a release such as `@1.4.0` (ℹ️ if not adopted yet) |
| boundaries graph | The boundaries script doesn't build the Nx graph first | No boundaries script | Prefix with `nx show projects > /dev/null &&` |
| cacheable targets | – | build, test or typecheck not `cache: true` | Set `cache: true` and the outputs in `targetDefaults` |
| toolchain pinned | – | No `packageManager` field | `"packageManager": "pnpm@<exact>"` |
| install scripts | – | No `allowBuilds` (pnpm 11) or `onlyBuiltDependencies` (pnpm 10) | Add an allow-list |
| release age | – | No `minimumReleaseAge` | `minimumReleaseAge: 4320` |
| boundary tags | – | Some projects lack `type:*` tags | Tag `type:app\|lib` and `scope:<team>` |
| e2e smoke tags | – | No spec file has `@smoke` | Tag one fast test per app |
| CODEOWNERS | – | Missing, all commented out, or not covering `.gitlab-ci.yml` | Real groups; security team owns CI files |
| Prettier plugins | – | Plugins in use | Keep Prettier for now (skip §7 step 3) |
| Oxfmt parity / print width | – | `sortPackageJson` not false, or no `printWidth` | Set both (only if `.oxfmtrc.json` exists) |
| Renovate | – | No `renovate.json` | Group, schedule, cap, release age |
| local hooks | – | No `lefthook.yml` or `.husky` | lefthook pre-commit and pre-push |
| Nx workspace style | ℹ️ package-based or integrated | | Both work |
| GitLab tier | ℹ️ lists the fallbacks that apply for your tier | | Set `gitlab.tier` to match your instance |

**Not checked yet. Check these by hand:**
- Node and Playwright match the image (§1).
- Your runner tag exists and is enabled.
- `main` and `release/*` are protected.
- The variables have the right scopes (§6.2).
- `prod` is a protected environment.

These are in SPEC-008 §3 and planned for doctor. Most need the GitLab API or the image's version labels.

### 4.5 Next steps
1. **Any ⛔?** Fix each one in its own small MR. Each fix is safe on your current pipeline. Run doctor again until there are none.
2. **Do the by-hand checks above.** If Node or Playwright don't match, ask the platform team for the right image (§15).
3. **Save the report.** Attach `cra-doctor.md` to your onboarding issue; it records your starting point.
4. **Sort the ⚠️ items into stages.** The registry, release age and install scripts go before or during shadow (§9). Tags, CODEOWNERS and hooks go during shadow. Lint and format moves are optional (§7).
5. **Go to stage 1** (§5): add the config file and the shadow include. Doctor's ℹ️ "not adopted yet" line becomes ✅ "component pinned".
6. **Run doctor again before each stage change.** It takes 20 seconds and should never get worse.

## 5. Stage 1: files to add

**`.gitlab-ci.yml`**: add these lines; don't replace anything.
```yaml
include:
  - component: $CI_SERVER_FQDN/<group>/ci-release-agent/fe-pipeline@1.5.0   # always pin a version
    inputs:
      runner-tag: <your-runner-tag>
      allow-failure: true        # shadow: never blocks a merge
```
The component's jobs are named `cra:*`. They use the `.pre`, `test` and `.post` stages: if you define your own `stages:`, keep `test` in the list. The component has its own `workflow:` rules (MRs, main, `release/*` for hotfixes, schedules, and release-candidate runs started with `CRA_CANDIDATE=1`). If your file also has `workflow:` rules, check that they still allow those pipelines.

**`release-agent.config.yml`**: list only what differs from the defaults. This is the full acme-ui file:
```yaml
version: 1
apps:
  shell: '@acme/shell'            # host app, if you have one
  metadataFile: acme.mfe.json     # file that marks a micro-frontend and its route
cache:
  url: https://cacheiro.internal.example
deploy:
  endpoint: https://s3.internal.example
  publicBaseUrl: https://edge.internal.example
  previewBucket: cra-previews     # cra-only buckets (§2)
  envBucket: cra-envs
artifacts:
  url: https://jfrog.internal.example
  repo: fe-cra-local              # cra-only repo, not your existing one (§2)
signing:
  publicKeyFile: cra-signing.pub.pem   # commit the PUBLIC key only
registry:
  npm: https://jfrog.internal.example/artifactory/api/npm/npm-remote/
  internalScopes: ['@yourscope']
gitlab:
  tier: ultimate                  # free | premium | ultimate → picks fallbacks (ADR-0023)
```
If your task names differ, map them: `targets: { test: test:ci, build: build:prod }`.
Tag one fast e2e test per app with `@smoke`. MRs run these by default.

### 5.1 Known issues in cra 1.3.2 to 1.4.1, with workarounds
Two things in the component (1.3.2 to 1.4.1) can affect your existing pipeline. The fixes are specified (SPEC-006 R-3, R-18) and not built yet. Until they ship, add the workarounds to your `.gitlab-ci.yml`. A job you define with the same name **merges with** the component's job, so these keys win.

| Issue | Effect | Workaround |
|---|---|---|
| `allow-failure` applies to `cra:run` only, not to `cra:plan` | If `cra:plan` fails (config typo, image pull), the whole pipeline fails, and with "Pipelines must succeed" on, the MR is blocked, even in shadow | Add `cra:plan: { allow_failure: true }` during stages 1–2 |
| The component defines `workflow:` rules (MRs, main, `release/*`, schedules) | If your file has **no** `workflow:` block, the component's rules become yours: **tag pipelines and plain branch pipelines stop**. If you have your own `workflow:` block, yours wins and nothing changes | Add your own `workflow:` block that keeps the pipelines you have today, and keep cra off tags (below) |
| (1.3.2 to 1.4.1) Shadow `main` pipelines show manual `promote staging`, `promote prod` and `rollback prod` jobs. **From 1.5.0**, main has no promote jobs, only `rollback prod`. Promote jobs appear only in a release candidate pipeline | They act on cra's own buckets, which serve no users, but they're confusing | Don't press them before stage 5, and don't start a release candidate before then |

```yaml
# Only if your .gitlab-ci.yml has no workflow: block today. Keeps MR, branch, tag and schedule pipelines.
workflow:
  rules:
    - if: $CI_PIPELINE_SOURCE == "merge_request_event"
    - if: $CI_COMMIT_BRANCH && $CI_OPEN_MERGE_REQUESTS
      when: never                      # no duplicate branch pipeline while an MR is open
    - if: $CI_COMMIT_BRANCH
    - if: $CI_COMMIT_TAG
    - if: $CI_PIPELINE_SOURCE == "schedule"

cra:plan:
  allow_failure: true                  # stages 1–2 (issue 1)
  rules:
    - if: $CI_COMMIT_TAG
      when: never                      # cra doesn't run on tags
    - when: on_success
cra:run:
  rules:
    - if: $CI_COMMIT_TAG
      when: never
    - when: on_success
```

## 6. GitLab settings (one time per repo)

### 6.1 Branches and pipelines
| Where | Setting | Why |
|---|---|---|
| Repository → Protected branches | Protect **`main`** and **`release/*`** | Publish and sign tokens are protected. On an unprotected release branch, publish fails with 401 (seen in a test run) |
| CI/CD → General pipelines | **Auto-cancel redundant pipelines** on | A newer push cancels the older MR pipeline |
| CI/CD → Variables | **"Protected variables and runners in merge request pipelines" off** | MR pipelines must never see protected tokens |
| CI/CD → Runners | Enable the runner tag you were given | Jobs need a runner with that tag |
| Merge requests | Stage 3: **Pipelines must succeed**. Stage 4: merged results and merge trains (Premium). On Free: merge method fast-forward | Makes the new pipeline the gate |
| Environments → Protected (Premium+) | Stage 5: protect **`prod`** and add approvers | Only approved people can promote, and the promote job exists only after the evidence step passed |

### 6.2 CI/CD variables
GitLab can hold the **same key more than once with different environment scopes**. Each job only sees the copy scoped to its environment. This is how the signing key and the write tokens stay out of jobs that run your repo's code.

| Key | Value | Protected | Masked | Environment scope | Add at stage | Used by |
|---|---|---|---|---|---|---|
| `CRA_CACHE_TOKEN_RO` | cache read-only token | no | yes | `*` | 1 | every job (reads only) |
| `CRA_GITLAB_TOKEN` | Reporter project token, `api` scope | no | yes | `cra/report` | 1 | the MR comment job only |
| `S3_ACCESS_KEY`, `S3_SECRET_KEY` | storage keys | no | yes | `*` | 1 | previews and deploys |
| `CRA_CACHE_TOKEN_RW` | cache read-write token | **yes** | yes | `*` | 1 | `main` only |
| `CRA_JFROG_TOKEN` | **publish** token | **yes** | yes | `cra/publish` | 1 | `publish` |
| `CRA_JFROG_TOKEN` | **publish** token | **yes** | yes | `cra/sign` | 1 | `sign` (uploads signatures), `record evidence` (uploads the evidence record) |
| `CRA_JFROG_TOKEN` | **read-only** token | **yes** | yes | `*` | 1 | release, promote, rollback (read only) |
| `CRA_SIGNING_KEY_B64` | base64 PEM private key | **yes** | yes | `cra/sign` | 1 | `sign` and `record evidence` only (no job that runs repo code sees it) |

All JFrog tokens are for **cra's own repo** (§2). The publish and signing variables are added at stage 1 so shadow `main` pipelines publish dev; they can't touch your existing repo or anything users see.

A GitLab environment scope matches its most specific entry. So for `CRA_JFROG_TOKEN`, the `cra/publish` and `cra/sign` copies win over `*` in those two jobs. Every other job gets the read-only copy.
If the signing key is visible to any job that runs repo code, the **key guard** fails that job on purpose. That means a scope is wrong.
GitLab only masks values that are 8 characters or longer.

**Known gap in the POC:** one S3 key pair writes both previews and the environments. In production, split them: preview credentials for MRs, and environment-write credentials as protected variables.

### 6.3 First run order
1. Add the stage 1 variables (§6.2), then merge the include (shadow) **with the §5.1 workarounds**.
2. Let one **`main`** pipeline finish. It fills the cache and publishes to cra's `dev`. Until then, MRs miss the cache and previews show "no dev version for X".
3. Open one MR. You should see `cra:plan`, a child pipeline and a `cra:report` comment, with cache hits.
4. **Stage 5:** start a release candidate: *Build → Pipelines → Run pipeline* on `main` with the variable `CRA_CANDIDATE=1` (a schedule or the API work too). It builds nothing. It promotes what dev runs to staging, runs the full e2e there with the Nx cache off, and a `record evidence` job writes signed evidence. Then `promote prod` is a manual ▶ that is refused without it. If your repo has no e2e project, there is no evidence and no prod job; `cra doctor` says so. A `release/<x>` branch is only for a hotfix (see [Team workflow](team-workflow.html)).

### 6.4 Choose a merge safety profile (stage 4, design: ADR-0025)
Pick one when you turn on merge trains. It decides how strict the train is and what happens when main goes red.
`balanced` is what acme-ui runs today. **Designed, not built:** the keys are accepted by the config but have no effect yet.

| | **strict** (security-critical) | **balanced** (default) | **throughput** |
|---|---|---|---|
| Good for | Products where a bad commit on main is a security incident | Most teams | Low-risk internal tools |
| Gate | Train on `main` and `release/*` | Train on `main` | Merged results + fast-revert (Premium). Free: see below |
| e2e / scans in a car | Affected full suites · all scans blocking | Affected · gitleaks + Xray blocking | Smoke · advisory |
| Skip the train | Off (break-glass: 2 approvers, audited) | Maintainers, audited | Allowed |
| Max parallel cars | 4 | 8 | 20 |
| Red main after one retry | Stop the line + **auto-revert** | Revert MR opened, a person merges | Notice on open MRs |

```yaml
mergeStrategy: merge-train
mergeTrain: { profile: strict }
fastRevert: { mode: auto-revert, retries: 1 }   # notify | revert-mr | auto-revert
```

**What "rollback when main fails" means:** a red main never publishes anything (publish waits for every check), so there
is nothing to undo in an environment. cra reverts the *code*: it retries each failed job once, then opens a revert MR,
tests it against current main and (with `auto-revert`) merges it. If a failure comes after the dev release, dev is
rolled back to its previous manifest. **Prod is never changed by a main failure.** cra does not auto-revert a security
fix, a revert that conflicts, or a failure that looks like infrastructure. It pages the owners instead.

**No merge train (GitLab Free) — what applies today:**

| | What happens | Status |
|---|---|---|
| Gate | Merge method fast-forward (or semi-linear) + "Pipelines must succeed" + squash: an MR can only merge if it contains the latest main | Project settings (doctor check designed) |
| e2e | Every MR runs **affected** e2e, not smoke: there is no train after it | ✅ built (1.4.0) |
| main | No e2e: the up-to-date MR tested this exact tree | ✅ built |
| Red main | Publishes nothing. Revert the MR by hand (Revert button) | ✅ built (manual) |
| Automatic revert | Retry once, find the MR by its commit, open and auto-merge a `cra::revert` MR, `cra:main-guard` stops new merges | 📐 designed (ADR-0025 decision 3, ~1–2 weeks) |

**If GitLab Premium is available, use the merge train.** It's the recommended gate, and the profiles above assume it.

### 6.5 Storage, load and speed during migration
**Where cra writes.** Only to its own JFrog repo and buckets (§2). Your existing repo, buckets and anything users see are untouched until stage 5.

**Load on JFrog and storage once you're on cra** is much lower than a pipeline that builds everything:
- MRs never publish to JFrog. Only `main` and hotfix release branches do, once per change.
- An MR preview uploads only the apps it changed. Every other app is a pointer to the version already in dev.
- Nothing is rebuilt per environment. A promote copies one already-built version of each component.
- Cache hits mean unchanged projects aren't built at all.

**During stages 1–2 both pipelines run**, so total load is roughly double. That's why cra gets its own storage and its own runner tag.

**Will MRs get slower?**

| Stage | Your MR | Why |
|---|---|---|
| 1–2 Shadow / Advisory | Unchanged, if cra has its own runner tag | The old pipeline is still the gate; cra runs next to it and never blocks |
| 3 Gating | Much faster | cra becomes the gate and the old MR jobs become manual. acme-ui: p50 37.8 → 4.6 min |
| 4+ | Fast, plus merge time | The merge train (Premium) or rebase-before-merge (Free) adds waiting at busy times, not to the MR pipeline |

**Does a cra failure block merging?** Not in stages 0–2: GitLab shows "passed with warnings" (apply the §5.1 workaround for `cra:plan`). From stage 3, yes: cra is the gate. To step back at any time, set `allow-failure: true` again.

## 7. Linter and formatter migration (optional, separate, reversible)
Do this in three separate MRs. Each one can be reverted on its own.
1. **Add Oxlint next to ESLint.** `pnpm dlx @oxlint/migrate` creates `.oxlintrc.json` from your flat config. Add `eslint-plugin-oxlint` so ESLint stops running the rules Oxlint covers. Both linters run, and nothing is reformatted.
2. **Shrink ESLint to a small pass:** module boundaries, security sinks, and type-aware rules while you're on TypeScript < 7. Compare the findings for a week.
3. **Move from Prettier to Oxfmt** in a quiet window. Run `pnpm dlx oxfmt --migrate prettier`, then set `"sortPackageJson": false` and an explicit `printWidth`, so nothing changes that doesn't need to. If any files change, land them in **one** commit and add its SHA to `.git-blame-ignore-revs`. **Skip this step** if `cra doctor` lists Prettier plugins.

The boundaries script must build the Nx graph first (`nx show projects > /dev/null && eslint …`). Without a graph, the Nx rule silently skips.

## 8. Nx workspace style
- **Package-based** is the default and recommended: each package has its own `package.json` and uses `workspace:*` dependencies. **Integrated** repos work as they are.
- You never have to move from integrated to package-based to adopt. If you choose to, move one library at a time: add its `package.json` and `workspace:*` dependencies, then drop its tsconfig path alias.
- If Nx misses a link (for example, an e2e project that tests an app), add `implicitDependencies` so the planner sees it.

## 9. Supply chain (stages 1–2)
- Point `.npmrc` and `registry.npm` at the internal registry only. Internal scopes must resolve only internally.
- In `pnpm-workspace.yaml`, set `minimumReleaseAge: 4320` (3 days) and an install-script allow-list (`allowBuilds`).
  Pin dependency versions that are at least 3 days old, or the install is refused.
- Pin `packageManager` and the Node version.
- Local hooks (lefthook): pre-commit runs on staged files (Oxlint, Oxfmt, gitleaks) in ≤ 5 s. Pre-push runs affected typecheck and tests in ≤ 60 s. CI stays the gate.

## 10. Rollback (any stage)
| You want to | Do |
|---|---|
| Stop the new pipeline entirely | Revert the commit that added the include |
| Keep it, but never block | Set `allow-failure: true` |
| Skip a stage for now | Set `stages: { e2e: { enabled: false } }` in the config. The plan records it |
| Force everything to run once | Add the MR label `ci::full` |
| Raise e2e coverage for everyone now | Set `e2e: { mr: affected }` (one commit) |
| More e2e on one MR | Add the label `e2e::full` (runs every affected suite), or click ▶ `e2e full (on demand)` (runs everything) |
| Roll back prod | Click ▶ `rollback prod (undo last change)`. It undoes the last prod change |
| Undo a merge that broke main | Designed (ADR-0025): cra retries, then reverts it for you. Today: `git revert` the merge commit in a new MR |

## 11. Troubleshooting (all of these were hit on acme-ui)
| Symptom | Cause | Fix |
|---|---|---|
| "My project's job was skipped" | Your diff doesn't affect it | The `cra:plan` log lists the mode, the reasons and the affected projects. Add an implicit dependency if Nx misses a link |
| Everything ran (mode: full) | A global input changed (lockfile, CI files, root config), or the base commit wasn't found | Expected and safe (ADR-0012). The log prints the reason |
| Child pipeline is "empty" or shows a rules error | Custom child jobs without `rules:` | Every child job needs explicit `rules`. The generator adds them |
| Cache misses on every MR | No `main` pipeline has written the cache yet, or the RW variable isn't protected | Let one `main` pipeline finish, then check that `CRA_CACHE_TOKEN_RW` is protected |
| 403 from the cache in MR logs | Expected: MRs read the cache and never write | Nothing to do |
| "remote cache unreachable … continuing with local cache only" | Cacheiro is down | Expected: jobs fall back to local caching and still pass, just slower |
| Publish: 401 "is this branch protected?" | The release (hotfix) branch isn't protected, so it gets no tokens | Protect `release/*` |
| A job fails with "…is visible to a job that runs repo code" | The signing key is scoped too widely | Scope `CRA_SIGNING_KEY_B64` to `cra/sign` only |
| Jobs killed with exit 137 | The runner is out of memory | Allow ~1 GB per concurrent job. Lower `concurrent` or add memory |
| Jobs wait a long time to start | `request_concurrency = 1` with long polling | Set `request_concurrency = 4` in the runner config |
| Tests time out only in CI | Vitest's default 5 s timeout on a busy runner | Set `testTimeout: 30_000` |
| `ERR_PNPM_IGNORED_BUILDS` | pnpm 11 blocks install scripts | Add the package to `allowBuilds` |
| Install refuses a new version | `minimumReleaseAge` is 3 days | Wait, or pin the previous version |
| Oxfmt reorders `package.json` | Oxfmt sorts keys by default | Set `"sortPackageJson": false` |
| Boundary lint passes but shouldn't | No Nx graph was built first | Prefix with `nx show projects > /dev/null &&` |
| Preview says "no dev version for X" | `dev` has never been published | Run one `main` pipeline (stage 4) |
| Promote prod is skipped | It depended on a manual job that never ran | Fixed in 1.2.0. Upgrade the pinned version |
| Promote says "REFUSED: …" | The artifact is unsigned, tampered with, or built on an unprotected ref | By design (ADR-0020). Fix the source; never bypass the check |
| Promote prod says `no-evidence`, `composition-mismatch` or `signature-invalid` | No signed passing full-e2e record for exactly this set of versions, staging moved after the test, or the record was altered | By design (ADR-0027). Run a new release candidate and promote after it passes |
| There is no `promote prod` job | No e2e project, e2e is disabled, or the pipeline is not a release candidate or hotfix | Start a release candidate (`CRA_CANDIDATE=1`). `cra doctor` reports the "release candidate" finding |

## 12. Upgrading
Change the pinned version in **both** the `component:` line and the `image` input, if you set it, in one MR. That MR runs a full plan because CI files changed, so it tests the upgrade on your whole repo before it merges. To go back, revert the MR.

## 13. FAQ
- **Will my MRs get slower during shadow mode?** Not if cra has its own runner tag (§2). After stage 3, they get much faster (§6.5).
- **Will a failing cra job block my merge?** Not in stages 0–2 (with the §5.1 workaround for `cra:plan`). From stage 3 it's the gate.
- **Does cra use our existing JFrog repo and buckets?** No. It gets its own until stage 5 (§2), so the old ones see no extra load and nothing collides.
- **Do we have to use Oxlint and Oxfmt?** No (§7). Nx is required for now (§1). Other tools can be added on request (§15).
- **Where do our code and data go?** Nowhere outside the network: no SaaS cache, no telemetry, and only internal registries and previews (ADR-0017).
- **What if the planner gets it wrong?** When it isn't sure, it runs everything (ADR-0012). A nightly full run checks that nothing was missed (designed).
- **Can MRs poison the cache?** No. MRs only get the read-only token, and existing cache keys are never overwritten (ADR-0003).

## 14. RACI
R = does the work, A = accountable, C = consulted, I = informed.

| Activity | Team | Platform team | Security |
|---|---|---|---|
| Stages 0–3 in the repo | **R/A** | C | I |
| Runners, cache server, registry, image | I | **R/A** | C |
| Signing keys, protected variables, scan policies | I | R | **A** |
| Cutover date | **A** | C | I |

**Support:** the `#ci-release-agent` channel, the platform on-call, and issues in the `ci-release-agent` project.

## 15. Other versions and other tools (design, on request)
This section is design only, from [ADR-0024](adr/0024-toolchain-versions-and-tool-adapters.md). Nothing here is built except the `image` input.
Until your stack is supported, your repo stays on its current pipeline. You're never forced to change tools to adopt.

### 15.1 Other Node or Playwright versions: image options
| Option | How | Trade-off |
|---|---|---|
| **A. Golden image catalog** (proposed default) | Platform publishes pinned images such as `cra-runner:<cra>-node<N>-pw<x.y>`, each rebuilt weekly, scanned and signed. You declare `toolchain: { node: 24, playwright: 1.65 }` and the template picks the image. `cra doctor` names the right one | Fast and reproducible. Needs a support policy so the matrix stays small |
| **B. One image per lane** (with A) | A slim Node image for lint, typecheck, test and build; the Playwright image only for e2e | Smaller pulls. The Playwright version only matters in one lane |
| **C. Install on demand** | Base image plus `playwright install chromium` in the e2e job, with the browser cache keyed on the version and served from the internal mirror | Any version, but +30–90 s on a cold cache |
| **D. Team-owned image** (works today) | `FROM cra-base:<cra>` plus your tools, built and signed by the platform image pipeline, passed as the `image` input | Unblocks you now. Your team owns the upkeep |
| E. mise, Nix or devbox | Toolchain declared in the repo | Exact, but heavy. Not now |

**Proposed support policy:** the current and previous Node LTS, plus the last two Playwright minor versions. Anything older uses D or C.

### 15.2 Other tools: one adapter each
| Need | Built | Added on request |
|---|---|---|
| Monorepo graph | Nx | **Turborepo:** `turbo ls --affected` and `turbo run --filter`, with a cache server that speaks Turbo's remote cache API. **pnpm workspaces only:** `pnpm --filter "...[<base>]"`. Cheapest path: add an `nx.json`, because Nx runs on plain pnpm workspaces. **Single app:** one project, plan "all" or "docs-only" |
| Package manager | pnpm | **npm:** `npm ci`. **yarn:** `yarn install --immutable`. Supply-chain controls that a manager lacks move to the registry proxy |
| Unit tests | Vitest | **Jest:** map the target and add `jest-junit` |
| Build | Vite | **webpack, rspack:** declare the outputs |
| E2E | Playwright | **Cypress:** its own image and sharding |
| CI system | GitLab | **GitHub Actions:** a reusable workflow |

### 15.3 How to request it
1. Run `cra doctor`. It names the missing piece: image, graph provider or package manager.
2. Open an issue in the `ci-release-agent` project with the doctor report.
3. Platform adds the adapter or image, plus a fixture repo for your stack in CI. It's accepted when the planner tests pass, doctor checks the stack, and an evidence run meets the p50 target.
4. It ships in a minor `fe-pipeline` release. Pin it, then start at stage 0.
