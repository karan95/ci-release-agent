> **Before you paste (delete this block first):**
> 1. Publish the dev.to version first and copy its public URL.
> 2. Easiest: in Medium open *medium.com/p/import*, paste the dev.to URL. Medium then sets the canonical link for you.
> 3. If you paste this text instead: *Story settings (⋯) → Advanced settings → Customize canonical link*, and paste the dev.to URL.
> 4. Medium has no tables, so the results are bullets here. Pick tags in Medium (max 5): DevOps, Software Engineering, Web Development, CI CD, Monorepo.
> 5. Images: the importer copies them from dev.to. If you paste instead, upload `blog/images/medium-cover.png` (top) and `blog/images/medium-ci-before-after.png` (results section). These are sized for Medium's narrow column; the dev.to images are not with the + button in the editor.

---

# The Fastest CI Job Is the One You Don’t Run

![The fastest CI job is the one you don't run. MR pipeline p50 fell from 37.8 to 4.6 minutes on a sample monorepo.](https://raw.githubusercontent.com/karan95/ci-release-agent/main/blog/images/medium-cover.png)

Most slow CI pipelines have the same problem, and it isn't slow tools. They do the same work for every change.

Rename a variable in one leaf package, and the pipeline lints, type-checks, tests and builds everything, then runs the whole end-to-end suite against a preview. Change the lockfile and it does exactly the same thing. The pipeline has no idea what changed, so it assumes the worst, every time.

That costs you twice. It makes the pipeline slow. And because it's slow, people stop trusting it, re-run it, and wait for green on changes that couldn't have broken anything.

This post is a field guide to fixing that. It's tool-agnostic: five levers, in the order I'd pull them, how to measure whether they worked, and the traps I fell into. Near the end there's a real test case, with numbers and an honest note about what those numbers do and don't prove.

## Before you optimize: measure three things

If you optimize without these, you'll optimize the wrong stage.

1. **Stage timings, run serially.** Run the pipeline once with no cleverness and write down each stage. In my baseline, three stages (test, build, e2e) were two thirds of the total. Install, the usual suspect, was 0.3 minutes.
2. **Time to first failure.** Total time matters less than how fast the author learns something broke. A 20-minute pipeline that fails at minute 1 beats a 12-minute one that fails at minute 11.
3. **p50 and p90 of real merge requests, queue time included.** Not the best case. The best case is a leaf change on an empty runner. Your engineers live in the middle of the distribution, and in the queue.

## Lever 1: know what changed (and fail safe when you don't)

The biggest win is also the simplest idea: **only run the work that the change can affect.**

Per-job path rules (`rules: changes:` in GitLab, `paths:` in GitHub Actions) are the usual first attempt, and they run out of road fast. They match file paths. They don't know that 31 other packages depend on the file you touched, so you either miss work or write the rules by hand and watch them rot.

What scales is a **planner** that reads the project dependency graph (Nx, Turborepo and pnpm all expose one) and the change set, and decides what to run. This is real output (trimmed) for a change to a shared library:

```
plan: mode=affected affected=31
  reasons: affected: 31 of 49 projects; risk: dependents>=10 (design-tokens)
  - lint
  - typecheck 1/3 (8)   - typecheck 2/3 (7)   - typecheck 3/3 (7)
  - test 1/4 … 4/4
  - build libs, build apps 1/3 … 3/3, deploy preview
  - e2e affected 1/3 … 3/3
```

A docs-only change produces a minimal plan. And here is the rule that makes the whole idea safe enough to trust:

> **When the planner can't be sure, it runs everything.**

A missing base commit, a graph error, a changed lockfile or CI file, a nightly build: full plan. A slow pipeline is annoying. A skipped check that lets a break reach main destroys trust in the entire system. Make "unsure" the expensive path, never the silent one, and make every plan say *why* it chose what it chose.

## Lever 2: stop queueing work behind work

Classic pipelines run in stages: everything in stage 1 finishes before anything in stage 2 starts. That's a barrier, and barriers waste time. Typecheck doesn't need to wait for lint.

Use a dependency graph (`needs:` in GitLab, `needs` in GitHub Actions) and start every independent job at once. Then:

- **Shard** the slow stages: split the test, typecheck and e2e work into a few parallel jobs rather than one long one.
- **Fail fast.** On the first failure, cancel the rest, and still post one comment saying what broke. This is what fixes time to first failure.

One trap hides here: the more you parallelize, the more you're limited by runner capacity. Past a point you're not making the pipeline faster, you're making it queue. Count queue time in your numbers.

## Lever 3: reuse what you've already computed (and keep the cache honest)

If a task's inputs haven't changed, don't run it, fetch the result. Remote task caches (Nx, Turborepo) do exactly this, and for a typical merge request most tasks are unchanged since main.

The part people skip is the trust model. A cache is shared state that everyone's builds trust. **Whoever can write to it decides what everyone else runs.** If any merge request can write, a malicious or buggy MR can poison the cache and ship its output into other pipelines. This is the cache-poisoning class of problem behind a published vulnerability in Nx's old self-hosted cache packages (CVE-2025-36852).

The fix is cheap: **only your protected main branch writes. Merge requests get a read-only token.** Add two more habits:

- Decide what happens when the cache server is down. Assume nothing: test it. (Nx, in my case, does not fail open. It errors. More on that below.)
- Run an uncached build now and then (nightly, release) so a stale or poisoned entry can't hide forever.

## Lever 4: test at the right depth

End-to-end tests are the slowest and flakiest stage, and running all of them on every merge request is rarely worth it. Tier them:

- **Smoke** on a typical MR: a handful of tests that prove the app boots and the main path works.
- **Affected** when the risk is higher: the change touches something with many dependents, or the e2e tests themselves.
- **Full** before production, once, on the environment that production will actually get.

And for the preview environment: build only the apps the change affects, and take the rest from your dev environment. You get a realistic composed preview without rebuilding the world.

Be careful about what *stops* being tested. If you take full e2e off merge requests, something later must run it. If there's no merge train, the MR is the last gate and has to run the affected suites itself. I found a hole here; it's in the test case below.

## Lever 5: never rebuild what you already tested

If staging and production each rebuild the app, then what you tested is not what you ship. The fix is to **build once, then move a pointer**: publish an immutable artifact from main, verify it (signature, checksums, which branch built it), and promote that *same artifact* from dev to staging to prod by changing a manifest entry. Rollback is the same operation backwards, and takes seconds, because nothing is rebuilt.

If you want production gated on the full test run, record the result as signed evidence bound to the exact versions that were tested, and make the production promotion refuse without it.

## A test case: a 49-project monorepo

I built these levers into a tool called [ci-release-agent](https://github.com/karan95/ci-release-agent) (GitLab CI + Nx; the ideas port to other systems) and tested it on a sample monorepo, [acme-ui](https://github.com/karan95/acme-ui): 49 projects, pnpm, Vite, Vitest, Playwright, with a baseline pipeline of eight serial stages.

> **Read this first:** the task durations in `acme-ui` are simulated. Each task sleeps for a configured time before running the real tool, so a small repo behaves like a large one, and a cached task skips the sleep like real work. The planner, the cache protocol, GitLab, the runner and the queueing are real. The artifact store, cache server and S3 are mocks that follow the real wire contracts. The numbers show how the design behaves; they are not a promise for your repo.

The baseline, on real GitLab pipelines:

```
install 0.3 · lint 4.2 · typecheck 5.5 · test 9.1 · build 8.9 · contract 2.5 · deploy 0.1 · e2e 7.5
                                                      (minutes, all serial; 38.6 min wall time)
```

A leaf change and a hub change both took 37.8 minutes. The first baseline run failed after 18.4 minutes (my own Vitest timeout), a perfect illustration of why time to first failure matters.

After, measured from the GitLab API, queue time included, on one self-hosted runner with 12 job slots, over a 20-MR mix (60% leaf, 25% shared, 10% hub, 5% docs):

![Bar chart of MR pipeline wall time in minutes, before and after: p50 37.8 to 4.6, p90 38.6 to 8.4, time to first failure 18.4 to 0.9. Task durations are simulated.](https://raw.githubusercontent.com/karan95/ci-release-agent/main/blog/images/medium-ci-before-after.png)

- **p50:** 37.8 min (3 baseline runs) → **4.6 min**
- **p90:** 38.6 min → 8.4 min
- **Time to first failure:** 18.4 min → **0.9 min**
- **Leaf vs hub change:** 37.8 vs 37.8 min → 3.7 vs 8.5 min
- **Worst MR:** 38.6 min → 9.4 min (hub change, 18 jobs)

Three honest notes on that table:

- **Queueing, not work, is now the main variable.** Three leaf MRs took 5.8–7.6 minutes instead of about 3.5, because they shared a wave with a 19-job hub MR.
- **No merge train changes the answer.** On GitLab Free there's no train, so each MR runs its affected e2e suites itself: p50 5.2 min, p90 7.3 min, about +1.3 minutes on a leaf MR. That's the price of being the last gate. My first version assumed a train, and an ordinary change could reach dev without its full e2e suites.
- **The cache held its line.** The cache server logged 129 write attempts from MR pipelines, all rejected with 403, and 128 legitimate writes from main.

## Six traps I fell into

**1. A broken main went green.** In a real merge-train trial, two MRs that each passed alone broke together. Newer main pipelines cancel older ones, and my tool compared main against the *previous push*, so the commits that carried the break were never checked: it ran 9 of 49 projects and went green on broken code. The base for "what changed" must be the *last green commit*, not the previous run. And if you can't find it, run everything.

**2. Automation skipped the safety net.** I queued MRs with GitLab's "merge when pipeline succeeds" push option. It merged each one the moment its own, stale, pipeline passed, so the merge train never ran. Both conflicting MRs landed and main broke on a type error. Add MRs through the merge-train API only. The correct run caught the same conflict: the second car failed typecheck at 3.3 minutes and never reached main.

**3. I assumed the cache would fail open.** It doesn't. With the cache server down, Nx stopped with `Misconfigured remote cache endpoint: 503`. Probe the cache before each job and fall back to local caching. Then test it by pulling the plug: the MR still went green in 3.2 minutes.

**4. Publish raced the tests.** On main, `publish` waited only for the build. A failing unit test could have shipped a signed artifact to dev. Publish must wait for *every* check.

**5. I auto-merged dev-dependency updates, then reversed it.** "Dev only" sounds low risk. In a frontend repo, devDependencies are the build toolchain: they write the shipped bundle. A minimum release age catches most compromised packages, not all, and a short human review is the cheaper side of that trade.

**6. I built two release routes.** One went main → dev → manual staging → manual prod. The other was a release branch with a full build and the full suite. Nothing forced prod through the second, so a version could reach production without ever running the full suite. Two ways to production means the weaker one is the real one. I collapsed them into one route gated by signed evidence.

## What this doesn't prove

- **The workload is simulated**, as above, and the baseline is three runs.
- **The single release route is unit-tested, not run on a real pipeline.** I'd treat it as designed until it has.
- **It's one CI system and one graph tool.** GitLab and Nx are built; Turborepo, plain pnpm and GitHub Actions are designed.
- **Nothing here has met a production repo**, or real e2e flakiness at scale.

## Steal the ideas

You don't need my tool for most of this. In order of payoff for effort: measure the three numbers, add affected-only runs with a fail-safe fallback, remove the stage barriers, make the cache read-only for merge requests, tier your e2e.

If you want the whole thing, it's MIT-licensed:

- Code: [github.com/karan95/ci-release-agent](https://github.com/karan95/ci-release-agent)
- Interactive walkthrough: [karan95.github.io/ci-release-agent](https://karan95.github.io/ci-release-agent/)
- Sample repo: [github.com/karan95/acme-ui](https://github.com/karan95/acme-ui)

Each design decision is a short ADR that ends with "what would change my mind." If you disagree with one, argue there. Issues and corrections are welcome.
