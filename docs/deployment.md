# cra: Deployment

> Part of the cra lifecycle docs: [Development](development.md) · [Testing](testing.md) · **Deployment** · [Rollback](rollback.md) · [one-page HTML version](lifecycle.html)

- **Covers:** (A) how a new cra version reaches teams, and (B) how cra deploys a team's apps: previews, dev, staging, prod.
- **Version described:** cra 1.5.0 (2026-12-04). The single release route (§4–5) is built and unit-tested but **not yet run on a real GitLab pipeline**; acme-ui is still pinned to 1.4.1. ✅ built · 🟡 partial · 📐 designed only.
- **Review:** each team has a checklist in §10.

## Part A: releasing cra to teams

### 1. What a release contains

| Artifact | Name | Where teams get it |
|---|---|---|
| CI component | `fe-pipeline@<version>` | GitLab CI/CD catalog, from a git tag on this repo |
| Runner image | `cra-runner:<version>` | Container registry the runners pull from |
| CLI | `@cra/cli` `<version>` | Inside the image only. Teams never install it |

All three share one version. A team moves to a new cra by changing one line:

```yaml
include:
  - component: $CI_SERVER_FQDN/<group>/ci-release-agent/fe-pipeline@1.5.0   # ← the only line that changes
    inputs: { runner-tag: <your-runners> }
```

`cra doctor` blocks (⛔) an include that isn't pinned to an exact version, so no team follows `main` or `latest` by accident.

### 2. Release steps

