---
id: SPEC-001
title: release-agent.config.yml schema
status: Approved
implements: [REQ-X01, REQ-X11]
decisions: [ADR-0002, ADR-0003, ADR-0009, ADR-0012]
---
# SPEC-001: `release-agent.config.yml`

## 1. Purpose
The only file a team adds (besides one CI `include:`). Every field has a default; the minimal config is `version: 1`.

## 2. Contract
```yaml
version: 1
packageManager: pnpm                 # pnpm | npm | yarn
graph: { provider: nx }              # nx (only built). turbo | pnpm | single are designed (ADR-0002, ADR-0024): rejected until built
targets:                             # logical → repo task name
  lint: lint
  format: format
  typecheck: typecheck
  test: test
  build: build
  e2e: e2e
  contract: contract
  boundaries: boundaries            # slim ESLint pass: @nx/enforce-module-boundaries only (ADR-0006)
apps:
  selector: "tag:type:app"           # or explicit list
  outputDir: "dist/{projectRoot}"
  # libsConsumedFrom: source          # designed (OQ-29, SPEC-002 R-16): source | dist. Built today = source only. `dist` makes build apps need build libs
globalInputs: [pnpm-lock.yaml, nx.json, tsconfig.base.json, .gitlab-ci.yml, release-agent.config.yml]
docsOnly: ["**/*.md", "docs/**"]      # only these changed → minimal plan
parallelism:
  test: { maxShards: 4 }
  e2e:  { maxShards: 3 }
  balance: duration                  # designed: duration (from past JUnit timings) | round-robin (built, used until timings exist)
  targetShardMinutes: 4              # designed: aim for shards of about this length; maxShards stays the cap (ADR-0026)
runners:                             # designed (ADR-0026): runner tag per lane; built today = one runner-tag input for every job
  pools:
    light: { tag: fe-light, nodeMaxOldSpaceMb: 3072 }   # plan, lint, format, typecheck, test, secrets, report
    heavy: { tag: fe-heavy, nodeMaxOldSpaceMb: 6144 }   # build (+ preview upload)
    e2e:   { tag: fe-e2e,   nodeMaxOldSpaceMb: 6144 }   # e2e shards, Playwright image
    # warmStore (designed, ADR-0026 §3b), per pool: { dir: /cache/pnpm-store, mode: rw | ro, import: hardlink | copy }
    #   rw only on the protected pool until OQ-26; untrusted pools: ro, copy, store baked into single-use VMs
    #   (ro = read-only in effect: writes go to a layer discarded with the VM/pod, not a read-only mount)
e2e:
  mr: risk-based                     # smoke | risk-based | affected  (kill switch: set to affected)
  mergeTrain: affected
  release: full
  onDemandFull: true                 # manual "Run full e2e" job on MRs
  riskPaths: []                      # globs that force full affected e2e on an MR
  riskDependents: 10                 # touching a project with ≥ N dependents = high risk
distribution: cra                    # cra (only supported mode). nx-agents = design option only, not offered (ADR-0002)
mergeStrategy: auto                  # auto (merge-train if tier ≥ premium, else up-to-date; without a train MRs run affected e2e, SPEC-002 R-14) | merge-train | merged-results (Premium) | up-to-date (any tier: ff/semi-linear + pipelines must succeed)
mergeTrain:
  runnerTags: [train]
  maxParallelPipelines: 8            # GitLab 19.0+ project setting (max_pipelines_per_merge_train); doctor checks it
  maxConcurrentJobs: 40              # runner-pool cap (the only cap on GitLab < 19.0)
  baseMode: target                   # target (safe default) | previous-car (opt-in, after OQ-18 is verified)
fastRevert: { enabled: true }        # used with merged-results and up-to-date: red main → revert MR opened automatically
cache:     { provider: cacheiro, url: ${CRA_CACHE_URL}, tokenEnv: CRA_CACHE_TOKEN, writeOn: [main] }   # never mr or merge-train (ADR-0015)
artifacts: { provider: jfrog, url: ${CRA_ARTIFACT_URL}, repo: fe-generic-local, tokenEnv: CRA_ARTIFACT_TOKEN }
scanners:
  sonar:    { enabled: true, gate: merge }
  deps:     { provider: xray, when: deps-changed, gate: merge }   # xray | snyk | osv | none
  artifact: { provider: xray, gate: promote-prod }
  secrets:  { provider: gitleaks, gate: mr }
registry:                            # ADR-0018
  npm: ${CRA_NPM_REGISTRY}           # JFrog npm remote repo; public registries are rejected unless CRA_MODE=mock
  internalScopes: ["@acme"]
  minimumReleaseAgeDays: 3
privacy:                             # ADR-0017
  telemetry: off                     # sets NX_NO_CLOUD, DO_NOT_TRACK, TURBO_TELEMETRY_DISABLED
  allowedHosts: ["*.example.internal"]   # any configured URL outside this list fails validation
deploy:
  provider: s3                       # s3 (any S3-compatible: RustFS locally, AWS S3)
  previewBaseUrl: ${CRA_PREVIEW_URL}
  environments: [dev, staging, prod]
  manualApproval: [prod]
gitlab: { tier: free }               # default free = safe everywhere; acme-ui sets ultimate (ADR-0023, OQ-19)
signing:                             # ADR-0020
  provider: cosign
  keyRef: ${CRA_SIGNING_KEY_REF}      # kms://… (mock: file://…)
  required: true                     # promote refuses unsigned / unverifiable artifacts
promotion:                           # ADR-0010
  approvals: { prod: 1 }             # deployment approvals (Premium+) or approver-group job (fallback)
  approverGroups: [release-approvers]
  separationOfDuties: true           # approver ≠ MR author ≠ deployer
audit: { sink: siem, url: ${CRA_AUDIT_URL} }   # ADR-0022
retention: { mr: 7d, main: 30d }     # CI artifacts and traces
notify: { provider: gitlab-mr }      # gitlab-mr | github-pr | none
stages: {}                           # e.g. { contract: { enabled: false } }
```
- **R-1** Validated with Zod. Unknown keys are an error and point to the closest valid key.
- **R-2** `${VAR}` interpolation from the environment only. Secrets are **never** literal values (`tokenEnv` names a variable).
- **R-3** `cra config print` shows the resolved config with defaults; secrets are redacted.
- **R-4** `stages.<name>.enabled: false` removes a stage. The plan records that it was disabled (never silent).
- **R-5** Schema is versioned (`version`); breaking changes bump it and ship a `cra config migrate`.
- **R-6** Any configured URL outside `privacy.allowedHosts` fails validation (ADR-0017). `registry.npm` pointing at a public registry fails unless `CRA_MODE=mock`.

