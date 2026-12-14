# cra: Development

> Part of the cra lifecycle docs: **Development** · [Testing](testing.md) · [Deployment](deployment.md) · [Rollback](rollback.md) · [one-page HTML version](lifecycle.html)

- **Covers:** how to change ci-release-agent (cra) itself: set up, change, version, hand over to release.
- **Version described:** cra 1.5.0 (2026-12-04). Each item is marked ✅ built, 🟡 partial or 📐 designed only (ADR or spec, no code).
- **Not covered:** how a frontend team adopts cra. See the [migration guide](migration-guide.md) and [how cra works](how-cra-works.html).
- **Review:** each team has a checklist in §9.

## 1. What you are changing

cra is one TypeScript CLI plus one GitLab CI component. It plans the CI work for a change and emits a child pipeline.
Then it runs each job (deploy, publish, sign, release, promote, record evidence, rollback) as its own CI job. There is no server, database or daemon.

| Part | Path | What it is | Ships as |
|---|---|---|---|
| CLI | [packages/cra/src/](../packages/cra/src/) | `cli.ts` with 12 commands: plan, doctor, cache-check, mr-report, deploy, publish, sign, release, promote, evidence, rollback, keygen | Inside the runner image |
| Planner | `planner.ts` | Pure function: context + config + graph + changed files → plan (SPEC-002) | CLI |
| Emitter | `emit/gitlab.ts` | Plan → GitLab child pipeline YAML (SPEC-006) | CLI |
| Adapters | `graph/nx.ts`, `adapters/s3.ts`, `adapters/jfrog.ts`, `adapters/signer.ts`, `notify.ts` | Every external system sits behind an interface (SPEC-003) | CLI |
| Config | `config.ts` | Zod schema of `release-agent.config.yml` (SPEC-001) | CLI |
| CI component | [templates/fe-pipeline/template.yml](../templates/fe-pipeline/template.yml) | 3 parent jobs: `cra:plan`, `cra:run` (trigger), `cra:report` | Git tag → GitLab CI/CD catalog |
| Runner image | [images/cra-runner/Dockerfile](../images/cra-runner/Dockerfile) | Playwright 1.65.1 base + pnpm 11.28.5 + the CLI | `cra-runner:<version>` |
| Mocks | [mocks/](../mocks/), [docker-compose.yml](../docker-compose.yml) | Local stand-ins that speak the real wire contracts (ADR-0011) | Dev only |
| Tools | [tools/](../tools/) | acme-ui generator, MR replay, metrics report, evidence runs | Dev only |

The sample consumer repo `acme-ui` is generated into `examples/acme-ui/` (its own git repo, gitignored here).

## 2. Rules that apply to every change

These come from [RULES.md](../RULES.md). A reviewer can block an MR for breaking any of them.

1. **Specs before code.** A change to a contract needs its spec in `Approved` first: config, plan output, adapter
   interfaces, artifact metadata, environment manifest, CI template or mocks. If the spec is wrong, fix the spec
   first and add a change-log line. Internal code needs no spec.
2. **Source of truth:** accepted ADRs, then approved specs, then [requirements](requirements.md). Record any conflict in
   [open-questions.md](open-questions.md).
3. **Generic by default.** Never hard-code acme-ui, Nx, GitLab, JFrog or Cacheiro into planner logic. They go behind an
   adapter chosen by config.
4. **Fail safe.** If the planner is unsure, it runs everything (ADR-0012). It never skips a check silently. Every choice
   it makes goes into the plan's `reasons`.
5. **Non-disruptive.** Every feature must be adoptable in shadow mode and removable by deleting one `include:`. Never
   change artifact names, versions or release-branch behaviour without a dual-run path (SPEC-008).
6. **Hygiene.** No SaaS endpoints, telemetry or external bots (ADR-0017). No secrets, real hostnames or company names in
   the repo: use `*.example.internal` and `.env.example`.

## 3. Set up

| Need | Version | Why |
|---|---|---|
| Node | ≥ 26 (`engines`) | Runs the TypeScript sources directly. There is no build step |
| pnpm | 11.28.5 (`packageManager`) | Workspace + lockfile |
| Docker | Any recent version | Local stack and the runner image |

```sh
pnpm install                              # workspace deps (yaml, zod; dev: typescript, vitest)
pnpm test && pnpm typecheck               # 67 tests, strict tsc: both must pass before you start

cp .env.example .env                      # placeholder values for mock mode only
docker compose up -d                      # S3 (RustFS), edge (nginx), mock-cacheiro, mock-jfrog, npm-proxy, gitlab-runner
scripts/register-runner.sh                # once: registers the runner to your GitLab project (token from .env)

node tools/acme-ui-generator/generate.ts --out examples/acme-ui --pipeline optimised   # 49-project sample repo
```

Host ports are bound to 127.0.0.1 only: edge 18080, S3 19000/19001, cacheiro 18090, jfrog 18081, npm-proxy 14873.
Inside the stack, every service has a `*.example.internal` name on the `cra-net` network. CI jobs join the same network.

**TypeScript rule:** `erasableSyntaxOnly` is on, because Node strips types and doesn't compile them. So: no `enum`, no
`namespace`, no parameter properties, and `import type` for types only.

## 4. The inner loop

Most changes can be checked without pushing anything:

```sh
cd examples/acme-ui
# What would cra plan for this change? (--files = dry run, no git base needed)
node ../../packages/cra/src/cli.ts plan --files libs/design-tokens/src/index.ts --out .cra
cat .cra/plan.json                        # mode, reasons, jobs, shards
cat .cra/child-pipeline.yml               # exactly what GitLab would run

node ../../packages/cra/src/cli.ts doctor # readiness checks (exit 1 on any ⛔)

# Release flow against the local mocks (from outside cra-net, pass the host endpoints)
node ../../packages/cra/src/cli.ts keygen --out ../../.cra-keys
node ../../packages/cra/src/cli.ts deploy preview --apps @acme/shell,@acme/checkout --id local \
  --endpoint http://127.0.0.1:19000
```