| # | Step | Today (POC) | Production |
|---|---|---|---|
| 1 | Bump the version in the 5 places ([Development §6](development.md#6-versioning)) | ✅ by hand | 📐 one source, checked in CI |
| 2 | `pnpm test && pnpm typecheck` | ✅ by hand | 📐 cra's own CI (SPEC-006 R-8) |
| 3 | Build the image: `pnpm image` | ✅ built on the runner host; runners use `pull_policy: if-not-present` | 📐 CI builds, scans and pushes to the internal registry; teams' jobs pin the **digest** |
| 4 | Real pipelines on acme-ui on the new image ([Testing §3](testing.md#3-what-to-test-for-each-kind-of-change)) | ✅ by hand | 📐 automatic, after the image build |
| 5 | Tag `X.Y.Z` on main → the component version appears in the catalog | ✅ | ✅ (protected tags: maintainers only) |
| 6 | Release notes: what changed, whether config is affected, how to roll back | 🟡 in commit messages | 📐 `CHANGELOG.md` + catalog release notes |

### 3. Rolling a new version out

A cra change can affect every repo that uses it, so a release goes out in waves rather than to everyone at once.

| Wave | Who | Wait before the next wave |
|---|---|---|
| 0 | acme-ui (sample repo) + evidence runs | All green |
| 1 | 1–2 volunteer repos | 2 working days, no new failures that come from cra |
| 2 | Repos in shadow mode (`allow-failure: true`) | 1 week of shadow results |
| 3 | Everyone else | – |

- **Patch releases** can skip to wave 3 once wave 0 is green.
- **Major releases** come with a migration note and a dual-run period (SPEC-008). The old major keeps getting security
  fixes until every repo has moved.
- **New teams** follow the four adoption stages in the [migration guide](migration-guide.md): doctor → shadow → advisory → blocking.

## Part B: how cra deploys your apps

### 4. The model: build once, sign, promote by pointer

An app is **built once**, on main. The same files then move dev → staging → prod. Nothing is rebuilt along the way
(ADR-0010). An environment is a small JSON manifest that points at versions. Promotion and rollback only change that pointer.

There is **one route to prod** (ADR-0027). Every merge to main stops at dev. Staging and prod are reached only through a
**release candidate** (RC), and prod only with signed evidence that the full e2e suite passed on staging:

```
every merge to main:  build ──► publish ──► sign ──► release dev                       (stops here)
                               (JFrog,     (separate  (verify, copy,
                               immutable)   job)       move pointer)

release candidate:    promote staging ──► full e2e on staging ──► record evidence ──► ▶ promote prod
 (builds nothing)     (dev → staging,     (Nx cache off,         (own job, signing    (manual, protected env,
                       automatic)          sharded)               environment)         refused without evidence)
```

| Step | Job | What it does | Status |
|---|---|---|---|
| **Publish** | `publish` | Uploads the build output to JFrog as `<component>/<version>/files/*`, with `meta.json` (every file's SHA-256, git SHA, ref, pipeline) and SLSA `provenance.json`. **A version can't be published twice** (SPEC-004 R-1). Runs only if every check job passed, not just the build | ✅ |
| **Sign** | `sign` | Separate job: no dependency install, no repo code. Checks JFrog's recorded checksums match `meta.json`, then signs `meta.json` and `provenance.json` (ECDSA P-256, the format `cosign verify-blob` checks) | ✅ PEM key · 📐 KMS |
| **Release / promote** | `release dev`, `promote staging`, `promote prod` | **Verifies before every move:** signature, provenance signature, provenance ref is protected and matches `^(main\|release/.+)$`, every file's digest. Then copies the files to the environment and moves the pointer. Any failure → refused, manifest unchanged | ✅ |
| **Evidence** | `record evidence` | Runs after the full e2e passed on staging. Its own job, in the signing environment, with no repo code and no dependency install. Writes a signed record per component version next to the artifact (SPEC-004 R-5). Refuses if staging moved since `promote staging` wrote it (SPEC-005 R-11) | ✅ unit-tested, not yet run on a real pipeline |
| **Prod gate** | (inside `promote prod`) | `cra promote --to prod` refuses unless every pointer has a signed, passing `e2e-full` record for exactly the full set being promoted: `no-evidence`, `composition-mismatch` or `signature-invalid`. There is no `--components` for prod. Rollback is exempt (the version already ran in prod) but is still signature- and provenance-checked (SPEC-005 R-10) | ✅ unit-tested, not yet run on a real pipeline |
| **Pointer update** | (inside the above) | `manifest.json` gets a new `revision`, records `previous` and `lastChanged`, and is written with an optimistic-concurrency check (retries 3× on conflict) | ✅ |

Version format: `YYYYMMDD.<pipeline iid>.0+<short sha>`, e.g. `20261201.42.0+ab12cd34` (OQ-13).

### 5. What deploys from each pipeline

| Pipeline | Deploys to | How | Who triggers |
|---|---|---|---|
| **MR** | `review/mr-<iid>` (preview) | Changed apps are built and uploaded. Every other app is reused from dev, so the preview is a full app. Auto-stops after 2 days | Automatic |
| **main** | **dev** | publish → sign → `release dev`, then it stops. No promote jobs on main | Automatic, after all checks pass |
| **Release candidate** (pipeline on main with `CRA_CANDIDATE=1`) | **staging** | `promote staging` (dev → staging). Builds nothing | Automatic once the RC is started |
| Release candidate | (staging) | Full e2e on staging, Nx cache off, in shards; then `record evidence` | Automatic |
| Release candidate | **prod** | `promote prod` (staging → prod), only if signed evidence exists for the whole set. No evidence, no job | Manual, protected environment, approvers |
| **Hotfix** (`release/<x>`, after merge) | **staging** | Full uncached build → publish → sign → `release staging` → full e2e → `record evidence` | Automatic |
| Hotfix | **prod** | `promote prod`, same evidence gate and approvers | Manual, protected environment |
| **Nightly** 📐 | Nothing | Full uncached rebuild and full e2e against dev. A cache-honesty check, not a path to prod | Schedule |

**Starting a release candidate.** Run a pipeline on the default branch with the variable `CRA_CANDIDATE=1`: GitLab *Run
pipeline*, a schedule, or the API. The RC builds nothing. It promotes what dev runs, so the set that reaches prod is
the set that was tested.

**Hotfix.** Release branches exist only for hotfixes, not for normal releases. Fix on main first (normal gates), then
cherry-pick to `release/<x>`, cut from the commit that is in prod (its `gitSha` is in the artifact metadata). The hotfix MR
into `release/<x>` runs affected checks, preview and affected e2e. After merge, the release pipeline rebuilds everything
uncached and goes through the same evidence gate. Fixing only the release branch would bring the bug back on the next RC.

**No e2e, no prod.** With no e2e project, or e2e disabled, no evidence can exist, so no `promote prod` job is generated and
the plan says why. `cra doctor` reports it as a "release candidate" finding.

**Cost and trade-off.** One full e2e run per RC. Releasing becomes an explicit act: who, when, which set of versions, which
result. Two RCs at once can collide on staging; the evidence job refuses if staging moved, so serialise RCs.

Design options kept, not built (ADR-0027): evidence on every merge (when full e2e is cheap), a scheduled RC (works today:
the same pipeline on a schedule), ring or canary rollout (IDP scope), a release branch for every release (a per-repo
decision), more evidence gates (scans, SBOM, approvals).

Without an artifact store (`artifacts.provider: none`), main deploys dev straight from the build job, with no signing,
and there are no staging or prod jobs (SPEC-002 R-12). This is for small teams starting out. It isn't for anything that reaches prod.

### 6. Where apps are served

| Path | Content | Cache header |
|---|---|---|
| `/preview/<id>/shell/index.html` | One MR's composed preview | `no-store` |
| `/envs/<env>/shell/index.html` | The host shell for an environment. It reads `./manifest.json` | `no-cache` (revalidated on every load) |
| `/envs/<env>/<component>/<version>/…` | One immutable folder per micro-frontend version | `no-cache` today. 📐 `immutable` + long max-age, since the path has the version in it |

Because the manifest is revalidated on every load, a promote or rollback reaches users on their next page load.

### 7. Who holds which credential

Each job gets only what it needs. The values live in GitLab variables scoped to protected branches or environments,
never in the repo or the config file (config holds variable *names*: SPEC-001 rejects literal tokens).

| Credential | Jobs that see it | Scope |
|---|---|---|
| Cache read-only token | Every job (reads only) | All pipelines |
| Cache read-write token | main jobs | Protected branch |
| JFrog publish token | `publish`, `sign` (uploads the signatures), `record evidence` (uploads the evidence record) | `cra/publish` and `cra/sign` environments, protected |
| JFrog read-only token | Release, promote, rollback | Protected branch |
| Signing key | `sign` and `record evidence` only. Every job that runs repo code **fails** if it can see the key | `cra/sign` environment |
| S3 keys | Preview deploys, release, promote, rollback | All pipelines (🟡 one key pair for previews and every environment) |
| GitLab API token (MR comment) | `cra:report` | `cra/report` environment |
| Public signing key | Release, promote, rollback (to verify) | Committed in the repo (`cra-signing.pub.pem`) |

Every publish, sign, promote and rollback writes a CloudEvent (`cra.artifact.published`, `cra.env.promoted`,
`cra.env.rolled_back`…). Today these go to the job log. A SIEM sink is 📐 designed (ADR-0022).

### 8. Approvals

| GitLab tier | Prod gate |
|---|---|
| Premium / Ultimate | Protected environment `prod` with deployment approvals (who can approve, how many) |
| Free | 📐 Approver-group check job before `promote prod` (ADR-0023) |

cra doesn't build its own approvals, UI or database. Those belong to GitLab today and to the IDP later (ADR-0016).

### 9. Known gaps (deployment)

| Gap | Effect | Planned fix |
|---|---|---|
| 🟡 Image built on the runner host, pulled `if-not-present` | No image scan or digest pin; a host rebuild could change what `cra-runner:1.5.0` means | Registry push from cra's CI; pin by digest |
| 📐 Signing key is a PEM in a GitLab variable | The key can be copied by anyone who can read that variable | cosign + KMS (Vault transit) Signer behind the same interface |
| 🟡 One S3 key pair for previews and every environment | An MR job can see a key that could write the prod bucket. Signature checks protect the release path, not a direct bucket write | One key pair per environment, scoped to that GitLab environment; MR jobs get a previews-only key |
| 🟡 No `CHANGELOG.md` for cra releases | Teams read commit messages to decide whether to upgrade | Changelog + catalog release notes |
| 📐 Events go to the job log only | No central audit trail | SIEM EventSink (ADR-0022) |

### 10. Review checklist

| Team | Check |
|---|---|
| **Platform / CI** | §2–3: release steps and waves. §9: image digest pin and cra's own CI are the first two fixes before wide rollout |
| **FE teams** | §5: which pipeline deploys where, and which steps are manual. §1: you upgrade cra by changing one line, when you choose |
| **Security** | §4: what is verified before every move. §7: credential scoping. §9: the KMS signer and per-environment S3 keys are open items |
| **SRE / release managers** | §5–6: prod changes only by a manual promote from staging, after a release candidate recorded evidence. §8: who approves. Rollback is in [Rollback](rollback.md) |
