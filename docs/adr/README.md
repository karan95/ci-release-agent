# Architecture Decision Records

Format: Context → Decision → Alternatives rejected → Consequences → **What would change my mind**.
The last section is what you use when a decision is challenged.

| ADR | Decision | Status | Demo scope |
|---|---|---|---|
| [0001](0001-lightweight-spec-process.md) | Lightweight spec process: contracts only, one page each | Accepted | Built (process) |
| [0002](0002-graph-provider-nx-default.md) | Nx is the default graph/affected provider, behind an interface; tasks distributed by cra + GitLab only (amended) | Accepted | Built (Nx) · nx-agents designed only, not used |
| [0003](0003-remote-cache-cacheiro-readonly-mr.md) | Cacheiro remote cache; MRs read-only, protected main writes | Accepted | Built (RO/RW tokens, cache-down demo) · parity run designed |
| [0004](0004-planner-dynamic-child-pipelines.md) | A planner generates a dynamic child pipeline per change | Accepted | Built |
| [0005](0005-dag-and-cache-as-transport.md) | DAG (`needs:`), no stage barriers; outputs move via remote cache; shards sized by duration, Nx parallel inside each job (amended) | Accepted | Built (round-robin) · duration balancing designed |
| [0006](0006-fast-toolchain.md) | Oxlint + Oxfmt (Prettier-identical output) + small ESLint pass; native TS optional | Accepted | Built (Oxlint + Oxfmt + small ESLint pass) · tsgo designed |
| [0007](0007-composed-static-preview.md) | Composed static preview: build only affected apps, reuse the rest | Accepted | Built |
| [0008](0008-e2e-tiering-and-sharding.md) | E2E tiers (risk-based MR, on-demand full, train affected-full) + safety nets | Accepted | Built (smoke + risk-based + kill switch) |
| [0009](0009-security-scans-side-lanes.md) | SonarQube + JFrog Xray + gitleaks as side lanes; Snyk optional | Accepted | Partial: gitleaks built · Sonar/Xray stub lanes |
| [0010](0010-build-once-promote-by-pointer.md) | Build once in JFrog; promote and roll back by manifest pointer | Accepted | Built (promote/rollback; single route in 1.5.0, see ADR-0027) · approvals designed |
| [0011](0011-mocks-emulate-wire-contracts.md) | Mocks emulate real wire contracts; mock → real by config | Accepted | Built |
| [0012](0012-fail-safe-planner.md) | Fail-safe planner: when unsure, run everything | Accepted | Built |
| [0013](0013-local-hooks-ci-authoritative.md) | lefthook locally for fast feedback; CI stays authoritative | Accepted | Built (lefthook config) |
| [0014](0014-renovate-strategy.md) | Renovate: group, schedule, limit, separate pool, developer merges, nightly rebase (amended) | Accepted | Designed (renovate.json + slide) |
| [0015](0015-merge-trains.md) | Merge trains: per-car delta, no cache writes or publish from cars, capped pool | Accepted | Proven on a real train (trial, 2026-12-02): car caught a semantic conflict; cars 0.8–6.7 m |
| [0016](0016-idp-compatible-contracts.md) | Artifact, manifest, and event contracts stay IDP-compatible | Accepted | Built (schemas + events to file) |
| [0017](0017-private-network-zero-egress.md) | Private network: no outbound internet, no SaaS, telemetry off, protected runners | Accepted | Partial: env vars set · egress check designed |
| [0018](0018-dependency-supply-chain.md) | Dependency supply chain: single registry, release age, no install scripts | Accepted | Partial: .npmrc + onlyBuiltDependencies |
| [0019](0019-runner-warmth-levels.md) | Runner warmth levels: A pre-baked (default), B warm pool (option), C protected only | Accepted | Level A built · B/C designed |
| [0020](0020-artifact-signing-and-provenance.md) | Signing (KMS-backed cosign) + SLSA provenance; signed in a separate job; verified at promotion | Accepted | Built (cosign local key, tamper demo) |
| [0021](0021-pipeline-hardening.md) | Pipeline hardening: enforced scan policies, CI-config protection, ephemeral isolated runners | Accepted | Designed |
| [0022](0022-audit-and-test-data-hygiene.md) | Audit trail to SIEM + evidence export; synthetic test data, masked traces, retention | Accepted | Designed |
| [0023](0023-tier-aware-features-with-fallbacks.md) | Tier-aware features: each paid GitLab feature has a named fallback | Accepted | Partial: merge-strategy fallback built; without a train MRs run affected e2e (1.4.0) |
| [0024](0024-toolchain-versions-and-tool-adapters.md) | Other toolchain versions (image catalog, per-lane images) and other tools (provider and package-manager adapters), on request | Proposed | Designed (the `image` input exists today) |
| [0025](0025-merge-safety-profiles-and-main-recovery.md) | Merge safety profiles (strict · balanced · throughput) chosen at setup; red main → retry once, stop the line, auto-revert; prod never rolled back by a main failure; recovery without a train (Free) designed; prove the train path once with a trial | Proposed | Designed (the no-train e2e rule is built in 1.4.0) |
| [0026](0026-execution-and-runner-capacity.md) | Execution and runner capacity without a vendor orchestrator: who decides what, pools per workload, autoscaling, capacity model, very large repos | Proposed | Partial: shard caps, nxParallel, one runner tag built · pools, balancing, capacity report designed |
| [0027](0027-single-release-route.md) | One release route: main stops at dev; a release candidate runs the full e2e on staging and records signed evidence; prod needs that evidence; release branches only for hotfixes | Accepted | Built in cra 1.5.0, unit-tested · real pipeline run pending |
