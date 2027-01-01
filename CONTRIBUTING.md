# Contributing to OpenBot

Thanks for helping. Open a pull request against `main` from your fork, and say in its description
what it changes and why.

## Don't break the API or the database

**Before you change anything under `api/`, an app's requests, a database change or
`release-policy.json`, read [docs/api-and-migrations.md](docs/api-and-migrations.md). Not
optional.** OpenBot is live. Anything a released app uses keeps working for 12 months, and a
migration never breaks a running server. CI enforces most of it; the page says what and how.

## Changes the server must serve

`main`'s apps never call what the OpenBot server doesn't serve. A change that needs the server lands
**server first**, in three pull requests, in this order:

1. **(a) The API description.** The spec change under `api/` and the clients `bun run api:generate`
   makes from it, and no app code that calls it. It keeps every released app working (the `API spec`
   job). Nothing calls it yet, so it merges first.
2. **(b) The server change that serves it.** It builds on (a) once (a) is on `main`.
3. **(c) The app code that calls it.** Once the server serves it.

This is how the leaders change an API that more than one side depends on: Martin Fowler's
[parallel change](https://www.martinfowler.com/bliki/ParallelChange.html), Thoughtworks'
[API expand/contract](https://www.thoughtworks.com/en-au/radar/techniques/api-expand-contract), and
GitLab's [multi-version compatibility](https://docs.gitlab.com/development/multi_version_compatibility/)
and [merge request dependencies](https://docs.gitlab.com/user/project/merge_requests/dependencies).
The same holds for anything else the server is built from or tested against (the shared packages,
the app's screens and the words and roles its tests find them by, the design tokens and fonts, the
package list and lockfile): the server's side changes first, in a way that works with both the old
and the new, and this repository's change follows.

- **The check.** `server compatibility` is required on every pull request. Within a few minutes of
  each push, the server's own checks run against the pull request's merge with `main`, which is what
  merges, and the answer appears as this status on the head. It runs every server check that reads
  what you changed, the API description included: a change that reaches nothing the server reads
  passes in seconds. A newer push is checked again.
- **The API description (a) lands with its server change.** Every server check that holds the server
  to the description runs against yours, as it would when the server next takes OpenBot's `main`.
  When the server doesn't serve your new operations yet, the check stays pending and names the check
  that fails without the server change. That includes the server's own build: its types are checked
  against the clients generated from your description, and a type error the server's `main` doesn't
  have holds the check pending, naming the file and the error, until a server change that builds
  with yours is ready. An addition the server already builds with passes at once. Once that server
  change is pinned to your head, ready and green, the check runs again with it and goes green: merge
  yours, and the server change lands right after it. Merged alone, (a) would hold up every server change until its server half landed (13 Dec
  2026). This is how Zuul gates a change that depends on one in another repository: tested together,
  never one merged ahead of what it needs
  ([Zuul, "Cross-project dependencies"](https://zuul-ci.org/docs/zuul/latest/gating.html)).
- **When it fails,** it names the first failing test and says to land the server half first: the
  server needs a change to serve yours. For app code, that change lands first. While it is open and
  your change passes only with it, the check stays pending, and it goes green by itself once the
  server change has landed.
- **From a fork,** the check is red until a maintainer has read the change and runs it.
- **Never get around it** with an admin merge. App code the server doesn't serve breaks every server
  change that follows until the server catches up. Nobody can: its ruleset has an empty bypass list,
  admins included, and CI fails on `main` if that ever changes (`scripts/required-checks.ts`).

## The release note goes in the description, not in CHANGELOG.md

`CHANGELOG.md` is written by the release, and by nothing else. Your pull request's description
carries its note, under `## Changelog` (the template has the heading): what a deployment does
differently afterwards, for the person deciding whether to upgrade, each line under a bold heading
on a line of its own, the way `CHANGELOG.md` groups them. Write `none` when nobody running OpenBot
would notice. Preparing a release collects the notes of every pull request it ships into its section
of `CHANGELOG.md`.

```md
## Changelog

**API.**

- **Added: reading an app with its actions in a body.** What changes for a deployment.
```

The required `release note` check fails a pull request that changes `CHANGELOG.md`, has no note,
or deprecates part of the API without naming it in the note with its sunset. A change to CI alone
still needs the section, with `none`. The check is a workflow of its own: editing the description
runs it again in seconds. CI starts fresh validation for retargets. Title and description edits check existing validation evidence. Nothing needs to be pushed. A note can still be corrected after the pull
request merges, by editing its description before the release is prepared.

## How CI runs on your pull request

Open with `gh pr create --draft` (or `draft=true` in the API) while developing, batch changes and
run tests locally before pushing. This saves repeated CI work; it does not remove ready validation.
Drafts are encouraged, not mandatory. Once authorized for review, mark ready: even on the same
commit, CI runs the checks applicable to the changes, with the existing path selection and reuse.
Subsequent ready pushes do the same. Returning to draft defers ordinary tests and builds again.

Drafts still run security and release policies, selected API compatibility checks and the separate
moving-base guards. Desktop builds, ordinary tests, static validation, the CI server dispatch and
budget checks wait for ready. The required `verify` holds deferred drafts. When ready, it requires
every job selected by the current plan. It rejects stale head, target, lifecycle and attempt evidence.

A title or description edit runs the release-note check and the required evidence gates in separate
concurrency groups. The gates follow the current applicable validation for a bounded period. A
failed, missing, cancelled or ambiguous attempt leaves the PR blocked. Retargets validate against
the new target, including when the edit also changes prose. Scheduled, manual, release and
post-merge checks retain their triggers. The explicit Windows signing label still requests its
environment-gated operation.


- **A maintainer approves it first.** CI on a pull request from an outside contributor waits for a
  maintainer to approve it before it runs.
- **It runs on GitHub's standard runners, one contributor run at a time.** Runs from forks share one
  queue, so yours may wait for another contributor's to finish. CopilotKit's own runs use Depot's
  runners.
- **It may be paused when the team needs the runners.** If CopilotKit's own CI is waiting for a
  runner, contributor runs in progress are stopped and a comment on your pull request says so. Your
  CI re-runs on its own once the runners are free. Nothing is needed from you, and a pause says
  nothing about your change.
- **A new push starts a new run.** If you push again while a run is waiting, the newer commit is
  the one that gets checked.
- **It runs the tests your change can reach.** The suite, the real-browser tests and the startup
  check run only the test files that import what you changed (or name it), when that is quicker
  than running them all; a change to installs, configuration, stylesheets or CI itself runs
  everything.
- **Its real-browser tests run in Chromium.** WebKit runs them on `main`'s batch runs (below) and on
  a pull request labelled `webkit`, `full-ci` or `release`; `webkit` runs the whole cross-browser list in
  both engines even where the change reaches only a few of its files. Without a label, when the
  cross-browser list runs, a short WebKit smoke runs beside it: the two tests that only WebKit has
  failed on. A changed test that asks for WebKit still runs there, in `tests (changed files)`.
- **It merges when its own run passes.** Once it is approved and CI's `verify` passes, a maintainer
  merges it. There is no merge queue: every push to `main` then runs everything, and nothing is
  released, signed or published from a commit whose CI there is not green. The real-browser tests on
  `main` run in batches, in Chromium and WebKit, normally once every 20 minutes, on the newest commit
  pushed in that time: an older commit's run stops before its browser tests only once every browser
  test job of that newest run passed (every other check of the older commit still runs, and
  passed), and runs them itself if any did not pass or nothing is confirmed in time. A red batch
  names every commit in it. You don't need to update your branch from `main` for it to merge,
  unless it changes the database (below).
- **A change to the database must be up to date with `main`.** A pull request that changes
  `compatibility.database` in `release-policy.json` also changes the one line of
  `.github/database-guard` (`bun scripts/database-guard.ts write`). Two such pull requests conflict
  on that line, so the second merges only once it is brought up to date with `main` and passes
  again. CI's `changes` job fails when the line doesn't match.

## One CI process

Every pull request meets the same gates, in this order:

1. **Only what changed runs** on a pull request (`changes`, `scripts/ci-changes.ts`).
2. **The first real failure stops the rest** (`.github/actions/stop-on-failure`, Stop a run), and
   the job that failed stays failed, with its test named.
3. **A flaky test is set aside**, not retried until green: a test that failed and then passed opens
   a `flaky-test` issue, and stays set aside while it is open (`scripts/flaky-tests.ts`).
4. **A run over its time or cost budget fails** (`.github/ci-budgets.json`, `scripts/ci-budget.ts`).
   A budget is held to the median of the runs since its last change, or its job's: lower a budget
   in the pull request that makes its job faster, and the runs from before it never count against
   it.
5. **Main's own run is the gate for what ships.** A pull request merges on its own run's
   `verify`; every push to `main` runs everything, and every release, publish, signing and deploy
   workflow first checks that CI is green at its exact commit (`.github/actions/main-green`).
   Create release PR ships nothing, so it waits for none of that: it refuses only a commit whose CI
   already went red, and Publish release holds the release to green CI on its tree.

A pull request that changes only CI (workflows, CI scripts and their tests) may merge without the
full CI run, but never without CI's own tests:

- Right before merging, rebase it on the current `main` and run every test that reads `.github/`:
  `bun test $(grep -rl '\.github' tests scripts --include='*.test.ts')`. Merge only if they pass.
- Merge one at a time. Never merge several in a row that were each tested against an older `main`:
  two changes that pass alone can fail together.

The CI pieces listed in `.github/shared-ci.json` are kept here once, generic and configured by their
inputs, so another repository can run the same process from them, pinned to a commit of this one,
rather than keep a copy that drifts. To share a piece, list it there; `scripts/shared-ci.test.ts`
then holds it to working from another repository (a workflow callable with its dispatch's inputs and
checking nothing out, an action that runs only the scripts it brings) and to naming no other
repository, secret or variable.

Some repositories fetch a few of these files on their own, without the rest of this one (a sparse
checkout of `main`). `.github/fetched-by-other-repos.json` lists each such fetch and the exact files
it takes, so those repositories can read their list from it rather than keep a copy. A listed file may import, source or run
only files listed in the same fetch: `scripts/fetched-by-other-repos.test.ts` copies each fetch's
files alone into an empty folder and builds them there. Giving a listed file a new import means
adding that file to its fetch in the same pull request.

A CI-only change (workflows, CI scripts and their tests) never merges without CI's own tests: right
before merging, rebase it on the current `main` and run `bun scripts/ci-of-ci.ts run` (tests, format,
lint, typecheck): every test that reads CI and every test in `tests/` or `scripts/` that scans the
repository, then biome and the types of the files the change touched, and, once the branch has a pull
request, the public-text check on its title and description, which an admin merge would otherwise skip. The test set is derived, in every folder (`app/` and `desktop/` too), from what each test
reads itself or through a helper; `bun scripts/ci-of-ci.ts` lists it. Merge only if it passes.

Locally, `bun install` and then `bun test --no-env-file` runs the browser-free suite.
`bun run lint` and `bun run format:check` run the linters, and `bun run typecheck` checks the types.
On macOS, run real-browser tests in the [isolated Docker guest](scripts/local-browser/README.md).