## 3. Acceptance criteria
- **AC-1** Given `version: 1` only, when resolved, then all defaults above apply.
- **AC-2** Given `cache.token: abc` (literal), then validation fails with "use tokenEnv".
- **AC-3** Given an unknown key `paralelism`, then the error suggests `parallelism`.
- **AC-4** Given `stages.contract.enabled: false`, then the plan has no contract jobs and lists `contract: disabled-by-config`.
- **AC-5** Given `cache.url: https://cloud.nx.app`, then validation fails with "host not in privacy.allowedHosts".
- **AC-6** Given `scanners.deps.provider: snyk`, then the Snyk adapter is used with no other change.
- **AC-7** Given `distribution: nx-agents`, then validation fails with "not supported: see ADR-0002" (design option only). If it is ever enabled, it also needs `NX_ENTERPRISE_URL` inside `privacy.allowedHosts`.
- **AC-12** Given `graph.provider: turbo` (or `pnpm`, `single`), then validation fails with "not built yet: only nx is supported (see ADR-0002)". An unbuilt provider must never be silently replaced by Nx.
- **AC-11** Given `runners.pools.e2e.tag: fe-e2e`, then every e2e job has `tags: [fe-e2e]` and `NODE_OPTIONS=--max-old-space-size=6144`, and other lanes keep their own pool tags. Without `runners`, every job uses the `runner-tag` input (today's behaviour).
- **AC-8** Given `mergeStrategy: merged-results`, then no merge-train rules are emitted and `fastRevert` is enabled.
- **AC-9** Given `gitlab.tier: free`, then the resolved config uses up-to-date + fast-revert, and doctor checks the merge method is fast-forward or semi-linear, the approver-group promote job, and the `cra:compliance` job, and lists each fallback.
- **AC-10** Given `signing.required: true` and no `keyRef`, then validation fails.

## Change log
| Date | Change |
|---|---|
| 2026-11-30 | Draft |
| 2026-11-30 | Approved (owner) |
| 2026-11-30 | Added registry, privacy, boundaries; Xray default scanner |
| 2026-11-30 | Added merge strategy, gitlab tier, signing, promotion approvals, audit, retention |
| 2026-12-01 | `mergeStrategy: up-to-date` added; Free tier resolves to it (merged-results pipelines are Premium, ADR-0023 corrected) |
| 2026-12-02 | `distribution: nx-agents` not supported (ADR-0002 amended); designed `parallelism.balance`, `targetShardMinutes` and `runners.pools` (ADR-0026), AC-7 changed, AC-11 added. Not implemented |
| 2026-12-02 | `resolveMergeStrategy` built (1.4.0); the resolved strategy sets the MR / main e2e tier (SPEC-002 R-14) |
| 2026-12-03 | Designed `runners.pools.<name>.warmStore` (ADR-0026 §3b). Not implemented |
| 2026-12-04 | AC-12 added: `graph.provider` other than `nx` is rejected until a provider is built (OQ-28). AC-7 is now enforced in code too |
| 2026-12-05 | Designed `apps.libsConsumedFrom: source \| dist` (OQ-29, SPEC-002 R-16). Not implemented |
