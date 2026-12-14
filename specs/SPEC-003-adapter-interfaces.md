---
id: SPEC-003
title: Adapter interfaces
status: Approved
implements: [REQ-X01, REQ-X03, REQ-X06]
decisions: [ADR-0002, ADR-0011, ADR-0016]
---
# SPEC-003: Adapter interfaces

## 1. Purpose
Everything external goes through one of these interfaces. The planner and CLI never import a concrete system.

## 2. Contract (TypeScript, indicative)
```ts
interface GraphProvider {            // nx | turbo | pnpm | single
  projects(): Promise<Project[]>;    // name, root, tags, type
  dependencies(): Promise<Edge[]>;
  affected(base: string, head: string): Promise<string[]>;
  runCommand(target: string, projects: string[], opts: RunOpts): string; // shell command for CI
}
interface CiEmitter {                // gitlab | github
  emit(plan: Plan): { path: string; content: string };
  context(env: NodeJS.ProcessEnv): CiContext;   // mr | merge-train | main | release | hotfix | nightly | renovate
  resolveBase(ctx: CiContext): Promise<string>; // last green main SHA etc.
}
interface ArtifactStore {            // jfrog | mock
  publish(a: ArtifactUpload): Promise<ArtifactRef>;   // MUST reject an existing version (immutability)
  get(ref: ArtifactRef): Promise<ArtifactMeta>;
  list(component: string): Promise<ArtifactMeta[]>;
}
interface CacheStats { hitRatio(window): Promise<CacheStatsResult> }   // cacheiro | mock (Nx talks to the cache directly)
interface Scanner   { scan(ctx): Promise<ScanResult> }                // sonar | xray | snyk | osv | gitleaks | none
interface Deployer  { upload(dir, prefix): Promise<string>; readManifest(env); writeManifest(env, m) } // s3
interface Notifier  { upsertComment(ctx, markdown): Promise<void> }   // gitlab-mr | github-pr | none
interface TaskDistributor { render(plan: Plan): Job[] }          // cra (GitLab shards, the only supported one) | nx-agents (design option, ADR-0002)
interface Signer    { sign(digest): Promise<Signature>; attest(provenance): Promise<Attestation>; verify(ref): Promise<VerifyResult> } // cosign-kms | cosign-file (mock) | jfrog
interface EventSink { publish(e: CloudEvent): Promise<void> }         // file | http | siem | none
```
- **R-1** Each interface has a **contract test suite** that every implementation (fake, mock-backed, real) runs.
- **R-2** Implementations are selected by config (SPEC-001) through a factory. No `if (mock)` in callers.
- **R-3** Network adapters: timeouts, bounded retries with backoff, and errors typed as `Unavailable | Rejected | Invalid`.
- **R-4** `CacheStats` and `Scanner` failures never fail the pipeline unless the gate config says so.

## 3. Acceptance criteria
- **AC-1** Given the fake and mock-backed `ArtifactStore`, when the contract suite runs, then both pass the same tests.
- **AC-2** Given `publish` of an existing version, then `Rejected` (immutability).
- **AC-3** Given `artifacts.provider: jfrog` with mock URL vs real URL, then no code path differs.

## Change log
| Date | Change |
|---|---|
| 2026-11-30 | Draft |
| 2026-11-30 | Approved (owner) |
