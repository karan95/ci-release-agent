# Contributing

Thanks for looking at `cra`. It is an experimental reference implementation: small contributions, bug reports and
questions are all welcome. The rules below keep the project consistent.

## Ground rules

These are the same rules the maintainers (and AI coding agents) follow; the full text is in [RULES.md](RULES.md).

1. **Specs before code, but lightly.** Code that implements a contract (config, plan output, adapters, artifact metadata,
   environment manifest, CI template, mocks) needs its spec in status `Approved` in [specs/README.md](specs/README.md).
   Internal code needs no spec. If a spec is wrong, change the spec first (add a one-line change-log entry), then the code.
2. **Name tests after acceptance criteria**, e.g. `SPEC-002/AC-04: lockfile change forces full plan`.
3. **Reference the spec or requirement** in commits and PRs, e.g. `SPEC-002` or `REQ-B03`.
4. **Generic by default.** Do not hard-code the sample repo (`acme-ui`), Nx, GitLab, JFrog or Cacheiro into planner logic.
   External systems sit behind adapter interfaces and are chosen by config.
5. **Fail safe.** An unknown or ambiguous situation makes the planner run everything. Never skip a check silently.
6. **Non-disruptive adoption.** A feature must work in shadow mode (non-blocking) and be removable by deleting one `include:`.
7. **Hygiene.** No secrets, real hostnames, company names, telemetry or SaaS endpoints. Use `*.example.internal` and `.env.example`.
8. **Requirement IDs are permanent.** Deprecate instead of renumbering.
9. **Say what is built and what is only designed.** Docs mark each claim as built, unit-tested, measured or designed only.

## Getting started

```sh
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
```

Node 26 (see `engines`) and pnpm 11.28.5 are needed. The local stack (`docker compose up -d`) is optional and only needed for the
end-to-end demos (see [docs/development.md](docs/development.md)).

## Pull requests

- Keep a PR to one change. Include tests; run `pnpm typecheck && pnpm test` first.
- For a decision that changes behaviour, add or amend an ADR in `docs/adr/` and say so in the PR.
- Be honest in the docs: do not describe something as measured or proven unless it was.

## Reporting a security problem

Please open a private security advisory on GitHub instead of a public issue.

## Licence

By contributing you agree your contribution is licensed under the [MIT licence](LICENSE).
