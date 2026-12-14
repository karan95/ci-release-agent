# ADR-0024: Other toolchain versions and other tools, on request
- **Status:** Proposed (2026-12-01). Designed only, not built.

## Context
The baseline toolchain is pnpm, Vite, Vitest, Playwright and TypeScript, but their versions are not fixed. As an IDP capability (REQ-X01), the
framework also has to serve repos that don't match the reference setup: other versions, a monorepo tool other than Nx, or other
test and build tools. Teams must not be blocked while support is added: they stay on their old pipeline until it ships.

**What is actually tied to a version** (found while building acme-ui):

| Tool | Where its version comes from | Limit set by cra |
|---|---|---|
| Vite, Vitest, TypeScript, ESLint, Oxlint, Oxfmt | The repo's own devDependencies, run through `pnpm exec` / Nx | None. Only tool-to-tool limits inside the repo (TypeScript 7 needs Nx and typescript-eslint support) |
| Nx | The repo's devDependency | Must provide `nx show projects --json`, `nx affected` and the self-hosted remote cache API |
| pnpm | The image's global pnpm, which can switch to the repo's `packageManager` version | None in practice |
| **Node** | **The image** | Major version must match the repo's `engines.node` |
| **Playwright browsers** | **The image** | Must match `@playwright/test` exactly |

So the version problem is mostly an image problem, plus a few adapter gaps for other tools.

## Options for other versions
| # | Option | How it works | For | Against |
|---|---|---|---|---|
| A | **Golden image catalog** | Platform publishes a small, pinned set: `cra-runner:<cra>-node<N>-pw<x.y>`. Each image is rebuilt weekly, scanned and signed. The config declares `toolchain: { node: 24, playwright: 1.65 }` and the template picks the image. `cra doctor` reads `package.json` and names the right image or reports a mismatch | Fast (pre-baked, cached on runners), scanned, reproducible | The matrix grows, so it needs a support policy |
| B | **One image per lane** | A slim Node image for lint, typecheck, test and build; the Playwright image only for e2e. The planner sets `image` per job (the emitter already does this for gitleaks) | Smaller pulls; the Playwright version matters in one lane only | Two images to keep in step |
| C | **Install on demand** | Base image plus `playwright install chromium` in the e2e job, with the browser cache keyed on the Playwright version and downloaded through the internal mirror (`PLAYWRIGHT_DOWNLOAD_HOST` → JFrog generic remote) | Any version, no new image | +30–90 s on a cold cache; needs the mirror (no internet) |
| D | **Team-owned image** | `FROM cra-base:<cra>` adds the team's tools. The image contract: cra at `/opt/cra`, non-root, no secrets. It's built by the platform image pipeline (scanned and signed) and passed as the `image` input | Unblocks unusual stacks today (the `image` input already exists) | The team owns the upkeep; it can drift |
| E | Hermetic toolchain managers (mise, Nix, devbox) | Toolchain declared in the repo, resolved per job | Exact reproducibility | Learning curve, big caches, slow cold starts. Not now |

**Proposed:** use A + B as the default, keep D as the escape hatch (it works today), and use C only for the long tail.
**Support policy:** the current and previous Node LTS, plus the last two Playwright minor versions. Older combinations go through D or C.

## Options for other tools (adapters behind existing interfaces)
The planner only sees `GraphProvider` (ADR-0002, SPEC-003). The emitter only uses an install step, targets and JUnit
reports. Each new tool is one adapter.

| Need | Interface | Built | Design when requested |
|---|---|---|---|
| Monorepo graph | `GraphProvider`: `projects`, `affected`, `runCommand` | Nx | **Turborepo:** `turbo ls --affected` / `turbo query` for the graph, and `turbo run --filter=…` for tasks. The cache uses Turbo's remote cache API, so Cacheiro (or a compatible server) must serve it; verify before committing. **pnpm workspaces only:** `pnpm list -r --json` for the graph and `pnpm --filter "...[<base>]"` for affected, but there's no task cache. The cheapest path is adding an `nx.json`, because Nx runs on plain pnpm workspaces without `project.json` files. **Single app:** one project; the plan is "all" or "docs-only" |
| Package manager | Install adapter: install command, lockfile, store path, cache key | pnpm | **npm:** `npm ci`, cache `~/.npm`. **yarn (berry):** `yarn install --immutable`, cache `.yarn/cache`. Release-age and install-script controls differ per manager; where one is missing, enforce it at the registry proxy |
| Unit tests | Target name + JUnit report | Vitest | **Jest:** map the target and add `jest-junit`. The MR comment and flake detection read JUnit, so nothing else changes |
| Build | Target name + declared outputs | Vite | **webpack / rspack:** works if the outputs are declared; deploy reads the app's output dir |
| E2E | e2e lane, image, JUnit | Playwright | **Cypress:** its own image, a different sharding flag, and flake parsing from its JUnit |
| CI system | Emitter | GitLab | **GitHub Actions:** a reusable-workflow emitter with the same plan |

## How "on request" works
1. A team asks and runs `cra doctor`. The report names what is missing (image, provider or package manager).
2. Platform adds the adapter or image, plus a **fixture repo** for that stack (a generator variant, like acme-ui) in CI.
3. Acceptance: the SPEC-002 planner tests pass with the new provider, `cra doctor` checks the new stack, and an evidence run on the fixture repo shows the p50 target.
4. It ships in a minor `fe-pipeline` release. The team pins it and starts at stage 0 of the migration guide.

In the IDP, the image catalog and the adapter list are shown as a compatibility scorecard per repo, from `cra doctor`. New repos pick a supported toolchain when they're scaffolded.

## What would change my mind
If more than about a third of repos need team-owned images (D), the catalog is too narrow and should grow. If the image matrix
passes about 6 images, switch the e2e lane to C (install on demand) and keep only Node-major images.