`plan()` is deterministic (SPEC-002 AC-8): the same inputs always give the same plan. So a planner bug can always be
reproduced from `plan.json` and the list of changed files.

## 5. Where a change goes

| You want to… | Spec first | Code | Tests (§[Testing](testing.md#3-what-to-test-for-each-kind-of-change)) |
|---|---|---|---|
| Add or change a config key | SPEC-001 | `config.ts` (Zod, strict objects, defaults) | `SPEC-001/AC-n` in `planner.test.ts` |
| Change what runs for a change | SPEC-002 | `planner.ts` | Planner tests + MR replay on GitLab |
| Add a job kind (e.g. a new scan lane) | SPEC-002 + SPEC-006 | `JobKind` in `planner.ts`, a `case` in `emit/gitlab.ts` | Planner + emitter tests + one real pipeline |
| Add a CI context (e.g. a new branch type) | SPEC-002 R-1 | `context.ts` (detection only, pure) | Context case in planner tests |
| Add a real backend (e.g. Artifactory → another store) | SPEC-003 | New file in `adapters/`, same interface | Same tests against the mock and the real backend |
| Change artifact metadata or the env manifest | SPEC-004 / SPEC-005 | `release.ts` | `release.test.ts`, plus a dual-run path |
| Change the parent CI jobs or inputs | SPEC-006 | `template.yml` | Real pipeline on acme-ui |
| Add a doctor check | SPEC-008 §3 | `doctor.ts` (⛔ blocks, ⚠️ advice, ℹ️ info) | Run on acme-ui + one non-Nx repo |
| Change a mock | SPEC-007 | `mocks/*` (must stay wire-compatible with the real API) | Real client against the mock |

Commit and MR titles name the spec or requirement, e.g. `feat(cra 1.3.0): stop on first failure (SPEC-009 R-2)`.
Test names start with the acceptance criterion they prove, e.g. `SPEC-002/AC-4: renovate lockfile change → affected`.

## 6. Versioning

cra uses semver (SPEC-006 R-8). **The CLI, the image and the component always share one version number:**
`fe-pipeline@1.5.0` runs `cra-runner:1.5.0`, which contains `@cra/cli` 1.5.0.

| Change | Bump | Example |
|---|---|---|
| Bug fix, no change to inputs, job names, config or artifacts | Patch | 1.3.1 → 1.3.2: cache outage fails open |
| Change to what runs by default, config compatible | Minor | 1.3.2 → 1.4.0: without a merge train, MRs run affected e2e |
| Bug fix in what gets checked | Patch | 1.4.0 → 1.4.1: main compares with the last green main commit |
| Change to how a release reaches prod, config compatible | Minor | 1.4.1 → 1.5.0: one release route; prod needs signed full-e2e evidence (ADR-0027) |
| New optional config key, new job, new default that is safer | Minor | 1.3.0: stop on first failure, flake detection |
| Removed input or config key, renamed job, changed artifact path or version format, or a default that runs less | Major + migration note | None yet |

Today the version is typed by hand in five places. A release MR changes all five:

| File | Field |
|---|---|
| `packages/cra/package.json` | `version` |
| `package.json` | `scripts.image` tag |
| `images/cra-runner/Dockerfile` | `LABEL org.opencontainers.image.version` |
| `templates/fe-pipeline/template.yml` | `inputs.image.default` |
| `packages/cra/src/cli.ts` | Fallback image in `cra plan` |

How the version reaches teams is in [Deployment §A](deployment.md#part-a-releasing-cra-to-teams).

## 7. Toolchain versions

cra pins only what it ships: Node and Playwright browsers (image base), pnpm and gitleaks. Everything else (Nx, Vite,
Vitest, TypeScript, Oxlint…) comes from the team's own lockfile. Other versions and tools on request: ADR-0024 (Proposed).
Every pinned version must be at least 3 days old (ADR-0018, `minimumReleaseAge`).

## 8. Known gaps (development)

| Gap | Effect | Planned fix |
|---|---|---|
| 🟡 **cra has no CI of its own.** Tests run locally before a tag (SPEC-006 R-8 asks for CI) | A release depends on the person tagging it | A `.gitlab-ci.yml` here: test + typecheck + image build + one acme-ui run, then tag |
| 🟡 Version typed in 5 places | Easy to ship a component that points at an old image | Read it from `package.json` at image build; one check in CI |
| 🟡 Config accepts options that aren't built (`graph.provider: turbo/pnpm/single`, `packageManager: npm/yarn`) | A team can pick one and get Nx + pnpm anyway | Reject unbuilt values with a clear error until built |
| 📐 No adapter factory (SPEC-003 R-2) or shared contract test suite (AC-1) | `cli.ts` calls `nxGraph()`, `jfrog()` and `s3Client()` directly | Factory chosen by config; one contract suite run against every adapter |

## 9. Review checklist

| Team | Check |
|---|---|
| **Platform / CI** | §2 rules are enforceable in MR review. §6 bump rules match what you'd expect from a CI component you depend on |
| **FE teams** | §5 tells you where to ask for a change (a config key, a job, a doctor check). Nothing here needs your repo to change |
| **Security** | §2.6 hygiene rules. §7: cra pins only what it ships. §8: the release depends on one person until cra has its own CI |
| **SRE** | No runtime service to run: the CLI exists only inside CI jobs. Local stack (§3) is dev-only |
