# ADR-0021: The pipeline is an attack surface (enforced policies, CI-config protection, runner isolation)
- **Status:** Accepted (2026-11-30)

## Context
An MR can edit `.gitlab-ci.yml` and remove its own scans. A shared Docker-socket runner lets one job reach others.
Both are classic CI attacks.

## Decision
**1. Enforced security jobs (projects cannot remove them)**
- GitLab Ultimate **pipeline-execution / scan-execution policies** (managed in a separate security-policy project) inject
  gitleaks, Xray, and SonarQube jobs into every pipeline, whatever the project config says.
- Fallback without Ultimate (OQ-19): a required `cra:compliance` job that checks the mandatory lanes ran; **CODEOWNERS** on
  `.gitlab-ci.yml`, `release-agent.config.yml`, `nx.json`, `.npmrc`, lockfile, with the security team as required approvers.

**2. CI-config protection**
- The CI component is pinned to a **version** (`@1.4.2`) from a protected project; `cra doctor` flags `@main` / unpinned includes.
- Changes to CI files force a full plan (ADR-0012) and need CODEOWNERS approval.

**3. Runner isolation**
| Pool | Runs | Isolation |
|---|---|---|
| `mr`, `train`, `renovate` | Unmerged code | **Ephemeral VM or Kubernetes pod per job** (docker-autoscaler / instance / k8s executor); **no shared Docker socket, no privileged mode, rootless**; egress deny-by-default; no protected variables |
| `protected` | main, release, `cra:sign`, `record evidence`, promote | Separate machines; only protected branches/tags; holds write/publish/sign rights via short-lived OIDC tokens |

- Level C warm runners (ADR-0019) only ever on `protected`.
- **Start-up budget:** isolated MR/train jobs must start in **< 15 s** (the MR critical path has about 5 jobs in sequence).
  Use **Kubernetes pod per job** with images cached on nodes (preferred), or a **warm pool of pre-booted, single-use VMs**
  (ADR-0019 level B). A cold VM per job (30–90 s each, +3–5 min per MR) is ruled out for MR and train paths.

## Alternatives rejected
Trust project config and shared runners: easiest, and the first thing a red team tries.

## What would change my mind
None for isolation. For policies: if the organisation has no Ultimate, the fallback in §1 is accepted, and the gap is written down.
