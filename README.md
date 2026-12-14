# ci-release-agent (`cra`)

[![CI](https://github.com/karan95/ci-release-agent/actions/workflows/ci.yml/badge.svg)](https://github.com/karan95/ci-release-agent/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**A CI and release layer for frontend monorepos on GitLab CI.** For every change it plans the smallest safe set of CI work,
runs it in parallel on cached results, tells the author exactly what broke, and releases each build once: signed, then
promoted from dev to staging to prod by moving a pointer instead of rebuilding.

Adopting it takes one `include:` and one config file. Removing it takes deleting the include.

**▶ [Interactive walkthrough](https://karan95.github.io/ci-release-agent/)** · [Write-up: The Fastest CI Job Is the One You Don't Run](https://dev.to/karan_thakor_3af08bec88ef/the-fastest-ci-job-is-the-one-you-dont-run-2on8) · [Documentation](#documentation) · [Quickstart](#quickstart)

> **Experimental reference implementation.** It is built, unit-tested, and was validated on one sample monorepo
> ([see the results](#validation-on-a-sample-monorepo)). It has not been run on a production repo. The
> [built vs designed](#built-and-designed) table says which parts exist today.

## What you get

- **Run only what a change affects.** A planner reads the change set and your project graph and picks a full, affected or
  minimal plan. When it cannot be sure (base commit missing, graph error, lockfile or CI file changed) it runs everything,
  so a check is never skipped silently.
- **Parallel by default.** Lint, typecheck, test, build and e2e are sharded and start together as a DAG (`needs:`), with no
  stage barriers. The first failure cancels the rest, and one MR comment says what broke, which tests were flaky, and where
  the preview is.
- **A cache that merge requests cannot poison.** Only protected `main` writes to the remote cache; MRs and merge-train cars
  get a read-only token. If the cache server is down, jobs fall back to local caching and stay correct.
- **Tiered e2e.** Smoke or risk-based on an MR, affected suites in a merge-train car (or on the MR when there is no train),
  and the full suite before prod.
- **Composed previews.** Build only the affected apps and reuse the rest from dev.
- **Build once, sign, promote by pointer.** Main publishes an immutable, signed artifact. A release candidate promotes the
  same bytes to staging, runs the full e2e and records signed evidence; promoting to prod is refused without it. Rollback is
  a pointer move.
- **Merge-train aware, Renovate-friendly.** Behaves correctly with and without merge trains, and ships guidance and a
  sample config for grouping, scheduling and limiting dependency-update MRs.
- **Safe to adopt.** Shadow mode (never blocks a merge) first; everything external sits behind an adapter chosen by config.

## How it works

```
 MR / main / release candidate / hotfix / nightly
              │
        cra:plan ──► plan.json + child-pipeline.yml      (pure, deterministic; unsure → run everything)
              │
        cra:run  ──► GitLab runs the child pipeline as a DAG
              │
        cra:report ─► one MR comment: what ran, what failed, flaky tests, preview link
```

`cra` plans and then exits; GitLab schedules the generated jobs onto your runners. The design decisions are recorded as
ADRs, each ending with "what would change my mind":
[planner](docs/adr/0004-planner-dynamic-child-pipelines.md) ·
[fail-safe](docs/adr/0012-fail-safe-planner.md) ·
[DAG and cache](docs/adr/0005-dag-and-cache-as-transport.md) ·
[read-only cache on MRs](docs/adr/0003-remote-cache-cacheiro-readonly-mr.md) ·
[e2e tiers](docs/adr/0008-e2e-tiering-and-sharding.md) ·
[composed preview](docs/adr/0007-composed-static-preview.md) ·
[build once, promote by pointer](docs/adr/0010-build-once-promote-by-pointer.md) ·
[single release route](docs/adr/0027-single-release-route.md) ·
[signing and provenance](docs/adr/0020-artifact-signing-and-provenance.md) ·
[pipeline hardening](docs/adr/0021-pipeline-hardening.md).

## Quickstart

### Adopt it in a GitLab repo

The component is a GitLab CI/CD catalog component: mirror this repository to your GitLab first.

```yaml
# .gitlab-ci.yml
include:
  - component: $CI_SERVER_FQDN/<group>/ci-release-agent/fe-pipeline@1.5.0
    inputs:
      runner-tag: <your-runners>
      allow-failure: true        # shadow mode: runs next to your pipeline, never blocks a merge
```

Add `release-agent.config.yml`. Every key has a default; the minimal file is `version: 1`, and you only write what differs
([full schema: SPEC-001](specs/SPEC-001-config-schema.md)):

```yaml
version: 1
apps: { selector: "tag:type:app" }     # which projects are deployable apps
e2e:  { mr: risk-based }               # smoke | risk-based | affected
mergeStrategy: auto                    # merge-train where available, else up-to-date
```

Then run `cra doctor` to check your GitLab settings and config. The [migration guide](docs/migration-guide.md) covers the
four adoption stages, GitLab settings and scoped variables.

Requirements: a pnpm workspace with [Nx](https://nx.dev) as the project graph (the only graph provider built so far),
GitLab CI with runners you control, and Node 26.

### Try the planner locally

```sh
git clone https://github.com/karan95/ci-release-agent && cd ci-release-agent
pnpm install --frozen-lockfile
pnpm typecheck && pnpm test                 # 67 tests

# Generate the sample monorepo (49 projects) and plan some changes
node tools/acme-ui-generator/generate.ts --out /tmp/acme-ui --pipeline optimised
cd /tmp/acme-ui && pnpm install --ignore-scripts
CRA=<path-to>/ci-release-agent/packages/cra/src/cli.ts
node $CRA plan --files libs/design-tokens/src/index.ts --out .cra   # shared lib: 31 of 49 projects, sharded jobs
node $CRA plan --files README.md --out .cra                         # docs only: minimal plan
node $CRA plan --files pnpm-lock.yaml --out .cra                    # lockfile: full plan
```

Each run writes `.cra/plan.json` (what runs and why) and `.cra/child-pipeline.yml` (what GitLab will run). The generated
sample is also published as [karan95/acme-ui](https://github.com/karan95/acme-ui). To run the whole thing you need a GitLab
project and a runner; `docker compose up -d` starts a local stack (S3, edge, cache and JFrog mocks, npm proxy, runner), see
[docs/development.md](docs/development.md).

## Built and designed

| | Built | Designed only (ADR or spec, no code yet) |
|---|---|---|
| **CI** | Planner (full / affected / minimal, risk-based e2e, sharding), GitLab child pipeline, read-only cache on MRs, stop on first failure, MR comment, flake detection, `cra doctor`, merge-train support | GitHub Actions emitter, nightly schedule, per-file e2e splitting, duration-balanced shards, evidence on every merge, ring/canary rollout |
| **Release** | Publish → sign (separate job) → verify → dev on every main merge; release candidate → full e2e → signed evidence → manual prod; rollback. *Unit-tested, not yet run on a real pipeline* | KMS-held signing keys, SIEM events, automatic red-main recovery, independent per-component releases |
| **Adapters** | Nx, GitLab, JFrog, S3, PEM signer, GitLab MR notes | Turbo / pnpm / single-app graphs, npm / yarn, Sonar, Xray |

Decision by decision: the "Demo scope" column in [docs/adr/README.md](docs/adr/README.md). Known gaps:
[docs/lifecycle.html#gaps](docs/lifecycle.html#gaps).

## Validation on a sample monorepo

To test `cra` end to end it was run on **`acme-ui`**, a generated 49-project frontend monorepo (pnpm + Nx, Vite, Vitest,
Playwright), on gitlab.com with one self-hosted Docker runner (12 job slots). Wall time is pipeline created → finished,
**queue time included**, from the GitLab API.

| MR pipeline | Before: 8 serial stages | After: cra |
|---|---|---|
| p50 | 37.8 min (3 runs) | **4.6 min** (20-MR typical mix) |
| p90 | 38.6 min | 8.4 min |
| Time to first failure | 18.4 min | 0.9 min |
| Leaf change vs hub change | 37.8 vs 37.8 min | 3.7 vs 8.5 min |
| Without a merge train (every MR runs its affected e2e) | – | p50 5.2 min, p90 7.3 min |

How to read it:
- **Task durations are simulated.** Each task in `acme-ui` sleeps for a configured time before running the real tool, so a
  small repo behaves like a large one (cached tasks skip the sleep, like real work). The numbers show how the planner, cache,
  sharding and queueing behave. They are not a promise for your repo. The baseline is 3 runs.
- The tools, graph, cache protocol, runner and GitLab are real; JFrog, the cache server and S3 are mocks that follow the real
  wire contracts.
- Measured on cra 1.4.1 and earlier. The 1.5.0 release route is unit-tested but has not run on a real pipeline.
- Also exercised: a real merge train (it caught two MRs that were green alone but broke together), the cache server down,
  one-click rollback, and a tampered artifact being refused.

Pipeline ids, raw data, the scripts that produced them and everything that went wrong along the way: [docs/results](docs/results/README.md).
The measurements ran on a private GitLab project, so pipeline ids are not linkable.

## Documentation

| You are… | Read |
|---|---|
| New here | [Interactive walkthrough](https://karan95.github.io/ci-release-agent/) → [How cra works](docs/how-cra-works.html) · the general ideas in a [blog post](https://dev.to/karan_thakor_3af08bec88ef/the-fastest-ci-job-is-the-one-you-dont-run-2on8) |
| A team adopting it | [Migration guide](docs/migration-guide.md) · [Team workflow](docs/team-workflow.html) |
| Checking if it fits your repo | [Repo shapes](docs/repo-shapes.html): micro-frontends, Module Federation, SPAs, SSR, libraries |
| Sizing runners | [Execution and scale](docs/execution-and-scale.html) |
| Reviewing the design | [Architecture](docs/architecture.html) · [Lifecycle and known gaps](docs/lifecycle.html) · [ADRs](docs/adr/README.md) (27) · [Specs](specs/README.md) (11) · [Requirements](docs/requirements.md) · [Open questions](docs/open-questions.md) |

## Repository layout

```
├── packages/cra/             the CLI: planner, GitLab emitter, adapters, release flow, doctor (src/ + test/)
├── templates/fe-pipeline/    GitLab CI component (cra:plan → cra:run → cra:report)
├── images/cra-runner/        runner image: Playwright base + pnpm + cra
├── mocks/                    cache, JFrog, edge (nginx) and npm-proxy mocks that follow the real wire contracts
├── tools/                    sample-repo generator, MR replay, metrics report, evidence runs, docs link check
├── specs/                    one-page contract specs (SPEC-001 … SPEC-011)
└── docs/                     guides, architecture, ADRs, results
```

## Contributing

Issues and small PRs are welcome. Read [CONTRIBUTING.md](CONTRIBUTING.md) first: specs before code for contracts, tests
named after acceptance criteria, and honest "built or designed" labels in the docs.

## Licence and credits

[MIT](LICENSE) © 2026 Karansinh Thakor.

`cra` works with, but is not affiliated with or endorsed by, GitLab, Nx, JFrog, Playwright, Renovate or Sigstore; those names
belong to their owners. The remote cache in the sample setup is [Cacheiro](https://github.com/rerodrigues/nx-remote-cache-server),
an independent open-source (MIT) Nx cache server.
