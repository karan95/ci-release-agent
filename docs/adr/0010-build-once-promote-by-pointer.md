# ADR-0010: Build once in JFrog; promote and roll back by manifest pointer
- **Status:** Accepted (2026-11-30)

## Decision
- **Post-merge main** builds (never MR or merge-train cars, which can be removed, ADR-0015) publish each affected app as an **immutable** artifact in JFrog
  (`<component>/<version>/`, version = `YYYYMMDD.<pipelineIid>.0+<shortSha>`, OQ-13): bundle, `meta.json`, SBOM, signature (SPEC-004).
- Environments are manifests (SPEC-005). **Promotion = change a pointer** in the target env manifest to an
  existing artifact. Nothing is rebuilt.
- Flow, **amended 2026-12-04 (ADR-0027): one route to prod**; moving between environments is always a pointer change.
  - **Main:** checks → publish → sign → verify → release dev (automatic). It stops at dev and runs affected work only
    (ADR-0015, ADR-0023). Main pipelines have no promote jobs.
  - **Release candidate** (a pipeline on the default branch with `CRA_CANDIDATE=1`, builds nothing): promote staging
    (dev → staging, automatic) → full e2e on staging, Nx cache off → `record evidence` (signed record per version) →
    **promote prod** (manual, protected environment).
  - **Prod is gated by evidence:** `cra promote --to prod` refuses unless every pointer has signed, passing full-e2e evidence
    for exactly the set being promoted (SPEC-005 R-10). Rollback is exempt.
  - **Hotfix:** fix on main first, cherry-pick to `release/<x>` cut from the commit in prod. The `release/*` pipeline builds
    everything uncached → publish → sign → release staging → full e2e → record evidence → manual promote prod. Release
    branches are only for hotfixes.
- **Separation of duties for prod:** GitLab **deployment approvals** on the `prod` protected environment, with ≥ 1 approver
  from an allowed group who is **not** the MR author or the person who starts the deploy. Approvals are audited (ADR-0022).
  Fallback without Premium (OQ-20): a manual job restricted to a release-approver group, plus a `cra` check that the
  approver differs from the author.
- Promotion verifies signature and provenance first (ADR-0020); promotion to prod also checks the signed evidence (ADR-0027).
  Release branches are cut from the commit that is in prod and carry hotfixes only, promoted through the same evidence gate.
- Rollback = point back to the previous version (seconds, no build).

## Alternatives rejected
Rebuild per environment: the artifact you tested is not the artifact you ship.

## What would change my mind
Env-specific build-time config that cannot be moved to runtime config → per-env builds with provenance links.
