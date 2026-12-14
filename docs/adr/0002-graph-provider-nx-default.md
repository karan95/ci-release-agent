# ADR-0002: Nx is the default graph provider, behind an interface
- **Status:** Accepted (2026-11-30) · amended 2026-12-02 (task distribution: cra only; nx-agents kept as a design option, not used)

## Context
Skipping work safely needs an accurate project graph and change detection. Nx is the most widely used graph and change-detection tool in JavaScript monorepos, which keeps adoption cost low.
Other teams may use Turborepo, plain pnpm workspaces, or a single app.

## Decision
`GraphProvider` interface (SPEC-003) with an **Nx** implementation first: `nx show projects --affected --json`,
`nx graph --file`, and Nx task hashing/caching. The planner consumes only the interface.
Later implementations: `turbo`, `pnpm` (workspace graph from `package.json`), and `single` (graph of one).

**Task distribution: cra and GitLab, never a vendor orchestrator.** `distribution: cra` is the only supported mode. The planner
turns the one Nx graph into a child pipeline of sharded jobs; GitLab schedules them on our runners, and jobs share outputs through
Cacheiro (ADR-0005). How the work is split, sized and scaled is in ADR-0026.

**Nx Agents stays a design option only** (`distribution: nx-agents`, SPEC-001/SPEC-002 R-11, not built, not offered to teams).
It would let Nx assign tasks to agents while they run, and cra would keep context, mode, e2e tier, preview, publish and promote.
It is not used because, in a security-sensitive environment, it adds:
- a third-party orchestrator that sees every task, its inputs and outputs, and holds its own cache next to Cacheiro (ADR-0003);
- a second control plane to harden, patch and audit, with its own access model outside GitLab protected runners (ADR-0021);
- a licence and an outbound dependency that conflicts with ADR-0017, even in the single-tenant form.

## Alternatives rejected
- **Custom graph and hashing:** rebuilds what Nx does well, and carries a correctness risk.
- **Hard-wire Nx in the planner:** blocks adoption by non-Nx repos (REQ-X01).
- **Nx Agents / Nx Cloud as the distributor:** see above. Dynamic scheduling is the one thing we give up; ADR-0026 covers how
  we get most of it back (duration-balanced shards, Nx parallelism inside each job, workload runner pools).

## Consequences
- Work is assigned to jobs **before** the pipeline starts, not while it runs. A badly balanced shard is the slowest job, so balance
  matters: shards are packed by past duration (SPEC-002 R-5, designed), and each job runs several Nx tasks in parallel.
- `NX_DAEMON=false` in CI. Base SHA must be resolved correctly (SPEC-002).

## What would change my mind
A repo where duration-balanced static shards still miss the target (for example, hundreds of affected projects per typical MR
with long dependency chains) **and** security approves a fully self-hosted distributor. Then first evaluate a self-hosted pull-based
worker queue (ADR-0026, idea), and Nx Agents second.
