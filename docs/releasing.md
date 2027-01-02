# Releasing

A release is one person choosing a version, and a reviewed pull request doing everything else. No
step involves a terminal, a tag pushed by hand, or an image built on somebody's laptop.

Every release comes from its own release branch, `release/X.Y`, never from `main`, and `main` is
never frozen: it keeps taking pull requests from the cut to Latest and after. See
[Release branches](#release-branches).

## Cutting one

1. Before cutting, [check the notes against the code](#check-the-notes-against-the-code).
2. Run the behaviour check, on your own machine with your own key:
   `bun scripts/behaviour-check.ts --env-file .env`, adding `--model <id>` for each model the
   release adds or makes the default. It runs a small fixed set of real tasks (reading every source,
   keeping retries and tools out of the answer, the rules for chat or artifact, and known
   misses) on the real model with the working rules every Bot is sent, grades each with plain checks
   and a second model, and prints pass or fail per task. A fail is a fault to fix, or to name in the
   notes, before you cut. It refuses to run in CI and nothing schedules it:
   [no check calls a model provider](#no-check-calls-a-model-provider). A new fault found in a
   release goes in as a task.
3. Run **Create release PR** from the Actions tab, choosing `patch`, `minor` or `major`, with
   `dry_run` first: it shows the version and the notes without opening anything. The notes are
   written by the release, from the pull requests it ships (see
   [Where the notes come from](#where-the-notes-come-from)). Nothing is generated from commit
   subjects, because a commit subject is written for the person reading the diff and these notes are
   for the person deciding whether to upgrade. Anything the API deprecated since the last release
   must be in the notes, under "Before upgrading", with its sunset; the release refuses to write a
   changelog that doesn't list one ([api/README.md](../api/README.md#deprecating)).
4. Cut it with one command, as yourself, once `main` is green and the release has its go:
   `bash scripts/release-cut.sh patch` (or `minor`, `major`), adding the full SHA of a commit on
   `main` to cut from a commit other than its tip: `bash scripts/release-cut.sh minor <sha>`. It
   runs Create release PR without `dry_run` (`kind` stays `stable`), which refuses a commit whose
   CI on `main` is already red, cuts `release/X.Y` from that commit (or, for a patch on a branch
   that exists, brings that commit's tree into it), and opens the release PR into `release/X.Y`.
   The script then starts the release PR's checks as you by closing and reopening it, waits until
   every check on it has passed, `release freeze` among them, and merges it into `release/X.Y` as
   you, at the head it checked. It has to be you, not a workflow: a merge made with a workflow's
   token starts no workflow, and the publish runs on that merge. By hand it is the same steps: run
   Create release PR, close and reopen the pull request it opens, wait for its checks, and
   `gh pr merge <number> --merge --match-head-commit <head>`. The repository allows merge commits
   only. The merge commit's tree is the release PR's, so it publishes the same release a squash did.
   A release branch has no required checks of its own, so do not turn on auto-merge: it would merge
   at once.
5. Review the pull request it opens. It updates `package.json`, writes the notes into
   [CHANGELOG.md](../CHANGELOG.md) under `## X.Y.Z`, below an empty `## Unreleased`, moves the
   desktop Cargo package/lockfile to the same version, and pins `backend-images.env` to `vX.Y.Z`, so a checkout of the release runs the
   OpenBot server, computer and supervisor images of that release. Those images must be published
   at `vX.Y.Z` before it merges, with their release files (`ghcr.io/copilotkit/openbot:charts-vX.Y.Z`),
   which carry the two Helm charts and the name of the last migration. Tauri reads its version directly from the root `package.json`.
   Its `release freeze` check waits for them, read the way the publish reads them
   (`scripts/release-images.ts`, and the signature through `scripts/release-files.sh --check`), and
   passes the moment they are there; if they take longer than it waits, Release freeze runs it again
   once they are, and the release PR's Desktop upgrade too. The cut merges nothing before it passes.
6. Merging it into `release/X.Y` is the publish. The cut does not wait for the smoke journey on the
   pull request's checklist: run it while the images are being published. Once it is published, the
   publish workflow opens the merge back, "Merge release/X.Y back into main", which brings the
   version and the changelog section to `main` with `main`'s own `backend-images.env` and
   `desktop/intelligence-cli.json` (see [Finishing a candidate](#finishing-a-candidate)). Merge it
   before the next cut, which reads its version from `main`.

Merging is the trigger, so a release is always a reviewed commit on its `release/X.Y` branch: a
stable release, a candidate, a beta or a final. A release PR merged into `main` is refused.

Kept for one release, so that the 1.0.2 and 1.0.3 apps can read and start a newer installation,
and all dropped together in the release after:

- `container-images.json` names `agent-bot` and `agent-langgraph` (both the OpenBot image, which
  runs the server, written in `.github/workflows/images.yml`).
- `docker-compose.yml` defines two services of those names that nothing starts, behind the
  `for-older-apps` profile (`tests/older-apps.test.ts`).
- `docker-compose.yml` defines a `worker` and a `migrate` service that nothing starts, behind the
  `openbot` profile. Those apps read a Compose file as current only when it defines `worker`, and
  ask for `migrate`'s image by name. The server applies its own migrations and does the scheduled
  work itself, which the file says on its `x-openbot-scheduled-work: server` line.
- The two commands those services run in the OpenBot image, `/app/bin/openbot worker` and
  `/app/bin/openbot migrate`, which do nothing there now.
- The `routine_sweeps` table, which nothing writes now.

Do not push a `v*` tag by hand to release. A tag pushed by a person builds nothing and publishes
nothing. It only starts [Desktop macOS signing](#signed-mac-builds-and-the-updater) for that tag,
which then fails to attach anything because the tag has no release.

`kind` chooses what the run releases: `stable` (the default), `rc`, `beta` or `final`. A plain
`patch`, `minor` or `major` from `main` is a `stable` release and works as described above. The
other three are for a release candidate or beta, and are described under
[Release candidates and betas](#release-candidates-and-betas) and
[Finishing a candidate](#finishing-a-candidate). A stable release needs no candidate.

### Release branches

Every release is published from `release/X.Y`, the branch its version names (1.3.0 and 1.3.1 from
`release/1.3`), the same name in OpenBot and in the repositories released with it. This is how
trunk-based development's "branch for release", Microsoft's Release Flow and Chromium's release
branches work: the branch is cut from trunk at a commit that passed, fixes land on trunk first and
are cherry-picked onto the branch, the release is published from the branch, and trunk never stops.

- **The cut.** At the go, Create release PR cuts `release/X.Y` from a commit on `main` (`from`,
  default the tip), refusing one whose CI on `main` went red. The release PR goes into the branch.
  Publish release ships it only on green CI on its tree, reusing `main`'s run of that commit (see
  [What has to be green](#what-has-to-be-green)).
- **A patch.** For X.Y.1 and later, the branch exists. Create release PR, run from `main` as
  before, adds one commit on top of `release/X.Y` whose tree is exactly `main`'s at the chosen
  commit, so everything on `main` ships, as it did for X.Y.0. It does not merge `main`'s changes,
  which would conflict wherever `main` changed a file again after a fix was cherry-picked. Its
  parents are the branch's tip and that commit of `main`, so `main`'s history is in the branch's
  and the merge back, a merge commit, brings only the release's own changes.
- **A fix during a release.** It lands on `main` first, through its own pull request, then is
  cherry-picked onto `release/X.Y` through a pull request into the branch. If the release PR is
  already open, bring it up to date with the branch and start Release signing on it again
  (`gh workflow run release-signing.yml --ref release/publish/vX.Y.Z -f version=vX.Y.Z`), so the
  installers are signed from the tree that ships.
- **Main is never frozen.** Nothing holds `main` while a release is cut, published or made Latest,
  in this repository or in those released with it. The `release freeze` check passes every pull
  request into `main`; on the release PR it only waits for the images the release publishes.
  Release freeze has no `on` (`scripts/release-never-main.test.ts`). A marker branch
  `release-freeze/vX.Y.Z` left from before is cleared once its version is Latest, holds nothing
  meanwhile, and can be deleted at once with Release freeze's `off`.
- **The tag.** `release refs` tags the release commit the moment its PR merges. `main` keeps
  moving meanwhile, and once its `.github/workflows` differ from the release branch's, the
  workflow's token is refused the tag; the CI App's token, which holds the workflows permission,
  makes it instead (`scripts/release-refs.ts`). A tag the App makes starts
  [Desktop macOS signing](#signed-mac-builds-and-the-updater)'s run on the tag, which waits for a
  reviewer: reject it when the release was signed at its cut.

### Where the notes come from

`CHANGELOG.md` is written by the release and by nothing else. No other pull request changes it, and
CI refuses one that does, so two pull requests never conflict over it. Each pull request carries its
note in its own description, under `## Changelog`, in the shape the changelog uses: lines under a
bold heading, such as `**API.**` or `**Before upgrading.**`. One that changes nothing a person
running OpenBot would notice says `none` there.

Create release PR reads the description of every pull request merged since the previous stable
release (the highest `vX.Y.Z` tag below the new version) and merges their notes. When that release
was a patch, which brought `main`'s tree into its branch, "since" means since the `main` commit it
brought, so the second patch on a branch doesn't repeat the first one's notes. It merges them: one
group per heading, "Before upgrading" first, the rest in the order their pull requests first merged,
and each group's lines in merge order (scripts/release-prepare.ts, scripts/release-collect-notes.ts). The
release's own pull requests (release PRs, merge-backs, main's images) are skipped. Lines that were
under `## Unreleased` before notes moved into descriptions come first, so none is lost. A pull
request whose note is missing or can't be read stops the run, named, with a link.

To change a note, edit that pull request's description, even after it merged, and run Create release
PR again. Nobody edits `CHANGELOG.md`.

### Check the notes against the code

Notes are claims, not evidence, so none is trusted as written. Before cutting a release, and before
the first candidate or beta of one, run Create release PR with `dry_run`, go through every change
since the last release tag (`git log vX.Y.Z..origin/main` and each one's diff), and check each note
in the code: keep a note only where the code proves it, rewrite one that overstates, understates or
misdescribes the change, drop one the code does not do, and add one for any change no note
mentions. Each fix is an edit to that pull request's description. Then run it again.

## Desktop build versions

The root `package.json` is the release version source. CI rejects drift in the desktop Cargo
manifest or lockfile. The release workflow updates those files automatically; after a manual
root version change, run `bun desktop/scripts/desktop-version.ts sync`.

Internal desktop artifacts are numbered after the release the root `package.json` names, which is
the last one published. After the release `X.Y.Z` they use `X.Y.(Z+1)-internal.<commits>.g<commit>`,
for example `0.3.4-internal.863.gb5d03d1f4e43` after 0.3.3, so testers can identify the source
revision. After a candidate or beta, `X.Y.Z-rc.N`, they use `X.Y.Z-rc.N.internal.<commits>.g<commit>`.

The Windows installer and the app compare versions by
[semver precedence](https://semver.org/#spec-item-11), with the same `semver` crate. A prerelease
orders before its own release, so an internal build named `0.3.3-internal.…`, built after 0.3.3 was
released, read as older than 0.3.3, and the installer said a newer version was already installed and
chose **Uninstall before installing**. As a prerelease of the next patch, an internal build orders
after the release it was built from and before the next release, whether that is `X.Y.(Z+1)` or a
minor or major one, so the next release still installs over it as an upgrade. A candidate's internal
build orders after `rc.N` and before `rc.(N+1)`. The release PR's own build is the one exception: its
`package.json` already names the release it is about to publish, so its build is numbered after it.

`<commits>` is the number of commits in the build's history. Semver compares a number as a number
and the hash as text, so the count is what orders a later build after an earlier one; without it,
the Windows installer took a newer internal build for an older one. Counting needs the whole history,
so the workflows that prepare this version check out with `fetch-depth: 0`, and
`desktop-version.ts internal` refuses a shallow checkout.

The in-app updater never offers anything to an internal build, whatever the feed holds: an internal
build can be made from any branch, so no release is sure to contain what it runs. A tester moves on by
installing the next internal build, or a release, by hand.

Both desktop CI and protected Windows signing prepare this version before compilation and
packaging. A signing run on a release tag, and the release's own build, use the plain release
version instead. The artifact includes `build-version.json` with the full commit and release version.

To build locally, from the repository root:

```sh
bun desktop/scripts/desktop-version.ts internal
cd desktop
APPLE_SIGNING_IDENTITY=- bun run tauri build --config src-tauri/tauri.build-version.conf.json --bundles dmg
```

Use `release` instead of `internal` to prepare the plain release version. This only builds an
artifact; it does not publish a release. macOS keeps numeric system version fields
(`CFBundleShortVersionString` and `CFBundleVersion`) and stores the full internal identifier in
`OpenBotBuildVersion` inside the app's `Info.plist`. Windows retains the full identifier in
`ProductVersion` and `FileVersion`; Tauri fills its fixed numeric fields from the same version's
`major.minor.patch`, with `0` for the fourth part. Both platforms' numbers are the build version's
`major.minor.patch`: `0.3.4` (Windows `0.3.4.0`) for an internal build after 0.3.3, the same as the
0.3.4 release, so neither goes backwards from one build to the next. The protected signing job checks
both embedded string versions.

Ad-hoc signed Mac builds require the first-open exception described in
[Apple's instructions](https://support.apple.com/en-us/102445). They are for internal testing
and are not Apple-notarized. See [signed Mac builds](#signed-mac-builds-and-the-updater) for the
ones people install, and [Windows signing](windows-signing.md) for signed NSIS builds.

## Signed Mac builds and the updater

[Desktop macOS signing](../.github/workflows/desktop-macos-signing.yml) builds OpenBot with the
Developer ID certificate, notarizes and staples both the `.app` and the `.dmg`, and produces the
archive the in-app updater installs. It builds both architectures on the Apple silicon runner
(`macos-15`), one job each, the Intel one for the Rust target `x86_64-apple-darwin` as
[Tauri documents](https://v2.tauri.app/distribute/pipelines/github/). The Intel runner it used
before took 22 minutes for what `macos-15` builds in 12. It fails unless each build passes all three
of:

```sh
codesign --verify --deep --strict --verbose=2 OpenBot.app
spctl -a -t exec -vv OpenBot.app
xcrun stapler validate OpenBot.app
```

An ad-hoc build fails every one of them, which is why it needs "Open Anyway".

Each build also has to be its own architecture all the way down.
[`desktop/scripts/verify-mac-arch.sh`](../desktop/scripts/verify-mac-arch.sh) runs `lipo -archs` on
every Mach-O file in the app and in the app inside the `.dmg`: the app itself, its frameworks, the
bundled Node and every native module of the Intelligence CLI. Each must carry the job's
architecture. The one exception is a package that ships a copy per architecture and picks one at run
time, such as `@azure/msal-node-runtime`'s `dist/macos/arm64/` beside `dist/macos/x64/`: the other
architecture's copy is accepted when this one's is beside it. On the Intel build it also starts the
bundled Node under Rosetta once, to show it runs.

When it runs:

- pull requests and pushes to `main` that touch the desktop run only **Updater regressions
  (no Apple access)**. It holds no secrets.
- a stable release is signed at its cut. As soon as Create release PR has opened the release PR,
  it starts [Release signing](../.github/workflows/release-signing.yml) on the PR's branch,
  `release/publish/vX.Y.Z`. That one run calls this workflow and Desktop Windows signing, so the
  Mac and Windows builds are signed and notarized while the release's images are built and
  published. Every job in it that waits for an approval (the two Mac builds, the Windows build and
  its updater signature) needs no other job, so they all wait from the start of the run and **one
  review approves them all**: open the run and approve both environments at once. The approval is
  still each environment's own reviewers'. A build on that branch is a release build of the
  version the branch names, and package.json must carry the same version
  ([`scripts/release-build-kind.sh`](../scripts/release-build-kind.sh)). It attaches nothing.
  Once the release exists, Publish release's `signed installers` job finds that run, checks the
  commit it signed has exactly the release commit's tree (git's hash of every file, by
  [`scripts/release-signed-at-cut.ts`](../scripts/release-signed-at-cut.ts)), waits for it if it is
  still signing, and attaches its installers with the same scripts the signing runs use. The
  installers carry the release PR's commit as theirs in About OpenBot: the same files as the
  release commit, a different commit.
- otherwise publishing starts it from the tag: a candidate or beta (its signed build is pinned to
  the images it is published with), a release PR changed after its cut, or a signing run at the
  cut that failed. `signed installers` dispatches this workflow on the tag with
  `signing-mode: developer-id` and `release-tag` set to that version. The tag alone would not start
  it, because GitHub starts no workflow from a push made with `GITHUB_TOKEN`; a `workflow_dispatch`
  is the exception. The run still waits for a required reviewer of the `macos-signing` environment
  to approve it.
- the signing jobs start beside the regressions, not after them. Nothing is attached until the
  regressions have passed.
- off a pull request, the regressions do not run again on a tree they already passed on by
  themselves, in a run of this workflow (the release PR's, for a release):
  [`scripts/job-passed-on-tree.ts`](../scripts/job-passed-on-tree.ts) looks first, and signing
  goes straight on. On a tree nobody tested, or anything it cannot read, they run as before.
  `desktop-signing.yml` does the same for **Signing regressions (no Azure access)**.
- **Actions → Desktop macOS signing → Run workflow** with `signing-mode: developer-id` signs any
  ref and keeps the results as Actions artifacts for 14 days. Set `release-tag` to an existing
  release, e.g. `v0.2.1`, to also attach the `.dmg` files, the updater archives and their `.sig`
  files, and `latest.json` to it. Run it on the release tag (**Use workflow from** → the tag) so
  the build carries the release version. A build of any other version fails before it attaches
  anything. This is how to re-sign a release by hand. It leaves Latest where it is unless
  `make-latest` is set; see [Which release is Latest](#which-release-is-latest).
- a `v*` tag pushed by a person starts it too. That tag is not a release: see
  [Cutting one](#cutting-one).

Each signed `.dmg` is attached twice: under the name Tauri gives it, replacing a candidate's ad-hoc
`.dmg` of the same name, and under its [fixed download name](#download-links). Both are attached
before the release can become Latest.

Signing imports the certificate into a temporary keychain made for the run, and always deletes
that keychain afterwards, even when an earlier step failed.

[`desktop/scripts/signed-build.ts`](../desktop/scripts/signed-build.ts) builds the signed app, the
same product a candidate's ad-hoc installer is:

- a candidate or beta is pinned to its release's own `container-images.json`, as its ad-hoc
  installer is, and refuses one built from another commit. It has no updater, so it makes no
  updater archive and no `latest.json`, and the updater key never reaches its build;
- a stable release is not pinned, and carries the updater;
- either bundles the Intelligence CLI whenever the tree has `tauri.bundled-cli.conf.json`, its
  dependencies installed for the installer's platform (`npm install --os --cpu`), so the Intel
  app built on the Apple silicon runner gets Intel binaries;
- a Mac build names its Rust target, `x86_64-apple-darwin` or `aarch64-apple-darwin`, and Tauri
  leaves it in `desktop/src-tauri/target/<target>/release/bundle`.

Only the signing job produces Mac updater artifacts. `bundle.createUpdaterArtifacts` lives in
`desktop/src-tauri/tauri.macos-signing.conf.json`, which that job alone passes to Tauri, because
Tauri refuses to finish any bundle that asks for updater artifacts without
`TAURI_SIGNING_PRIVATE_KEY`. In the base config it would break ordinary desktop CI and the local
build above. Do not rename the overlay `tauri.macos.conf.json`: Tauri merges that filename into
every Mac build automatically.

The overlay also holds the updater itself, `plugins.updater` with its endpoints and public key.
The Windows signing overlay, `tauri.windows-signing.conf.json`, holds the same block, with the same
key and endpoints (see [Windows updates](#windows-updates)). The app registers the updater plugin
only when its config has that block, so desktop CI, local builds and the unsigned release installers
have no updater. They never offer an update and never show an update error, because they could not
verify one.

### The updater

A signed app reads `https://downloads.copilotkit.ai/latest/latest.json` at launch and then every
12 to 18 minutes while it runs: 15 minutes give or take a fifth, drawn afresh for each wait, so apps
launched together do not keep reading the feed at the same moment. When that address does not
answer, it reads
`https://github.com/CopilotKit/OpenBot/releases/latest/download/latest.json`, the file
[Downloads sync](#downloadscopilotkitai) copies there. Both addresses are `plugins.updater.endpoints`
in `tauri.macos-signing.conf.json` and `tauri.windows-signing.conf.json`, in that order, and the
install reads them the same way, so what the app offers and what it installs come from one file. GitHub redirects its address to the
`latest.json` attached to the release marked Latest, so the newest non-draft, non-prerelease release
is always the one offered.

When the feed lists a newer stable version, OpenBot's own window shows a bar, "OpenBot 0.3.2 is
available.", with **Update and restart** and a close button, and the setup window offers the same.
Nothing installs without that click. Closing either hides both until a newer version comes out,
through reloads and restarts. The click downloads the archive and verifies its signature while
OpenBot keeps running, installs it, stops OpenBot (the local Intelligence keeps running), and
restarts the app; that Start [moves the installation to the app's release](desktop-updates.md#the-upgrade).
On Windows the order differs, because Windows will not replace a running app: once the installer
is downloaded and verified, OpenBot is stopped, the installer runs in update mode with a small
progress window and no questions, and it starts the new version when it is done.
The shell does all of it (`desktop/src-tauri/src/app_update.rs`); neither page reaches the feed or
holds the updater's permissions. A self-hosted OpenBot in a browser has no shell, and never reads
the feed.

Candidates and betas are signed without the updater, so they don't update themselves: when one is
older than the OpenBot it shows, OpenBot's page offers it a download (see
[Test builds](desktop-updates.md#test-builds)). A test build that does carry the updater follows its
own channel and every release: it also reads `https://downloads.copilotkit.ai/test/latest.json`
where the mirror serves one, and is offered whichever is newest by semver
(`1.2.0-rc.5 < 1.2.0-rc.6 < 1.2.0 < 1.2.24`), from the feed that named it. A stable build never
reads the test channel.

To see the bar without a release, build the desktop in debug with `TAURI_CONFIG` set to an overlay
that gives it its own `identifier` and a `plugins.updater` with the real `pubkey`,
`"endpoints": ["http://127.0.0.1:<port>/latest.json"]` and
`"dangerousInsecureTransportProtocol": true`. Serve a `latest.json` there with a newer `version`,
start an OpenBot of your own (server and app), and run the binary with
`OPENBOT_DESKTOP_TEST_APP_URL` set to that app's address: a debug build shows it in its window as
its own OpenBot. Give the run its own `HOME` as well, so nothing it does can reach an installed
OpenBot in `~/OpenBot`. Release builds never read the variable.

To try the background download of an update (`desktop/src-tauri/src/update_ready.rs`) on a test
machine, start an **internal** build with `OPENBOT_TEST_UPDATE_FEED` set to a folder holding a
`latest.json` (only its `version` is read) and the `desktop-images.json` of the build it names. The
build reads that folder as its update feed: it logs `[update ready] using a test feed from <folder>`,
offers the version, and downloads its images in the background. It installs nothing, since an
internal build has no updater: install the next build by hand. A stable or candidate build never
reads the variable.

After it attaches `latest.json`, and marks the release Latest when it should (see below), the
signing workflow fetches the GitHub address the way the app does, following redirects, and fails
unless the answer is JSON whose `version` is the release version and which lists `darwin-aarch64`,
`darwin-x86_64` and `windows-x86_64`, each with a URL and signature. Downloads sync, which that same step starts, then puts a copy of that file,
checked against GitHub's digest, at the downloads address within minutes. A release that is not
Latest is not checked, because the apps never read its feed: a candidate, a patch to an older line,
or a release signed again by hand.

### Which release is Latest

`releases/latest`, the download links under it and the update feed all follow the release marked
Latest. A stable release is created as a **draft**, not Latest, and stays a draft until the moment
it becomes Latest (or its staged rollout starts, below). One that carries the native app is published
by a person, after a test ([The native app](#the-native-app)). Any other is published once both
signing runs have attached their signed installers and listed them in `latest.json`: Desktop macOS signing its `.dmg` files and both Mac archives, and Desktop Windows
signing its `-setup.exe`, each under its fixed download name too. Whichever finishes second
publishes it and marks it Latest in one edit (`gh release edit <tag> --draft=false --latest`, in
[`scripts/release-make-latest.sh`](../scripts/release-make-latest.sh)), then reads Latest back and
fails if GitHub did not move it. The two attach jobs share the concurrency group
`release-attach-<tag>`, so they run one after the other and the second always sees what the first
attached. Until then the previous release stays Latest, with its signed installers, so
`releases/latest` never serves an unsigned Windows installer, or an ad-hoc installer that macOS
refuses, or a release with no Intel installer.

A draft is seen only by people and tokens with push access to the repository. Its page, its files
and its `releases/download/<tag>/...` addresses answer nobody else, so nothing of a release can be
downloaded from GitHub before it is signed, checked and Latest. Its tag is made when the release PR
merges (`release refs`), so the tag, its commit and the source archive
(`archive/refs/tags/<tag>.tar.gz`) are public from the start; only the release is hidden. On
15 December 2026 v1.2.23 was public from its publish at 21:56Z, and its signed installers from
22:35Z, though it was held from Latest and the signed build's proof passed only at about 23:20Z;
that is what the draft closes. [`scripts/release-draft.test.ts`](../scripts/release-draft.test.ts)
fails if any workflow or script publishes a stable release anywhere else, asks for Latest without
publishing in the same edit, or uploads `latest.json` before the installers it names, and runs the
attach scripts against a pretend GitHub that treats drafts as GitHub does.

Everything that reads the release while it is a draft does so with push access: the attach jobs
and Publish release (`contents: write`), and a person's own `gh`. `gh release view`,
`gh release download` and `gh release upload` find a draft by its tag for anyone with push access.
Downloads sync, which copies a release to downloads.copilotkit.ai, keeps its read-only token and
is started only once the release is published; it refuses a draft. So a by-hand check of the signed
build works the same on the draft:

```sh
gh release download v1.2.23 -R CopilotKit/OpenBot -p OpenBot-mac-arm64.dmg
```

and so does the server's release tooling that rolls OpenBot Cloud, which reads the release's
`container-images.json` and `release-manifest.json` with the operator's own `gh`. A plain
`curl https://github.com/CopilotKit/OpenBot/releases/download/<tag>/...` does not, while the
release is a draft. A token from another repository's workflow cannot see the draft either, so a
release can be deployed to staging by its version only once it is published.

Two stable releases are published not Latest (`--draft=false --latest=false`), by the same script,
as soon as they carry every signed installer and a full feed: one held for a staged rollout, as its
rollout starts ([Staged rollout](#staged-rollout)), and one that a newer release has already passed
as Latest, such as a patch to an older line, which can never become Latest. A release signed again
by hand without `make-latest` is left as it is: a draft stays a draft. A candidate or beta is still
published as a prerelease from the start: it is for testers to find and download by its version, it
is never Latest, and no app is offered it.

Whether a release becomes Latest is decided once, in `verify`, by
[`scripts/release-becomes-latest.sh`](../scripts/release-becomes-latest.sh): never for a candidate or
beta, and for a stable release only when no newer release is Latest. The publish workflow hands
that decision to both signing runs as `make-latest`, and the run that marks the release asks the
script again just before it does, so a newer release published meanwhile keeps Latest. A re-run of
the publish workflow does not touch Latest.

On a stable release only the signing runs attach the fixed download names, so a fixed name on it
means its installer is signed. The release becomes Latest once every fixed name is on it and its
`latest.json` lists every platform, so no app is left out of a Latest release's feed.

Making a release Latest also starts **Downloads sync**, so
[downloads.copilotkit.ai](#downloadscopilotkitai) serves the same signed installers. Both attach jobs
have `actions: write` for that.

A release listed in the repository variable `RELEASE_HOLD_LATEST` is never made Latest by a
signing run: it starts a staged rollout instead; see [Staged rollout](#staged-rollout).

**Hold for a check.** To keep a release from going out until something is checked by hand, such as
the signed Mac build's proof, push the branch `release-hold-latest/<tag>`, at the cut or any time
before its last signing run finishes:

```sh
gh api repos/CopilotKit/OpenBot/git/refs -f ref=refs/heads/release-hold-latest/v1.1.0 -f sha=<any commit>
```

The signed Mac build's proof includes **Move to Applications reopens**. Mount the release's `.dmg`
and open OpenBot from it without clearing its quarantine, so macOS runs it translocated. Then answer
Move to Applications. The moved OpenBot in Applications must open by itself within a few seconds,
with no click. Signed 1.2.22 moved but never reopened. Its fix is proven only on stand-in apps
(`app_location::tests::launchservices_opens_the_moved_copy_once_the_old_one_has_exited`), so this
step is where a real signed build proves it.

It also includes **The first screen's choices wait for their button, and a connection counts once
signed in**. With usage data on, connect the build to a company's OpenBot, then change where OpenBot
runs from Settings, so the first screen shows with that connection saved. Click each choice on the
left, OpenBot
(Self-Contained) first: each only picks. Nothing signs out, the choice saved stays, and no
`openbot_connect` is sent until the choice's own button (Continue, Install, Sign in or Connect) is
pressed. Then sign in to OpenBot Cloud from that screen, and on another go to a company's OpenBot:
each sends `openbot_connect` `completed` and then `setup_finished` (`cloud`, then `company`) only
once the browser sign-in is done and OpenBot shows signed in, never while the browser is still out.
Signed 1.2.23 and earlier switched to this computer on one click of the radio, and counted a
connection through the window's own sign-in before OpenBot's page had traded its code. Both are
proven only through the setup window's own tests and the desktop's IPC tests
(`connected_ipc::a_window_sign_in_ends_setup_once_the_page_says_it_traded_the_code`), so this step is
where a real signed build proves them. Read what was sent in PostHog, by the build's
`openbot_version` and the installation's id.

The signing run that would make the release Latest reads the branch at that moment and leaves the
release exactly as it is: a draft, published nowhere, and copied nowhere, not even to
downloads.copilotkit.ai, whatever `RELEASE_HOLD_LATEST` says. Check it from the draft
(`gh release download <tag>`, below). When the check passes, delete the branch and publish it as
Latest with the same step the signing run uses, from your own shell:

```sh
gh api -X DELETE repos/CopilotKit/OpenBot/git/refs/heads/release-hold-latest/v1.1.0
RELEASE_TAG=v1.1.0 MAKE_LATEST=true GITHUB_REPOSITORY=CopilotKit/OpenBot scripts/release-make-latest.sh
```

That publishes it and makes it Latest in one edit, starts Downloads sync, clears any leftover freeze marker,
removes the older installers and checks the feed; or re-run the last signing run's attach job,
which runs the same step. The branch is read when the release would become Latest, unlike the
variable, which a run sees as it was when it was dispatched: on 11 December 2026 v1.2.17 was added
to the variable while its signing ran, and still became Latest.

If either signing run is never approved, or fails, the release stays a draft and not Latest. A
release with the native app is signed again and published as in [The native app](#the-native-app).
Any other: sign it again from its tag with `make-latest` set, or publish it and mark it Latest by hand:
`gh release edit <tag> -R CopilotKit/OpenBot --draft=false --latest` (on its release page, **Set as
the latest release** and **Publish release**, together).

`latest.json` names a version and, for `darwin-aarch64` and `darwin-x86_64`, an archive URL and
that archive's minisign signature, and for `windows-x86_64` the signed installer's URL and its
signature. Each signing run uploads its installers and their signatures first and `latest.json`
last, and the script that writes it refuses to name a file not yet on the release, so a reader never
finds the feed naming a download that is not there. Both signing runs write into the one file
([`scripts/release-update-feed.sh`](../scripts/release-update-feed.sh)): each keeps the platforms the
other already listed for the same version, and their attach jobs never run at once. The app verifies
the signature against the public key in `plugins.updater.pubkey` and refuses any file that does not
match. That key pair is the Tauri updater key. It is not the Developer ID certificate, and it is
not the Windows Key Vault certificate. Losing the private key means installed apps can never update
again, so keep it in 1Password as well as in the environment.

### The native app

A stable release carries the native Self-Contained app for Apple silicon and Windows x64, and the
regular app for Intel Macs: one version, one `latest.json`, the same download names and links. So
the normal update takes an Apple silicon or Windows OpenBot to the native app, and an Intel Mac to
the next regular one. [`desktop/release-app.json`](../desktop/release-app.json) decides it, in the
release's own commit ([`scripts/release-app.sh`](../scripts/release-app.sh)). A candidate or beta
carries the regular app.

The release also carries the regular app for these two, for an installed native app to go back to:
`OpenBot-regular-darwin-aarch64.app.tar.gz` and `OpenBot-regular_<version>_x64-setup.exe`, each with
its `.sig`, and `regular.json`, a feed like `latest.json` that names them and the one Intel archive.
The app reads it at `https://downloads.copilotkit.ai/latest/regular.json`, then on GitHub's Latest
release. For a release without one, whose normal app is the regular one, Downloads sync serves its
`latest.json` there too, so the address never names an older release. No download link and no
`latest.json` names these builds, and the release is not complete without them.

**Before the first release with the native app**, update the CloudFront Function
`openbot-downloads-rollout` from [`scripts/downloads-rollout.js`](../scripts/downloads-rollout.js) and
publish it. The older one does not send `regular.json` to a [staged rollout](#staged-rollout).

1. **At the cut** Release signing signs the regular builds, as above.
2. **Publish release** builds the images and creates the draft. `signed installers` starts
   [Release signing](../.github/workflows/release-signing.yml) on the tag with `native`, and attaches
   the Intel files, and the other regular builds for `regular.json`. A native build compiles in the release's `container-images.json`, which names the
   image digests and the release commit, so it cannot be signed earlier.
3. **The guest test** runs the pinned guest against this release's server. When it passed, the native
   Mac and Windows builds ask for their approvals together: the second review of the release, in the
   same environments.
4. **`attach native`** puts both on the draft, or neither. It refuses a build whose compiled-in image
   list is not the draft's own, byte for byte
   ([`scripts/release-native-build.sh`](../scripts/release-native-build.sh)). If the guest test,
   signing or this fails, the release stays a draft and nobody is offered anything. A regular build
   never stands in for a native one.
5. **Test the draft.** No workflow publishes a release with the native app. Save the sums, download
   the files and check them, then install and update on real machines:

   ```sh
   export GITHUB_REPOSITORY=CopilotKit/OpenBot
   scripts/release-sums.sh v1.5.0 > v1.5.0.sums
   gh release download v1.5.0 -R CopilotKit/OpenBot -D v1.5.0
   (cd v1.5.0 && shasum -a 256 -c ../v1.5.0.sums)
   ```

   Test the in-app update too, before publishing, on a test machine that is pointed at the draft's
   files.
6. **Publish the tested files.** From the release's tag, with the sums you saved:

   ```sh
   RELEASE_TAG=v1.5.0 MAKE_LATEST=true RELEASE_SUMS=v1.5.0.sums scripts/release-make-latest.sh
   ```

   It publishes only while every file on the draft is still the one in the sums, and builds and
   uploads nothing. Add `HOLD_LATEST=v1.5.0` to start a [staged rollout](#staged-rollout) instead.

To sign the native builds again, run Release signing on the tag, while the release is a draft:

```sh
gh release download v1.5.0 -R CopilotKit/OpenBot -p container-images.json
gh workflow run release-signing.yml -R CopilotKit/OpenBot --ref v1.5.0 -f version=v1.5.0 \
  -f native=true -f images="$(base64 < container-images.json | tr -d '\n')"
```

**To ship the regular app to everybody again**, set `appleSiliconAndWindows` to `regular` in
`desktop/release-app.json` in a pull request and cut the next version. It is signed at the cut and
published like any release without the native app. An installed native app takes it as an update,
because every updater file is signed with its version. A draft that carries the native app can stay where
it is: a newer release does not touch it. While a rollout is running, put its percent to `0` first.

Native part publish's separate Desktop feed (part `desktop`) is no longer how the native app
reaches people.

### Windows updates

On Windows the updater installs the NSIS installer itself, so the file a person downloads and the
file the updater installs are the same signed `-setup.exe`. Its updater signature is made after
Authenticode signing, over exactly those bytes, by the **Sign the installer for the updater** job
of [Desktop Windows signing](windows-signing.md#updates). The updater key lives only in the
`macos-signing` environment, so that job runs there. It needs no other job, so its
`macos-signing` approval is asked for at the start of the run, beside the `windows-signing` one for
the build, and one review approves both; approved, it waits for the build
([`scripts/wait-for-job.sh`](../scripts/wait-for-job.sh)). The job signs
with minisign and the release's version under the signature, as the Mac archives are signed
([`desktop/scripts/sign-update-archive.sh`](../desktop/scripts/sign-update-archive.sh)), checks the
signature against `plugins.updater.pubkey`, and the attach job
uploads `OpenBot_<version>_x64-setup.exe.sig` and lists the installer in `latest.json`.

The Windows app installs per user, so the update needs no administrator prompt. It runs the
installer in update mode (`installMode: passive`), which never runs the uninstaller: the
installation in `~/OpenBot`, the app's settings and data under `%APPDATA%` and `%LOCALAPPDATA%`, and
the Recorder's registration all stay as they were. Windows apps from
before this have no updater, so each Windows installation updates by hand once, to the first
release that has it.

A failed check says nothing, because an offline laptop is not a problem to report. A failed
install shows its error.

### One-time setup

Create the protected GitHub environment `macos-signing` with required reviewers, and add these
environment **secrets**:

| Secret | Value |
| --- | --- |
| `APPLE_CERTIFICATE` | The Developer ID Application certificate and private key, exported as `.p12`, base64-encoded |
| `APPLE_CERTIFICATE_PASSWORD` | The `.p12` export password |
| `APPLE_SIGNING_IDENTITY` | The identity name, e.g. `Developer ID Application: <Company> (<TEAMID>)` |
| `APPLE_API_ISSUER` | App Store Connect API issuer ID |
| `APPLE_API_KEY` | App Store Connect API key ID |
| `APPLE_API_KEY_P8` | The contents of that key's `AuthKey_<id>.p8`. The job writes it to a temporary file and sets `APPLE_API_KEY_PATH` |
| `TAURI_SIGNING_PRIVATE_KEY` | The Tauri updater private key (`tauri signer generate`) |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | That key's password |

Desktop Windows signing's **Sign the installer for the updater** job reads the
two `TAURI_SIGNING_*` secrets from this environment too; nothing else outside it holds them.

Put the matching updater **public** key in `plugins.updater.pubkey` in
`desktop/src-tauri/tauri.macos-signing.conf.json`. The signing job refuses to run while that field
still holds `REPLACE_WITH_UPDATER_PUBKEY`.

## Which Intelligence CLI an installer carries

The desktop installer bundles the Intelligence CLI and the Node runtime that runs it.
`desktop/intelligence-cli.json` chooses both, for example:

```json
{
  "cli": "latest",
  "node": {
    "version": "26.15.1",
    "sha256": {
      "darwin-arm64": "61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515",
      "darwin-x64": "e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32",
      "win32-x64": "b1ace379282a421fdd144e7b4b6870bec23daba268f8919e3405b307d7c5500e"
    }
  }
}
```

`cli` is one of:

- the `copilotkit` npm dist-tag `latest`, which is the default
- any other npm version or dist-tag of `copilotkit`, such as `1.2.3` or `next`
- a pkg.pr.new preview of one Intelligence commit:
  `https://pkg.pr.new/CopilotKit/Intelligence/<package>@<commit>`, where `<package>` is
  `copilotkit`, `copilotkit-pr` or `copilotkit-push` and `<commit>` is 7 to 40 lowercase hex
  characters, such as `https://pkg.pr.new/CopilotKit/Intelligence/copilotkit-pr@4dd2119`
- `file:` and the name of a package kept beside `intelligence-cli.json`, such as
  `file:copilotkit-cli.tgz`, with the package's SHA-256 in `cliSha256`. The build checks the file
  before it unpacks it, and a wrong or missing SHA-256 stops the build

pkg.pr.new also serves a preview by PR number (`copilotkit-pr@123`) or by branch
(`copilotkit-pr@main`), and the bot comment on a PR links the PR-number form. Those move with every
push, so they are refused: copy the commit form instead. Any other URL is refused too.

`node` is the Node runtime: an exact version, which is the current LTS (Node 26), and the SHA-256
of its download for each platform the installers are built for. The download must match both the
pinned SHA-256 and the one nodejs.org lists in `SHASUMS256.txt`. Any difference fails the build, and
so does a platform with no pinned SHA-256. Because the pin is reviewed here, a nodejs.org that
served a different binary with a matching `SHASUMS256.txt` would still be refused.

To move to another Node version, change `version`, open
`https://nodejs.org/dist/v<version>/SHASUMS256.txt`, and copy the hashes on three of its lines:
`node-v<version>-darwin-arm64.tar.gz` for `darwin-arm64`, `node-v<version>-darwin-x64.tar.gz` for
`darwin-x64`, and `win-x64/node.exe` for `win32-x64`.

A version or URL that does not exist fails the build, because `npm pack` cannot fetch it. So does a
package that does not ship `index.js` as its bin. Nothing falls back to a different CLI.

The build records what it actually bundled in `build-version.json`: the CLI's source, package name,
exact version and integrity hash, and Node's exact version and SHA-256. A `latest` or a preview URL
is therefore readable afterwards as the version it turned into.

The CLI ships no lockfile, so `npm install` picks its dependencies when the installer is built, and
two builds of the same choice can carry different dependency versions. The `package-lock.json` that
npm writes stays in the bundled `cli/` folder, and `build-version.json` records its SHA-256 as
`lockfileSha256` and the number of packages installed from it as `dependencies`. Two builds with the
same `lockfileSha256` carry the same dependency tree.

Cutting a release candidate or beta pins `cli` to an exact version when it names an npm dist-tag,
whether `latest`, `next` or another. The tag is replaced with the version it resolves to at that
moment. An exact version, a pkg.pr.new URL and a file are left as they are: a version cannot move,
the only pkg.pr.new URL a build accepts names a commit, and a file has its SHA-256. So the candidate
and the release built from it carry the same CLI. A final release cannot change the file. The pin
stays on the release branch: the merge-back PR keeps main's own choice, as described under
[Finishing a candidate](#finishing-a-candidate).

To assemble the bundle locally, from the repository root:

```sh
bun desktop/scripts/cli-bundle.ts darwin arm64
```

The platform is `darwin` or `win32`, and the architecture is `arm64` or `x64`. The bundle is written
to `desktop/src-tauri/cli-bundle`.

CI bundles the CLI only on a tree that has `desktop/src-tauri/tauri.bundled-cli.conf.json`, as
`main` does. On a tree without it, the installer carries no CLI.

## Internal builds

For the step-by-step procedure, with what to check at each step, see the
[installer runbook](installer-runbook.md).

An internal build is an installer for the team to try, made from any branch. Nothing is published:
no release, no tag, and nothing on the Releases page.

Run **Internal build** from the Actions tab and choose the branch. Once the workflow is on the
default branch, the same run starts from a terminal:

```sh
gh workflow run internal-build.yml --ref my-branch
gh workflow run internal-build.yml --ref my-branch -f backend_tag=v1.0.3
```

The run builds the Bot images for that commit, then a Mac (Apple Silicon) installer and a Windows
(x64) installer. The Bot images are pushed tagged `sha-<commit>` and never `latest`, so the release
images stay where they are. The OpenBot images (`ghcr.io/copilotkit/openbot`, which runs the server
and every Bot's computer, and `openbot-supervisor`) are the published ones at `backend_tag`: `main`
unless you choose another, such as a version (`v1.0.3`) or a `test-<date>-<run>` tag.

Each installer is pinned to what the run built:

- its deployment version is `internal-<sha12>`, the first twelve characters of the commit
- its Bot images are the `sha-<commit>` images of that commit, and its OpenBot images those at
  `backend_tag`, all by digest

A pinned installer never asks for `releases/latest`. Opening it installs that exact build, and it
replaces whatever deployment is installed on the machine, keeping its data. OpenBot's database does
not migrate backwards, so switching to a build with older migrations is the tester's risk.

The installers are run artifacts, kept 30 days. Share them by linking to them from the run
summary, which lists one link per installer. The summary names the commit and the manifest version,
and each installer's own section there names its CLI and Node versions. Mac builds are ad-hoc signed
and Windows builds are unsigned, so the first open needs an exception on both. On a Mac, use the
exception described under [Desktop build versions](#desktop-build-versions). On Windows, SmartScreen
warns about an unknown publisher: choose **More info**, then **Run anyway**. For a signed Windows
build, see [Windows signing](windows-signing.md).

A CLI is bundled only on a tree that has `desktop/src-tauri/tauri.bundled-cli.conf.json`. On a
branch without it the installer carries no CLI, and the summary says "no CLI bundled".

Opening a released installer afterwards moves the deployment to that app's own release at its next
Start, keeping its data, unless the deployment is a newer release. See
[Desktop updates](desktop-updates.md#the-upgrade).

## Release candidates and betas

A release candidate or beta is a version people can try before it is the release. It is published
where testers can find it, and nowhere that would hand it to everybody else.

Run **Create release PR** with `kind` set to `rc` or `beta`. `bump` matters only for the first one,
because it chooses the version the candidate is heading for. After that the version keeps counting,
so `0.3.0-rc.1` is followed by `0.3.0-rc.2`.

The first run, started from `main`, cuts the branch `release/X.Y` and opens a release PR into it.
`from` is optional and only applies to this first run. It names the commit on `main` to cut from, as
a full commit SHA or a branch name, and the default is the tip of `main`. A short SHA does not work.
The run refuses a commit that is not on `main`.

Every later candidate runs from `release/X.Y`, by choosing that branch in **Use workflow from**. A
second run from `main` is refused, because the branch already exists. A `from` on a later run is
refused too.

A fix lands on `main` first, then goes onto `release/X.Y` through its own pull request, and then
becomes the next candidate. Merging the release PR is the publish, the same as for a stable release.
The publish workflow runs on pushes to `release/**`, and decides from the merged pull request that
a push is a candidate. A stable release is cut from `main` onto its release branch, never run from
a release branch.

A later release on a line that already shipped, such as `1.0.1` after `1.0.0`, uses the same
branch: run **Create release PR** from `release/X.Y` with `kind` `rc` and `bump` `patch`, which
makes `X.Y.(Z+1)-rc.1`. A run from `main` is refused, because the branch exists. Main's changes
since the last release reach the branch first through a pull request into `release/X.Y` that
carries main's tree at a chosen commit, so the candidate is what main's CI tested. A plain merge of
`main` can conflict wherever `main` changed a file again after a fix was cherry-picked (see
[Finishing a candidate](#finishing-a-candidate)).

Each candidate or beta is published as a GitHub prerelease. It is never Latest, so customers who
check for the latest release do not see it. Its Bot images are tagged with the version and
`sha-<commit>`, and never `latest`, and its OpenBot images are the ones published at that version.
A Mac (Apple Silicon) and a Windows (x64) installer are attached
to it, pinned to that version and to those images, the same as an internal build is. They are built
beside the release rather than before it, so the signing runs start as soon as the release and its
`container-images.json` exist, and they are attached when they are built, unless a signed one is
already there. The Mac one is ad-hoc signed until [Mac signing](#signed-mac-builds-and-the-updater)
is approved and replaces it with a signed one, pinned the same way. Mac signing also adds the Intel
installer. The Windows one is unsigned until [Windows signing](windows-signing.md) is approved and
replaces it with a signed one, pinned the same way. Until then the first open needs the exceptions
described under [Internal builds](#internal-builds). Link a candidate's installers by its version,
as described under [Download links](#download-links).

A candidate writes its notes under `## Unreleased` on its release branch, where publishing it reads
them: the notes of every pull request since the previous stable release, as for a stable release
(see [Where the notes come from](#where-the-notes-come-from)), fixes merged into the branch
included. The next candidate and the final write them again from the descriptions, so a note edited
between candidates is the one that ships. What was under `## Unreleased` before notes moved into
descriptions is read from the commit the first candidate was cut from, so it counts once.
[Check the notes against the code](#check-the-notes-against-the-code) before the first candidate is
cut. A candidate also fixes the CLI choice, as described under
[Which Intelligence CLI an installer carries](#which-intelligence-cli-an-installer-carries).

`release-policy.json` describes one release: the versions it upgrades from, its database transition,
downtime and recovery, and the version it was written for. Publishing refuses a policy that names
another version. Its candidates, betas and final share it, so **Create release PR** moves its
`version` along within one release, `v0.3.0` to `v0.3.0-rc.1` to `v0.3.0`, and changes nothing
else. A policy written for an earlier release is left alone: write the new release's policy into
the release PR before merging it. A final may not change the policy beyond its version.

`requiresDowntime` is false for a release whose migrations the previous release still works
against, which is the rule: old and new servers share the database while a rolling upgrade runs. A
release that cannot keep to it declares `true`, and the `openbot` chart it attaches must say the
same in its `Chart.yaml` annotation `openbot.ai/requires-downtime`, which makes `helm upgrade`
stop every old server before a new one starts. Publishing refuses a policy and a chart that
disagree.

## Finishing a candidate

Run **Create release PR** with `kind` set to `final`, from `release/X.Y`. A final started from
`main` is refused, with a message telling you to run it from the release branch. `bump` has no
effect, because the version is the candidate's version without its suffix.

The tip of `release/X.Y` must carry a candidate tag. If the branch has moved on since its last
candidate, the run stops with "Cut a new candidate first". A final ships what a candidate was
tested as, so it is cut from the commit a candidate was published from and nothing newer.

The final release PR writes the changelog's `## X.Y.Z` section, with an empty `## Unreleased`
above it, and moves the same version files as any release. When
it merges, the publish workflow compares the release against its candidate before it builds
anything, and fails if anything else changed. The allowed difference is:

- the `version` in `package.json`
- `CHANGELOG.md`
- the `version` in `release-policy.json`
- the `OPENBOT_BACKEND_TAG` line in `backend-images.env`
- the `openbot-desktop` version in `desktop/src-tauri/Cargo.toml` and `Cargo.lock`

A final also cannot change `desktop/intelligence-cli.json`, so it bundles the CLI the candidate
pinned.

The final is a normal release: its installers are attached, and it becomes Latest, with its Bot
images tagged `latest`, only when no newer release already is, and only once its signed Mac and Windows
installers are attached (see [Which release is Latest](#which-release-is-latest)). A patch to an
older line can be released while a newer release is out, and that does not move Latest back.

The smoke journey is still required before a final. See
[The one thing CI cannot do](#the-one-thing-ci-cannot-do). The PR body asks for the result, as it
does for any stable release.

Afterwards the publish workflow opens a PR titled "Merge release/X.Y back into main", after every
release published from `release/X.Y`, a final or a stable release. The version and the changelog
section exist only there until it merges.

The PR comes from `merge-back/vX.Y.Z`, not from `release/X.Y`. The workflow makes that branch at the
tip of `release/X.Y`, and puts main's `desktop/intelligence-cli.json` and `backend-images.env`
back on it when they differ. The candidate pinned the CLI to an exact version and the OpenBot images
to the release's tag for the release only, so main keeps its own choices, such as `latest` and
`main`. A push to `merge-back/vX.Y.Z` is not a release.

A PR opened by a workflow does not start CI, so push an empty commit to `merge-back/vX.Y.Z` or close
and reopen the PR before merging. If the merge conflicts, a person resolves it.

The repository allows merge commits only (from 24 Dec 2026; before, it allowed squash and rebase
merges only), so the merge-back PR lands as a merge commit: `gh pr merge <number> --merge`, and
`main` gains the release branch's history, its tag included. The notes of the next release still
start where the last one stopped (see [Where the notes come from](#where-the-notes-come-from)): they
are read along `main`'s first parents, which are the merge commits of its pull requests. A later
candidate on the same branch that needs main's changes still takes them by carrying main's tree, as
described under [Release candidates and betas](#release-candidates-and-betas), not by merging
`main`.

## Download links

Every release carries each installer twice: under the name Tauri gives it, which contains the
version, and under a fixed name that is the same in every release. A web page links to the fixed
name. On a candidate or beta the publish workflow attaches both for its ad-hoc and unsigned
installers, and the signing runs replace both with the signed ones. On a stable release the publish
workflow attaches no installer at all: the signing runs attach both names from the signed
installers, which are the only installers a stable release carries:

| Platform | Address |
|---|---|
| Mac, Apple silicon | `https://github.com/CopilotKit/OpenBot/releases/latest/download/OpenBot-mac-arm64.dmg` |
| Mac, Intel | `https://github.com/CopilotKit/OpenBot/releases/latest/download/OpenBot-mac-x64.dmg` |
| Windows, x64 | `https://github.com/CopilotKit/OpenBot/releases/latest/download/OpenBot-windows-x64-setup.exe` |

These names are a public address. Do not change them: every page that links to one breaks.
[`scripts/release-download-names.sh`](../scripts/release-download-names.sh) maps the Tauri names to
them, and the publish and signing workflows fail on an installer it does not know.

`releases/latest/download` goes to the release marked Latest. A candidate or beta is never Latest,
so these addresses never give one. Link a prerelease by its version instead, for example
`https://github.com/CopilotKit/OpenBot/releases/download/v0.3.0-rc.1/OpenBot-mac-arm64.dmg`.

A stable release becomes Latest only once both signing runs have attached their signed installers
under both names (see [Which release is Latest](#which-release-is-latest)), so these addresses
always give signed builds, and the Intel one always exists. Until then they give the previous
release's. Each signing run replaces its installers under both names, and running it again replaces
them again.

On a candidate or beta, the publish workflow's `installers` job runs while the signing runs may be
attaching, so it never replaces anything
([`scripts/release-attach-installers.sh`](../scripts/release-attach-installers.sh)): it uploads an
installer, and its fixed-name copy, only when the release has no asset of that name, without
`--clobber`, and when a signing run attached that name meanwhile it keeps the signed one. The
fixed-name copy is made from the installer as the release has it, so when the signed one is already
there the copy is signed too. A signing run always attaches with `--clobber`, so whichever runs
first, the signed build is what stays, under both names. A re-run of the publish workflow does the
same: it adds what is missing and keeps everything else, signed or not, so it never puts an unsigned
build back over a signed one. A fixed name left stale by an interrupted signing upload is put right
by running that signing run again. To replace an attached installer with a new build, delete it from
the release first, then re-run.

Linux installers are not attached to a release yet.

### downloads.copilotkit.ai

The website links to `downloads.copilotkit.ai`, which serves a copy of the Latest stable release's
signed installers:

| Platform | Address |
|---|---|
| Mac, Apple silicon | `https://downloads.copilotkit.ai/latest/OpenBot-mac-arm64.dmg` |
| Mac, Intel | `https://downloads.copilotkit.ai/latest/OpenBot-mac-x64.dmg` |
| Windows, x64 | `https://downloads.copilotkit.ai/latest/OpenBot-windows-x64-setup.exe` |
| Update feed | `https://downloads.copilotkit.ai/latest/latest.json` |
| The regular app, for an installed native one ([The native app](#the-native-app)) | `https://downloads.copilotkit.ai/latest/regular.json` |

Each stable release's installers also stay under their versioned names, for example
`https://downloads.copilotkit.ai/releases/v0.3.0/OpenBot_0.3.0_aarch64.dmg`. Those never change, so
they are cached for a year; the `latest/` addresses are cached for five minutes. Signed apps read
their [update feed](#the-updater) here, and GitHub's copy only when this address does not answer.
This copy of the feed names this address for each update it lists: a platform's `url` that is the
release's own GitHub download of a file the sync put under `releases/<tag>/` (the versioned
installers and the Mac updater archives) becomes `https://downloads.copilotkit.ai/releases/<tag>/<file>`,
and every other byte, each `signature` included, is the release's `latest.json` as the signing runs
wrote it (minisign signs the file, not its URL). The sync checks each of those addresses answers
before it uploads the feed, and fails otherwise. The release's own `latest.json` on GitHub is never
changed.

**Downloads sync** ([`downloads-sync.yml`](../.github/workflows/downloads-sync.yml), running
[`scripts/downloads-sync.sh`](../scripts/downloads-sync.sh)) keeps it in step. The signing run that
makes a stable release Latest starts it ([`scripts/release-make-latest.sh`](../scripts/release-make-latest.sh)),
so the addresses follow within minutes; it also runs every six hours in case anything drifted, and
by hand. Each run:

- reads the release GitHub marks Latest, which is never a candidate, a beta or a draft;
- checks it carries `latest.json` and every installer under its fixed download name, and that each
  versioned installer is the same file as its fixed-name copy, so both are the signed build;
- compares each file's SHA-256 with what the bucket holds, uploads only what differs, and
  invalidates `/latest/*` only when something under `latest/` changed;
- removes the installers of every release older than the Latest one from `releases/<tag>/`, and
  invalidates each removed path ([Older installers](#older-installers)).

It also copies everything else the Desktop app downloads for that release, so the app can fetch it
all from this address and go to GitHub only when it does not answer
([`scripts/downloads-images.ts`](../scripts/downloads-images.ts), a second step of the same job):

| Key | What | Cache-Control |
|---|---|---|
| `releases/<tag>/container-images.json`, `releases/<tag>/desktop-images.json`, `releases/<tag>/OpenBot-darwin-*.app.tar.gz` | the release's image pins, the list of every image the app may pull for it (which an older app reads to get the release ready before its Update click) and the Mac updater archives (in `downloads-sync.sh`) | a year, immutable |
| `releases/<tag>/<tag>.tar.gz` | the source archive a deployment is laid out from, as `github.com/CopilotKit/OpenBot/archive/refs/tags/<tag>.tar.gz` serves it | a year, immutable |
| `tools/podman/v<version>/<file>`, `tools/compose/v<version>/<file>` | every Podman installer and Compose binary the release's `desktop/src-tauri/src/install.rs` pins, under the upstream file name, checked against those pins | a year, immutable |
| `v2/` | `{}` (`application/json`), so a registry client's first request answers | five minutes |
| `v2/<repo>/manifests/<tag>` | the bytes ghcr.io serves for the tag, typed by their `mediaType`; invalidated whenever it changes | five minutes |
| `v2/<repo>/manifests/sha256:<hex>` | each index, and every manifest it names (every platform and every attestation), byte for byte | a year, immutable |
| `v2/<repo>/blobs/sha256:<hex>` | each config and layer of those (`application/octet-stream`) | a year, immutable |
| `v2/<repo>/referrers/sha256:<hex>` | an empty OCI image index (`application/vnd.oci.image.index.v1+json`) for each of those manifests | five minutes |

The `v2/` tree is a read-only copy of the OCI Distribution API, at ghcr.io's own paths: `<repo>` is
the ghcr.io path unchanged, such as `copilotkit/openbot-supervisor`, so Docker and containerd pull
`downloads.copilotkit.ai/<repo>@<digest>` (or use it as a mirror for `ghcr.io`) exactly as they
pull from ghcr.io. Indexes are copied byte for byte, so every digest stays the same, and whole:
Docker 29's containerd image store fetches every manifest an index names, attestations included,
and asks the referrers API (`/v2/<repo>/referrers/<digest>`) for each, and a 403 for either fails
its pull. The empty referrers index is a valid answer (OCI distribution spec, "Listing Referrers")
that says nothing refers to the manifest. S3 cannot send `Docker-Content-Digest`, and clients do not need
it: they hash what they receive. A key that is not there answers 403, not 404 (CloudFront has no
`ListBucket`), and containerd moves on to its next host, ghcr.io, on any 4xx.

Docker Hub's images are copied the same way under `v2/docker.io/<repo>/`, official images under
`library/` (`v2/docker.io/library/busybox`), so a client uses `downloads.copilotkit.ai/docker.io` as
the mirror for `docker.io`. quay.io's are copied under `v2/quay.io/<repo>/`: the Podman engine machine
images, which the app downloads itself from the first setup screen as plain blobs
(`v2/quay.io/podman/machine-os/blobs/<digest>`, then quay.io), and builds the machine from
(`desktop/src-tauri/src/early_downloads.rs`). Images on any other registry are left where they are.

Which images: every image the release's `container-images.json` pins, all of them, and every image
`desktop-images.json` on the release names. The `image list` job of the publish workflow writes that
list with the app's own code (`desktop/src-tauri/src/release_images.rs`, run as
`cargo run --example release_images`), and `tag and release` waits for it and attaches it with
`container-images.json`, so a release is never published without it: the images Compose names for
every Bot the app can install (`pgvector` included), the two sign-in images, the bundled CLI's back
end images (its runtime images at its release's tag, its pinned ones and the Kubernetes system
images), and the cluster's own images that the host's engine pulls when k3d creates the cluster (the
k3s node image and k3d's proxy and tools, at the digests the CLI gives k3d), and the engine machine
images Podman's machine is built from (`quay.io/podman/machine-os`, by the digests
`early_downloads.rs` pins). A release published
before this carries no list, and only its `container-images.json` images are copied;
`DOWNLOADS_IMAGES_FILE` names a list to use instead. Images
are read with [crane](https://github.com/google/go-containerregistry) (a pinned release, checked by
SHA-256). An image named by digest whose manifest the bucket already holds is not read again, which
keeps the scheduled run inside Docker Hub's pull limits; tags are read on every run.

The images are copied first, before `downloads-sync.sh` writes `latest/`, and the step ends by
asking `https://downloads.copilotkit.ai` for every image's top manifest (`HEAD`, asked again twice
after ten seconds). Any that does not answer 200 fails the job, named, so `latest/` never moves to a
release whose images are not there. To check a release's images by hand, with no AWS credentials:

```sh
GITHUB_REPOSITORY=CopilotKit/OpenBot DOWNLOADS_VERIFY_ONLY=1 bun scripts/downloads-images.ts
GITHUB_REPOSITORY=CopilotKit/OpenBot DOWNLOADS_VERIFY_ONLY=1 DOWNLOADS_TAG=v0.3.4 bun scripts/downloads-images.ts
```
Each object is compared with what S3 holds by SHA-256, Content-Type and Cache-Control, and only what
is missing or differs is read and uploaded: blobs first, then manifests, then tags, so nothing is
served before what it names. Every new object is then fetched once through the address, so the
distribution's Origin Shield (us-east-1) holds it before anyone installs.

To copy the images of a release published before it listed them, generate the list and pass it,
from a checkout with admin credentials for the account:

```sh
git show v0.3.3:docker-compose.yml > /tmp/compose.yml
gh release download v0.3.3 -p container-images.json -O /tmp/container-images.json
npm pack "$(git show v0.3.3:desktop/intelligence-cli.json | jq -r .cli)" --pack-destination /tmp
tar -xzf /tmp/copilotkit-*.tgz -C /tmp package/index.js
cargo run --manifest-path desktop/src-tauri/Cargo.toml --example release_images -- \
  /tmp/compose.yml /tmp/container-images.json /tmp/package/index.js > /tmp/desktop-images.json
GITHUB_REPOSITORY=CopilotKit/OpenBot DOWNLOADS_BUCKET=copilotkit-openbot-downloads \
  DOWNLOADS_DISTRIBUTION_ID=EQ4EH8L79LPGX DOWNLOADS_TAG=v0.3.3 \
  DOWNLOADS_IMAGES_FILE=/tmp/desktop-images.json bun scripts/downloads-images.ts
```

When the Latest release lacks some of those files, the run fails and changes nothing, so the
addresses keep serving the previous signed installers. A Latest release with none of them was
published before signing attached any, as v0.2.0 was: that is not drift, so the run succeeds with
"no signed installers yet; nothing to sync" and does not touch AWS. A release asked for by tag must
have them all. Apart from the installers of releases older than the Latest one
([Older installers](#older-installers)), nothing is ever deleted.

To run it by hand, from `main`:

```sh
gh workflow run downloads-sync.yml --ref main              # the Latest release
gh workflow run downloads-sync.yml --ref main -f tag=v0.3.0  # releases/v0.3.0/ only
gh workflow run downloads-sync.yml --ref main -f tag=v1.0.0-rc.1  # a candidate or beta
```

A candidate or beta is mirrored too, so its installs download from this address: asked for by tag,
its images and its `releases/<tag>/` files (cached for five minutes, since its signing runs may
still replace an installer), and never `latest/`, which stays the Latest stable release's. Each
scheduled or Latest run also copies the images, source archive and pinned tools of every published
prerelease newer than Latest and under 30 days old, so a candidate is covered within six hours of
publishing without anyone dispatching a run. A draft is never mirrored: the sync's token is
read-only, which GitHub shows no draft, and a stable release is published before any run is
started for it ([Which release is Latest](#which-release-is-latest)). The publish workflow does
not dispatch the sync for a prerelease: it runs from the release branch's own copy of
`publish-release.yml`, so that would have to land on each release branch; dispatch it by hand to
cover a candidate sooner.

Behind the address, in AWS account `604598162673`: a private, versioned S3 bucket
`copilotkit-openbot-downloads` (us-east-1), read only by CloudFront distribution `EQ4EH8L79LPGX`
through an origin access control, with an ACM certificate for `downloads.copilotkit.ai` and alias
records in the `copilotkit.ai` zone. The distribution is `PriceClass_All` with HTTP/3, IPv6 and
Origin Shield in us-east-1, and uses the managed CachingOptimized policy, which honors each object's
Cache-Control and leaves query strings out of the cache key. All of it is managed by hand in the
console, not by infrastructure as code. The workflow signs in as the role `openbot-release-downloads`
with GitHub's OIDC token, so there is no stored key. The role trusts only `downloads-sync.yml` on
`main`, and may only read and write the bucket's objects, delete those under `releases/` (the
installers of older releases, [Older installers](#older-installers)), and invalidate that
distribution. The role
ARN, bucket and distribution are written in the workflow; none is a secret.

### Older installers

When a stable release becomes Latest, the installers of every older release are removed, from the
GitHub releases and from `releases/<tag>/` in the bucket. A fresh install lays out the Latest
release's server stack whatever installer started it, and an older app may not set that stack up
as it needs: an installer from 1.0.3 or before writes no install token, which the 1.1 server
requires, so it crash-loops. One rule decides what goes, for both places
([`scripts/release-older-installers.sh`](../scripts/release-older-installers.sh)).

- **Older** means a tag that is a version (`vX.Y.Z` or `vX.Y.Z-<pre>`) below the Latest one by
  semver: a lower `X.Y.Z`, or a candidate or beta of the Latest version itself.
- **Removed**, from each older release: every installer, under its versioned name and its fixed
  name (`.dmg`, `.exe` and `-setup.exe`, `.msi`, `.AppImage`, `.deb`, `.rpm`), and each one's `.sig`.
- **Kept**: everything else, on every release. `latest.json`, the updater archives
  (`.app.tar.gz`) and their `.sig`, `container-images.json`, `desktop-images.json`, the source
  archives, `release-manifest.json` and the provenance. Installed apps fetch
  `container-images.json` and the source at run time to repair, and update from the Latest
  release's feed. The Latest release, anything newer (such as the next candidate), and any tag that
  is not a version keep everything.

Both sides read the Latest release from GitHub, never from an argument, so a mistyped tag cannot
remove the installers the website links to. Running either again changes nothing.

When it runs:

- **GitHub, signing path:** `scripts/release-make-latest.sh` runs
  `scripts/release-older-installers.sh github` right after it makes the release Latest and starts
  Downloads sync, with the attach job's `contents: write`. If a removal fails, the feed is still
  checked and the job then fails, naming the command to run again.
- **GitHub, finish at 100%:** by hand, as a step of [Ramp, finish and roll back](#ramp-finish-and-roll-back).
- **Bucket, both paths:** the last step of Downloads sync, `scripts/release-older-installers.sh bucket`,
  on every run for the Latest release (the one the signing run starts, the one step 3 of finish at
  100% starts, and the scheduled ones), never on a run for one tag. It removes the selected objects
  and invalidates each removed path on the distribution, as they were cached for a year. The role
  `openbot-release-downloads` may delete only under `releases/` (`s3:DeleteObject` on
  `arn:aws:s3:::copilotkit-openbot-downloads/releases/*`).

Downloads sync has only `contents: read` on the repository, so it never touches the GitHub
releases; the finish-at-100% path removes those by hand. `scripts/release-draft.test.ts` fails if
any job that distributes a release is given `contents: write`. To see what would go, and then remove it,
from a checkout of `main` with `gh` signed in:

```sh
GITHUB_REPOSITORY=CopilotKit/OpenBot scripts/release-older-installers.sh github --dry-run
GITHUB_REPOSITORY=CopilotKit/OpenBot scripts/release-older-installers.sh github
```

The bucket side lists the same way with admin credentials for the account:
`GITHUB_REPOSITORY=CopilotKit/OpenBot DOWNLOADS_BUCKET=copilotkit-openbot-downloads DOWNLOADS_DISTRIBUTION_ID=EQ4EH8L79LPGX scripts/release-older-installers.sh bucket --dry-run`.

**Restoring one.** The bucket is versioned, so a removal only adds a delete marker and the
installer's earlier version is still there. Removing the marker brings it back, then invalidate its
path. This needs admin credentials for the account, as deleting a version is not something the
sync's role may do:

```sh
key=releases/v1.0.3/OpenBot_1.0.3_aarch64.dmg
aws s3api list-object-versions --bucket copilotkit-openbot-downloads --prefix "$key" \
  --query 'DeleteMarkers[?IsLatest].VersionId' --output text
aws s3api delete-object --bucket copilotkit-openbot-downloads --key "$key" --version-id <that id>
aws cloudfront create-invalidation --distribution-id EQ4EH8L79LPGX --paths "/$key"
```

On GitHub a removed asset is gone. To put one back, download it from the bucket (restored as above
if needed) and attach it again: `gh release upload v1.0.3 OpenBot_1.0.3_aarch64.dmg -R CopilotKit/OpenBot`.
The fixed-name copies and installer `.sig` files are not in the bucket, so they cannot be put back
this way; the fixed names are the same files as the versioned ones, and can be uploaded again under
their fixed names from those.

## Staged rollout

A stable release can go to a share of people first: a share of new downloads from
`downloads.copilotkit.ai/latest/`, and the same share of installed apps' update checks. Everyone
else keeps getting the Latest release until the share is widened.

It has three parts:

- **Hold Latest.** The repository variable `RELEASE_HOLD_LATEST` lists release tags, separated by
  spaces or commas, such as `v1.1.0`. A listed release is signed as usual, but the signing run that
  would make it Latest publishes it not Latest instead, as its rollout starts
  ([`scripts/release-make-latest.sh`](../scripts/release-make-latest.sh)). So `releases/latest`,
  `downloads.copilotkit.ai/latest/` and both update feeds keep serving the release before it. It is
  a draft until then, like any stable release, and published only now, signed and with a full feed,
  because the rollout copies it to downloads.copilotkit.ai, where its `releases/<tag>/` files are
  public anyway, with a token that cannot see a draft. Its images are still tagged `latest`. Set the
  variable before the release PR merges: a signing run sees it as it was when the run was
  dispatched, so a tag added later is not seen. A rollout is only ever started on purpose, never by
  a hold: the branch `release-hold-latest/<tag>` holds a release for a check and starts nothing
  ([Hold for a check](#which-release-is-latest)), and while it exists it wins over the variable.
- **Start a rollout by hand.** A release with the native app starts its rollout as it is published
  ([The native app](#the-native-app)). For any other whose signing already started, or one held for a
  check whose rollout is now wanted, start it from your own shell once the release carries every
  signed installer and a full feed (and its hold branch, if any, is deleted). Publish it not Latest,
  then copy its rollout files:

  ```sh
  gh release edit v1.1.0 -R CopilotKit/OpenBot --draft=false --latest=false
  gh workflow run downloads-sync.yml --ref main -f tag=v1.1.0 -f rollout=true
  ```

  The sync refuses a draft, so the publish comes first. Add the tag to `RELEASE_HOLD_LATEST` too, so
  a signing run of it started later holds it from Latest.
- **Rollout files.** Instead of making it Latest, that signing run starts Downloads sync with
  `rollout` set. The sync copies the release's images and `releases/<tag>/` files as for any tag,
  and puts under `rollout/<tag>/` what `latest/` would hold if it were Latest: each signed installer
  under its fixed name and the rewritten `latest.json` and `regular.json`, with the same checks. To
  run it by hand:
  `gh workflow run downloads-sync.yml --ref main -f tag=v1.1.0 -f rollout=true`.
- **Edge split.** The CloudFront Function `openbot-downloads-rollout`
  ([`scripts/downloads-rollout.js`](../scripts/downloads-rollout.js), cloudfront-js-2.0) runs on
  the viewer request of the distribution's default behavior. For the files under `latest/`
  (the three fixed names, `latest.json` and `regular.json`) it hashes the release tag and the viewer's address, its
  /64 for IPv6, to a number from 0 to 99. Below the percent, it rewrites the request to
  `rollout/<tag>/<same file>`; otherwise the request stays on `latest/`. Every other path, `v2/`,
  `releases/` and `tools/` included, passes through. The function runs before the cache, so each
  folder is cached under its own key. A viewer gets the same answer for the feed and the installer
  on every request, a wider percent keeps everyone the narrower one had, and each release draws a
  new cohort. The tag and the percent are the keys `rollout-tag` and `rollout-percent` in the
  CloudFront KeyValueStore `openbot-downloads-rollout`; a missing or malformed value sends every
  request to `latest/`.

An app that installed the newer release and later lands outside the share reads the older feed,
and is offered nothing, because the updater only offers a newer version.

### Ramp, finish and roll back

Each change to the key value store reaches every edge location within seconds, with no change to
the function or the distribution. From a shell with admin credentials for the account:

```sh
kvs="$(aws cloudfront describe-key-value-store --name openbot-downloads-rollout \
  --query KeyValueStore.ARN --output text)"
etag() { aws cloudfront-keyvaluestore describe-key-value-store --kvs-arn "$kvs" --query ETag --output text; }
aws cloudfront-keyvaluestore put-key --kvs-arn "$kvs" --if-match "$(etag)" --key rollout-tag --value v1.1.0
aws cloudfront-keyvaluestore put-key --kvs-arn "$kvs" --if-match "$(etag)" --key rollout-percent --value 5
```

- **Ramp:** put `rollout-percent` again, for example `25`.
- **Roll back:** put `rollout-percent` to `0`. Every request is on `latest/` again. Apps that
  already installed the newer release keep it.
- **Finish at 100%:**
  1. Remove the tag from `RELEASE_HOLD_LATEST`.
  2. Carry the security floor to it, if the Latest release has one
     (`GITHUB_REPOSITORY=CopilotKit/OpenBot scripts/release-security-floor.sh v1.1.0`), then publish
     the release (a no-op once its rollout started it) and mark it Latest in one edit:
     `gh release edit v1.1.0 -R CopilotKit/OpenBot --draft=false --latest` (on its release page,
     **Set as the latest release**, and **Publish release** if it is still a draft). Instead of
     steps 2 to 4,
     `RELEASE_TAG=v1.1.0 MAKE_LATEST=true GITHUB_REPOSITORY=CopilotKit/OpenBot scripts/release-make-latest.sh`
     with your own `gh` token does all three, and checks the feed.
  3. Run Downloads sync for the Latest release, `gh workflow run downloads-sync.yml --ref main`, and
     wait for it to finish, so `latest/` serves the release.
  4. Remove the installers of every older release from GitHub, which the signing run would have
     done had it made the release Latest ([Older installers](#older-installers)):
     `GITHUB_REPOSITORY=CopilotKit/OpenBot scripts/release-older-installers.sh github`. The sync in
     step 3 has already removed them from the bucket.
  5. Remove the function's association from the default behavior (console: the distribution,
     Behaviors, the default behavior, Function associations, Viewer request: No association), then
     put `rollout-percent` to `0`.

Between steps 3 and 5, `latest/` and `rollout/<tag>/` hold the same release, so nobody in the share
is sent back to the older one.

The test path `/rollout-test/latest/<file>` routes the same way, to `latest/` or `rollout/<tag>/`.
It exists so the function can be attached to a test cache behavior (`/rollout-test/*`) and shown
answering both ways through the real distribution before it touches `latest/`. With no such
behavior it is never reached, and on the default behavior it serves what `latest/` would.

## Security floor

A forced update, for a release with a security problem and for nothing else. The security floor
names the lowest safe release of OpenBot Desktop, the back end OpenBot Desktop runs on the computer,
OpenBot Mobile and the Recorder. An app below its floor shows one notice, "This version of OpenBot
has a security problem. Update to keep using it.", and nothing else until it is updated. OpenBot
Desktop also stops the back end it runs on the computer: no Bot runs and routines pause, and nothing
is deleted. Update and restart then upgrades the back end at the next start, as every update does.

**Never for a company's own OpenBot.** OpenBot Desktop's own back end always follows the floor,
because it ships with the app. Any other OpenBot follows it only when the floor lists its address
under `cloud`, which names OpenBot Cloud's addresses and nothing else. So OpenBot Desktop, OpenBot
Mobile and the Recorder connected to a company's server ignore the floor, and so does that server.

### How it works

- **The document.** `security-floor.json`, beside `latest.json` on the Latest release, and copied by
  Downloads sync to `downloads.copilotkit.ai/latest/security-floor.json`. The apps read it from
  there first and from `releases/latest/download/security-floor.json` when that fails. Each app
  names both itself, never `shared/`, which every self-hosted OpenBot ships
  ([`tests/security-floor-addresses.test.ts`](../tests/security-floor-addresses.test.ts) holds the
  copies equal).
- **Its own signature.** Tauri signs each installer, and nothing signs `latest.json` itself, so a
  field there would be unauthenticated. The floor is `{ "payload": <base64>, "signature": <base64> }`:
  the signature is Ed25519 over the payload's exact bytes. An app reads nothing in the payload until
  the signature verifies against a public key it was built with (`keys` in
  `shared/security-floor.json`). The payload names `kind: "openbot-security-floor"`, a `serial`, when
  it was `issued`, the `floors` per app and the `cloud` addresses.
- **Only up.** An app keeps the floor with the highest serial it has verified and ignores any with a
  lower one, so a replayed old floor can't lift a block. Each new floor's serial is the published
  one's plus one, and a floor raised by mistake is undone by signing a newer one with a lower floor
  (`lower`).
- **When apps check.** At launch, then OpenBot Desktop every 12 to 18 minutes, on the update
  check's schedule, and the phone app and the Recorder every six hours. Offline, the floor the
  app kept still holds. An app that has never verified a floor runs as normal.
- **OpenBot Cloud.** Cloud's server reads the same signed floor and raises its oldest supported app
  releases with it, so an app below the floor is refused with the update screen even if it has not
  read the floor yet. A server reads it only when its deployment turns that on; it is off by default.
- **Releases carry it.** A release that becomes Latest carries the Latest release's floor on
  ([`scripts/release-security-floor.sh`](../scripts/release-security-floor.sh), run by
  [`scripts/release-make-latest.sh`](../scripts/release-make-latest.sh)), so a new release never
  drops it. A release keeps the floor with the higher serial.

### Raising it

1. Publish the fixed release first and let it become Latest. The workflow refuses a floor above the
   Latest release, because an app below it would have no update to reach.
2. Run the Security floor workflow on `main`
   ([`.github/workflows/security-floor.yml`](../.github/workflows/security-floor.yml)) with the
   lowest safe release of each affected app. An empty input keeps the published floor for that app.
3. A required reviewer of the `security-floor` environment approves the `sign` job. It is the only
   place the signing key can be read, and it has no write access. The `publish` job puts the signed
   floor on the Latest release and starts Downloads sync; it never sees the key.

### One-time setup

- **The key pair.** Made on the release owner's own machine, never on a release host or a runner:
  `openssl genpkey -algorithm ed25519 -out security-floor.pem`. The private key goes in the
  `security-floor` environment's secret `SECURITY_FLOOR_SIGNING_KEY` and in the company password
  manager, and nowhere else. The public key, in the form the apps read, comes from
  `SECURITY_FLOOR_SIGNING_KEY="$(cat security-floor.pem)" bun scripts/security-floor-sign.ts --public`.
  It goes in `keys` in `shared/security-floor.json`, in a reviewed PR, before the next release:
  only apps built with it can verify a floor.
- **The environment.** Create the protected GitHub environment `security-floor` with required
  reviewers and deployment branches limited to `main`, and add the secret above.
- **A second key.** `keys` is a list so a new key can ship in releases before the old one is retired.

## What merging does

`publish-release.yml` runs on every push to `main` and to `release/**`, and starts by deciding
whether the commit is a release at all. It asks the API for the pull request that produced the
commit, and requires that the head branch matches `release/publish/vX.Y.Z`, with a `-rc.N` or
`-beta.N` suffix for a candidate or beta, that the branch is in this repository, and that the pull
request carries the `release` label. A fork can name a branch anything; it cannot add a label.

Every release merges only into the `release/X.Y` its version names: a version without a suffix as
a stable release (compared with its last candidate when one was cut), a candidate or beta as a
prerelease. A labelled release PR merged anywhere else, `main` included, fails the run: nothing is
released from `main`.

Then, in order:

- the commit is tagged with its version before anything else (`release refs`). The workflow's
  token cannot create a ref whose commit's `.github/workflows` differ from `main`'s, and `main`
  keeps moving while a release is out, so when it is refused the CI App's token, which holds the
  workflows permission, makes the tag (`scripts/release-refs.ts`). A publish that fails after this
  leaves the tag without a release: re-run its failed jobs, or delete the tag to cut that version
  again from a new commit
- the version in the tree is checked against the branch that is publishing it, and the changelog is
  checked for a section with that number
- the commit is checked, as described under [What has to be green](#what-has-to-be-green): the full
  CI suite, or, when a commit CI passed has a tree that differs from the release commit's only in
  the release files and tests, that run and only what differs: nothing for the same tree, the checks
  that read the release files, and the changed tests
- the OpenBot images, `ghcr.io/copilotkit/openbot` (the server and every Bot's computer) and
  `openbot-supervisor`, are taken at the tag `backend-images.env` names, the release's version,
  and pinned by digest in `container-images.json`, where `openbot`, `server` and `agent-computer`
  all name the one image. The run stops if one is missing or lacks an architecture it needs
- the Bots and harnesses in this tree are built from the commit and published, one image each, at
  `ghcr.io/copilotkit/openbot-<name>`. Those are `linux/amd64` and `linux/arm64`, built on native
  runners of each architecture and joined into one manifest list, because the machines pulling them
  are laptops as well as servers. `.github/published-images.json` is the list, and CI fails if it
  stops matching the Dockerfiles in the tree. Build once, promote by digest: every push to `main`
  builds them under `sha-<commit>` (`commit-images.yml`), and a Bot whose Dockerfile inputs have not
  changed since such a build is not built again. Its digest is tagged with the release's version
  after its provenance verifies (images.yml of this repository, from `main` or a release branch, an
  ancestor of the release commit, at most 7 days old, both architectures), so the release ships the
  bytes `main` built. The run's summary says which Bots were reused and why each other one was built
  (`scripts/image-reuse.ts`)
- a build provenance attestation is signed with the workflow's OIDC identity and pushed alongside
  every image built, and a reused image gets a promotion attestation
  (`https://open.bot/attestations/promotion/v1`) naming the tags it was given and the build it came
  from
- a GitHub Release is created on the tag, carrying the changelog section as its notes
  (for a candidate or beta, what is under `## Unreleased`), `container-images.json`, the source
  archive, the `openbot` and `openbot-bundle` chart packages, the release manifest,
  `release-charts.json` (both charts with their addresses and checksums) and the provenance bundle
  (`release-provenance.sigstore.json`) as assets. A candidate or beta is marked as a
  prerelease and never Latest. A stable release is created as a draft, not Latest, with no installers yet
- for a stable release signed at its cut (see
  [Signed Mac builds](#signed-mac-builds-and-the-updater)), `signed installers` attaches the
  Windows installer and its updater signature, then the Mac `.dmg` files and archives, lists them
  all in `latest.json`, and publishes the release as Latest when `verify` decided it becomes Latest. The
  steps below are for every other release
- a stable release that carries the native app takes its Intel Mac files from there, and the other
  regular builds for `regular.json`. Its native builds are signed from the tag, and a person publishes it once they are tested
  ([The native app](#the-native-app))
- [Desktop macOS signing](#signed-mac-builds-and-the-updater) is dispatched on the tag straight
  away. It waits for a `macos-signing` reviewer, then builds both Macs and attaches the signed `.dmg`
  files to the release, under both names. For a stable release it also attaches the updater
  archives and lists them in `latest.json`, and then publishes the release as Latest when `verify` decided
  it becomes Latest and Windows signing has already attached and listed its installer (see
  [Which release is Latest](#which-release-is-latest)). A candidate or beta's signed `.dmg` is
  pinned to its images, and has no updater archive and no `latest.json`
- [Desktop Windows signing](windows-signing.md) is dispatched on the tag at the same moment. It
  waits for a `windows-signing` reviewer, then attaches the signed `-setup.exe` under both names. A
  candidate or beta's is pinned to its images. For a stable release it then waits for a
  `macos-signing` reviewer to sign the installer for the updater, attaches that signature, lists the
  installer in `latest.json`, and publishes the release as Latest when `verify` decided it becomes Latest
  and Mac signing has already attached and listed its installers
- for a candidate or beta only, its macOS (Apple silicon) and Windows installers are built from the
  commit while signing runs, ad-hoc signed and unsigned, with the CLI bundled when the tree has
  `desktop/src-tauri/tauri.bundled-cli.conf.json` and pinned to the images above. They are attached
  under both names wherever the release does not already have a signed one (see
  [Download links](#download-links)). A stable release builds none here: the signing runs' builds
  are the only installers it carries, and the Desktop workflow builds and tests the app on every
  change to `package.json` on `main` anyway
- for a stable release or a final, the merge-back PR opens as described under
  [Finishing a candidate](#finishing-a-candidate)

Until signing is approved, a stable release is a draft with no installers and is not Latest, so
`releases/latest` keeps serving the previous release's signed ones. A candidate or beta has its
ad-hoc Mac installer and unsigned Windows installer, like every ordinary CI build, once they are
built.

## Deploying a release

`container-images.json` pins a digest for every image the release published. Deploy those, not tags:

```sh
gh release download v0.1.0 --pattern container-images.json
docker run -p 3001:3001 --env-file .env \
  "$(jq -r .images.openbot.reference container-images.json)"
```

The same file is how a machine runs the stack without building any of it. Each key under `images`
is a service, so the references can be read straight out of it:

```sh
export COMPUTER_IMAGE="$(jq -r '.images["agent-computer"].reference' container-images.json)"
export SUPERVISOR_IMAGE="$(jq -r .images.supervisor.reference container-images.json)"
export LANGGRAPH_IMAGE="$(jq -r '.images["agent-langgraph-agui"].reference' container-images.json)"
export SERVER_IMAGE="$(jq -r .images.server.reference container-images.json)"
export IMAGE_PULL_POLICY=missing
docker compose up -d
```

The OpenBot images are only ever pulled. `IMAGE_PULL_POLICY=missing` is what makes the Bot a pull
too; without it `agent-langgraph-agui` builds from source, because a service with a `build` section
builds by default whatever its image is called. A pull that fails still falls back to building, so a
machine with no toolchain wants the `build` section overridden away rather than this variable alone.

A tag can be moved to point at a different image; a digest cannot. The same digest that CI smoke
tested is the one that runs, and rolling back is the same command with an earlier version.

On Kubernetes the chart takes the same digest as `image.digest`; see "Pin the image by digest" in
the Helm guide that comes with the chart.

Before deploying, you can check an image is OpenBot's. The OpenBot images are signed with OpenBot's
own key, whose public half is [cosign.pub](cosign.pub), and every Bot image this repository built
carries its own attestation:

```sh
cosign verify --key docs/cosign.pub --insecure-ignore-tlog=true ghcr.io/copilotkit/openbot:main
cosign verify --key docs/cosign.pub --insecure-ignore-tlog=true ghcr.io/copilotkit/openbot-supervisor:main
gh attestation verify oci://ghcr.io/copilotkit/openbot-agent-langgraph-agui:v1.0.3 -R CopilotKit/OpenBot
```

The OpenBot images of releases up to 1.0.3 carry an attestation, checked the way the Bot image is.

A Bot image a release reused from `main` verifies the same way; its provenance names the `main`
commit that built it. Its promotion to the release's tags is checked with
`--predicate-type https://open.bot/attestations/promotion/v1`.

## What has to be green

Branch protection should require one check, `verify`, which fails unless every other job succeeded.
A job added to `ci.yml` is covered by it without anybody updating a list.

| check | what it would catch |
| --- | --- |
| `format, lint, types` | the ordinary things, across every workspace, and a desktop version that has left the release version |
| `API spec` | a bundled spec that is not what its sources bundle to, a broken API convention, a generated client that is not the committed one, or, on a pull request, a breaking change to the API or the live channels |
| `native types` | a type error in the `mobile` app, which installs from its own npm lockfile |
| `app (real browser)`, `app (real browser, Chromium) (shard N of 6)`, `app (real browser, WebKit) (shard N of 6)`, `app (real browser, desktop setup window)` | the app and desktop setup window behavior only a real browser shows, such as layout, and following the system's light or dark, in Chromium and in WebKit, the engine the Mac window draws with: the cross-browser list runs in six shards for each engine, and all twelve must pass |
| `tests`, `tests (shard N of 5)` | a decision made wrongly, in isolation: the suite runs in five shards, and `tests` passes only when every shard did and their counts reach the floor |
| `tests (changed files)` | the same, for a pull request that changes only tests: the changed test files and every test that names one, run on their own; and for a pull request whose own changes reach few tests by the module graph (scripts/ci-affected.ts), those tests in place of the suite's shards, the real-browser jobs and `startup`. Either way, a test that lists a folder runs too, unless a `ci-reads` comment beside the listing says which files it reads and none of them changed. A pull request changing a file on `.github/ci-run-everything.json` or the test harness, a release or pin pull request (labelled `release`), one labelled `full-ci`, and every push to `main` run everything; a red `main` is reverted (`main-red-revert.yml`) |
| `typescript langgraph engine` | a type error or a failing test in the TypeScript LangGraph engine, the default Bot engine |
| `python harnesses` | a provider-boundary regression in a Python Bot harness; every harness is tested to the end and each failing one is named in its own error |
| `compose config` | a Compose file an older Compose cannot read |
| `startup (macos-latest)`, `startup (windows-latest)` | the app's serve-or-build cache deciding wrongly on macOS or Windows |
| `build` | the app not compiling |
| `component list`, `component dockerfiles` | a Dockerfile the publish list has stopped covering, or one a release would publish that no longer builds; every image is built to the end and each broken one is named in its own error |
| `release note` | on a pull request only: a change to `CHANGELOG.md`, a description with no note, or a deprecation the note doesn't name with its sunset |

None of these runs the OpenBot server. It comes as published images, which a release pins by digest
and refuses to publish without (see [What merging does](#what-merging-does)).

These checks gate the publish rather than the proposal, which is why the release PR arriving
without its own checks does not matter: a pull request opened by a workflow does not trigger them.
When the release PR merges, the publish workflow's `checks needed` job
([`scripts/release-ci-gate.ts`](../scripts/release-ci-gate.ts)) decides what runs again on the
release commit. A test is never run again on code that already passed it: the job looks for a
commit whose CI passed and whose tree differs from the release commit's in nothing a run would check
differently, and runs only the difference.

The commits it looks at are the release commit itself, its first parents (along `main`, or along the
`release/X.Y` branch it publishes on) and `main`'s first parents, 50 of each. It compares trees, not
history, so a revert back to a tree that passed is that tree, and a candidate that carries main's tree
at a commit is that commit's tree. Of the commits that qualify, it uses the one that leaves the least
to run, then the nearest:

- **Same tree.** CI already passed on exactly this tree, on the release commit itself (a second
  attempt at the publish, once main's run of it passed) or on any commit
  with the same tree, such as the commit before a change that was then reverted. Nothing runs again
  but the 12-month support window, which counts from the day of the release.
- **Release files only.** The trees differ only in the release files: `CHANGELOG.md` and
  `release-policy.json`, which may change freely, and the `version` in `package.json`, the
  `OPENBOT_BACKEND_TAG` line in `backend-images.env` and the `openbot-desktop` version line in
  `desktop/src-tauri/Cargo.toml` and `Cargo.lock`, which may change nothing else. The job runs the
  checks that read them: formatting and lint, the desktop version against `package.json`, every
  test that names `CHANGELOG.md` or `release-policy.json`, and the support window.
- **Release files and tests.** The trees differ only in those and in the suite's test files, each
  added or changed, none deleted. The job runs the release-file checks and type checks the tree, and
  `release tests` runs the changed test files, with every test that names one, in each engine CI
  runs them in: `bun test`, a real Chromium for a browser test, WebKit as well for one on the
  WebKit job's list in `ci.yml` or that asks for it, and the desktop setup window's browser for one
  under `desktop/` ([`scripts/ci-run-tests.ts`](../scripts/ci-run-tests.ts)).
- **Anything else: the full suite.** Any other path added, removed, renamed or changed (the app,
  `shared/`, `desktop/src-tauri`, the server-facing code, a workflow, a fixture, a Python harness's
  or the TypeScript engine's test, the docs), a deleted test, a version file that changes more than
  its version, a diff or a list of engines that could not be read, or no such commit whose CI passed.

A commit's CI passed when one run that tested it finished with every job succeeded or skipped: a run
of `ci.yml` for a push to this repository's `main` at exactly that commit, or a
Publish release run at that commit whose own `checks` ran and passed (`checks / verify`). A pull
request's run tests a merge of the PR, not the commit, so it never counts, and neither does the
publish deciding. A run still in progress on an older commit is waited for, up to 10 minutes, unless
another commit that qualifies has already passed; past that the full suite runs. main's push run of the release
commit itself is not waited for: it is the full suite on this tree, just started, and waiting would
only start the same suite later. CI that cannot be read means the full suite.

On v1.2.10 this would have run one changed test and the one test that names it. Its last release PR
sat on a revert of a change taken back out of the release, and changed one browser test, so its tree
differs from the last commit CI passed before that change only in the release files and that test.
Each of its publishes ran the whole suite instead, and the same flaky WebKit crash failed each one.

The diff is read with renames turned off, so a source file moved onto a release file's or a test's
name is still seen as the source file it removed. Every commit on `main` keeps its own CI run for
this (the `concurrency` group in `ci.yml` is per commit on `main`), so a commit pushed while another's
run was in progress still gets a result. A final's parent is its candidate on `release/X.Y`, which
main's CI never ran on; the candidate's own publish ran every check on it, so a final that changes
only the release files runs only their checks, and the full suite when the candidate's publish relied
on another run instead.

The release PR's own CI run is as small, for the same reason
([`scripts/ci-changes.ts`](../scripts/ci-changes.ts)). A PR labelled `release`, from this repository's
`release/publish/v*` branch, whose diff from main is the release files alone, each version file
changed only by its version, runs `format, lint, types`, `API spec` (whose 12-month support window
counts a new deprecation from this release) and the tests that name `CHANGELOG.md` or
`release-policy.json`, and builds no Desktop app. Everything else is skipped, and `verify` reads a
skipped check as a pass. When it merges, the publish gate above decides what runs again on the
release commit.

**No secrets are required to release.** CI and **Create release PR** use only the built-in
`GITHUB_TOKEN`. Signed desktop builds are the exception: they read the `macos-signing` and
`windows-signing` environments described above and in [Windows signing](windows-signing.md).
Downloads sync signs in to AWS with GitHub's OIDC token rather than a stored key.

## Model compatibility

The model picker lists each provider's models live, but every harness image carries its model
client at a fixed version: the Claude Agent SDK harness bundles a Claude Code CLI (through
`claude-agent-sdk` in `agent-claude-sdk/requirements.in`), the LangGraph harness sends the ChatGPT
plan's backend a fixed Codex client version (`DEFAULT_CLIENT_VERSION` in
`agent-langgraph-agui/src/chatgpt_models.py`), and the others carry the provider SDKs they were built
with. A provider can refuse a new model to an older client while the picker keeps offering it:
"Claude Code 2.1.259 does not support this model; version 2.1.290 or newer is required".

### No check calls a model provider

No test, check or workflow calls a real model provider, and none reads a provider key: not on pull
requests, not on `main`, not on a schedule. Every model answer a check needs is the provider's own,
recorded once outside CI by a person with keys, and replayed in CI by
[aimock](https://aimock.copilotkit.dev), CopilotKit's mock LLM server, which speaks each provider's
wire format and keeps it matched to the real APIs with its own daily drift tests.
[`scripts/no-live-model-providers.test.ts`](../scripts/no-live-model-providers.test.ts) fails CI when
a workflow reads a provider key or names a provider's API, when a test opts into calling one
(a `*.live.test.*` or `*_live.py` file, or an `OPENBOT_LIVE_*` switch that names a provider, model or
plan), or when the replay stops answering a model the lock verifies.

Until 2026-12-11 the model checks below called the providers with the repository's keys. That day
they spent about 5,800 Gemini requests on pull requests, hit Google's daily limit and turned
unrelated pull requests red. The repository secrets `ANTHROPIC_API_KEY`, `OPENAI_API_KEY` and
`GEMINI_API_KEY` are no longer read by any workflow.

### Refreshing the lock, on your own machine

[`scripts/model-compat.ts`](../scripts/model-compat.ts) `--live` is the full check against the real
providers. It refuses to run in CI. It:

- lists each provider's models from the same source, with the same filter, as the picker (see
  [The model list](configuration.md#the-model-list));
- starts each harness image on each provider the way the Desktop configures it, and sends one AG-UI
  run per model, so the harness's own client makes the call. It checks `latest`, the published
  image people run, and `source`, the image built from your checkout;
- compares the LangGraph harness's Codex client version with the minimum each ChatGPT plan model
  needs, from openai/codex's published model catalogue. A Claude plan runs through the same Claude
  Code CLI as an Anthropic key, so the key's rows cover it.

Run it when a provider releases models, or when a harness's client moves, then write the lock and
record the answers the replay serves (needs Docker, and keys in the environment or an env file:
`ANTHROPIC_API_KEY`, `OPENAI_API_KEY`, `GEMINI_API_KEY`, `XAI_API_KEY`):

```sh
bun scripts/model-compat.ts --live --env-file .env --out results.json
bun scripts/model-compat.ts lock --lifecycle lifecycle.json --changes changes.md results.json
bun scripts/model-replay.ts record --env-file .env
bun scripts/model-lifecycle.ts record --env-file .env
```

`--harness`, `--provider` and `--model <regex>` narrow the run, `--tags latest` skips building from
source. `model-replay.ts record` sends the check's prompt once per model the lock verifies, through
aimock's recorder, and rewrites `scripts/fixtures/model-replay/<provider>.json` from the answers; it
fails on a model the provider no longer answers, which means the lock is stale. Open one pull
request with the lock and both recordings.

**When a model fails**, read the provider's words in the table:

- A version refusal (a model "not supported" by the client's version, or a ChatGPT plan model that
  needs a newer Codex) means bumping the pinned client: `claude-agent-sdk` in
  `agent-claude-sdk/requirements.in` (each release bundles a newer Claude Code CLI), or
  `DEFAULT_CLIENT_VERSION` in `agent-langgraph-agui/src/chatgpt_models.py`, or the harness's
  provider SDK in its `requirements.in` or `package.json`. A Python harness then needs its lock
  compiled again, `scripts/python-locks.sh <harness>` (see Python lockfiles, below).
- A refused parameter or endpoint (a model that takes tools only through `/v1/responses`, or
  refuses a `temperature`) means that harness builds its request in a way the model no longer
  accepts: fix how the harness sets up its model, or bump the framework if a newer one does.
- Billing, rate limits or a refused key are the key's problem, not a client's: fix the key.

OpenRouter and TrustedRouter, gateways in front of many providers, are excluded. So is Privatemode
AI, whose model list needs a key, and LiteLLM, a proxy at the person's own address.

### Model lock

The picker offers a model only when the check has proven it on the Bot's harness.
`shared/model-lock.json` holds, per harness, the model clients its `source` image carried and, per
provider, the models that answered and the ones refused, in the provider's words. The server's model
catalogue reads it (`shared/model-lock.ts` has the rule): a live model the lock doesn't verify for
the harness is hidden, and a conversation already set to one runs on the default and says so.

- **Which harness.** A Claude plan runs every Bot through `agent-claude-sdk`, a ChatGPT plan through
  `agent-langgraph-agui`, and with a key, the harness picked in setup when it takes OpenBot's model
  choice.
- **What is locked.** Only an engine and provider pair that has been checked. A pair never checked (a
  provider nobody has a key for, such as xAI today) stays open, and a gateway is never locked.
- **A new engine** can be locked before its first release, by giving it empty pairs for the
  providers it runs on. Nothing is offered on it until a run proves a model. The check runs every
  engine the lock names, published or not yet, from its `source` image (`bun
  scripts/model-compat.ts harnesses` lists them). An engine new Bots run on by default
  (`DEFAULT_ENGINES` in `shared/model-lock.ts`, today the LangGraph (TypeScript) engine,
  `agent-langgraph-ts`) must verify at least one model on every provider it is locked for, or
  `scripts/model-lock.test.ts` fails. The lock can't reach main before an engine it names has its
  row in `shared/harnesses.json`.
- **A new model** stays hidden until a `--live` refresh proves it (above). Every failure is asked
  once more before it counts. A failure that says nothing about the client keeps what the lock said
  before. A model the provider retires is refused, so a person set to it is told, and so is a model
  the provider's own catalogue says is retired or closed to new users (Model lifecycle, below).
- **A client bump** is held to the lock: a pull request that changes a harness's `requirements.in`
  or `requirements.txt`, `package.json`, `bun.lock`, `Dockerfile` or the Codex client version, or
  the lock, the check or the recordings, runs the **Model lock** workflow
  (`.github/workflows/model-lock.yml`). It builds that harness and replays every model the lock
  verifies for it through the change's image and the published one, with aimock as the provider
  (strict: a request nobody recorded is refused), and fails when a verified model no longer answers
  through the change's image but still does through the published one. No key is read, so a
  fork's pull request runs it too. It runs again on `main` for the harnesses each push changed, and
  a failure posts one line to #staging-alerts. A replay proves the harness starts, reads the
  provider's address and key as a deployment writes them, takes the right path for each model and
  turns the provider's recorded answer into a reply. It does not prove the provider still serves
  the model today: that is Model lifecycle, and the next `--live` refresh.
- **The lock matches the pins.** The lock records the clients it was proven on, and
  `scripts/model-lock.test.ts` fails when a harness pins a different version (an exact
  `requirements.in` pin, `agent-mastra/bun.lock`, or the Codex client version): write it again
  from a `--live` run on the change.

### Model lifecycle

A provider retires models on its own schedule, and an older key may keep getting answers after a
new person's can't. **Model lifecycle** (`.github/workflows/model-lifecycle.yml`) runs
[`scripts/model-lifecycle.ts`](../scripts/model-lifecycle.ts) daily, and on a pull request that
changes the lock, a default or the recording. It checks every model ID OpenBot ships (every model the
lock verifies, and every default: `shared/model-providers.json`, the named address rows in
`shared/ai-providers.ts`, the Desktop's learning model, the sign-in model, the example Bots and each
example tenant package's `model.yaml`) against:

- each provider's published deprecations page, read live on every run, with no key:
  Anthropic's (`https://platform.claude.com/docs/en/about-claude/model-deprecations.md`), OpenAI's
  (`https://developers.openai.com/api/docs/deprecations.md`) and Google's
  (`https://aistudio.google.com/docs/deprecations.md`), which give each model's shutdown date and
  recommended replacement;
- each provider's catalogue as last recorded, in `scripts/fixtures/model-lifecycle/catalogues.json`:
  Anthropic's `GET /v1/models` (`lifecycle`, `deprecated_at`, `retires_at`; `deprecated` means
  closed to new adopters), OpenAI's `GET /v1/models` (`shutdown_date`), Google's model list and a
  `countTokens` per Gemini ID (404 "no longer available (to new users)"), and xAI's
  `GET /v1/language-models`. These need a key, so CI never reads them: `bun
  scripts/model-lifecycle.ts record --env-file .env` refreshes the file on your machine, and the
  report names the day it was recorded. A provider with no recording is checked against its
  deprecations page alone, and the report says so.

**Each plan and gateway is read by its own list.** A model can leave one route and stay on another: in
December 2026 OpenAI took gpt-5.6-sol and gpt-5.6-terra off ChatGPT plans and kept both on its API.
[`scripts/model-routes.ts`](../scripts/model-routes.ts) reads, live and with no key:

- a ChatGPT plan: OpenAI's Codex models page (`https://learn.chatgpt.com/docs/models`), which says in
  words which models left "Codex with ChatGPT sign-in", when, and what replaces each, and the catalogue
  Codex ships. The catalogue alone isn't enough: it still listed both models weeks after they left.
- a Claude plan: Anthropic's Claude Code models page. Anthropic publishes no list of what a plan can
  run, only the models it takes off the plans' model list. Such a model still answers by its ID, so it's
  a warning, unless it's a default.
- OpenRouter, TrustedRouter, Cloudflare, Privatemode AI and xAI: the models each publishes. Only
  OpenRouter gives end dates; on the others a model is seen the day it goes.
- Amazon Bedrock: the model's card in AWS's docs, with its lifecycle state and end-of-life date.

LiteLLM and any OpenAI-compatible address serve what their owner set up, so there is no list to read.
The report says all of this under "Not checked".

A default written for OpenAI's API is also what a ChatGPT plan is handed when nobody picked a model, so
a model that left the plan is reported with those places too (the provider's default, a tenant
package). It fails while the lock still offers the model on a plan. Once the lock refuses it there, a
plan answers with a model of its own, and the places are listed without failing. The lock's words for
it, "This model left ChatGPT plans", are kept apart from a retirement's, because the ID is still good
with a key.

So a shutdown a provider announces on its deprecations page turns the daily run red the same day.
A change that shows only in a keyed catalogue (a model closed to new users with no page entry, as
Google did to gemini-2.5-flash on 2026-12-01) is seen at the next recording. `--live` reads the
catalogues today with your keys instead; it refuses to run in CI.

It fails when a shipped ID is retired, closed to new users or missing from its provider's
catalogue, when a default has a shutdown date, or when a deprecations page or recorded catalogue
couldn't be read or no longer parses. Each page is read by its structure, not its layout: any table,
in Markdown, HTML or Markdoc, whose header cells name a model, a shutdown or retirement date and a
replacement, under any heading and with its columns in any order. A page that gives no rows, or
far fewer than it should (`MIN_SCHEDULE_ROWS` in the script, about half of what each gave on
2026-12-16, and `MIN_ENTRIES` for the plans and gateways), or has a heading about a retirement whose
models can't be read, fails the check with the provider's name and the page's address. A model only the lock offers with a future shutdown date is
listed as a warning: people may pick it until then, and the lock refresh refuses it the day it's
retired. A failing daily run posts one line naming the IDs, with the run's link, to
#staging-alerts. To fix one, move the default to the provider's replacement and refresh the lock.

Where the provider names a replacement, the verdict ends `replacement: \`<id>\``, and the lock's
refused reason carries it. `replacementOf(reason)` in `shared/model-lock.ts` reads it back (it
also reads Google's own "update your code to use models/<id>"), so anything that moves a person off
a retired model reads the same replacement the provider named.

Model IDs hard-coded somewhere OpenBot can't read, such as another repository's or a deployment's
own, are checked as defaults with `--defaults <file.json>` (repeatable): a JSON array of
`{ "model": "openai/gpt-6.1-terra", "where": "src/sign-in.ts: fallback" }`. A scheduled shutdown of
any of them on a provider's deprecations page fails the check before the provider starts answering
404, with no key and no recording. A name no provider checked here serves, such as a gateway's own,
is listed under "Not checked".

### New models

The lock hides every model it has no word on, so a model a provider releases reaches nobody until
the lock is refreshed. On 2026-12-11 OpenAI released GPT-6.3 Astra, and the next day people with an
OpenAI key and with a ChatGPT plan couldn't find it. The same **Model lifecycle** run reads, daily
and with no key, [`scripts/new-models.ts`](../scripts/new-models.ts):

- each provider's chat models from [models.dev](https://models.dev/api.json), the open catalogue
  the server already reads for thinking levels (kept current from the providers' own model lists by
  its own sync job), released in the last 30 days, and every model in the recorded catalogues
  (`scripts/fixtures/model-lifecycle/catalogues.json`), through the picker's own filter;
- the ChatGPT plan's models from Codex's published catalogue
  (`openai/codex` `codex-rs/models-manager/models.json`), against the Codex client version the
  LangGraph harness sends (`DEFAULT_CLIENT_VERSION` in `agent-langgraph-agui/src/chatgpt_models.py`).
  OpenAI lists a model to a plan only for a client at least as new as the model's
  `minimal_client_version` (GPT-6.3 Astra needs 0.177.0), whatever the lock says.

A model some engine has no word on, or that needs a newer Codex client, fails the daily run, which
posts the model IDs to #staging-alerts. A pull request sees the same table in its summary and is
never failed by it. To fix one, refresh the lock on your own machine (above) and record its answer,
or move the Codex client version, in one pull request. `--model <regex>` narrows a live run to the
new model: `lock` then adds it and keeps what the lock said of every other model.

Hard-coded IDs in this repository are held at pull-request time by
[`scripts/retired-model-ids.test.ts`](../scripts/retired-model-ids.test.ts): any tracked source
file that quotes a model ID the lock refuses as retired or closed fails it, with the provider's
replacement named. Files that name a retired ID on purpose (tests of the retirement rules
themselves) are listed in it, each with its reason, and a listed file that no longer names one
fails it too, so the list only shrinks.

### Python lockfiles

Each Python harness names the packages it asks for in `requirements.in`, and its image and CI
install only `requirements.txt`, that file compiled with every package at one version and its hashes,
with `pip install --require-hashes --no-deps`. Its tests' packages are `requirements-test.in`,
compiled against the harness's own lock into `requirements-test.txt`, so the tests run on what the
image ships. A package PyPI releases reaches neither until a lock is compiled again and the change
goes through CI. Unlocked, a fresh resolve took whatever PyPI had that minute: on 2026-12-04
`opentelemetry-api` 1.46.0 came out, FastAPI's built-in telemetry called its logs API the old way,
and every request to a Python Bot built after it answered 500.

- **Changing a package**: edit `requirements.in`, then `scripts/python-locks.sh <harness>` (needs
  [uv](https://docs.astral.sh/uv/)). A compile keeps every version the lock already has that still
  fits, so only what the edit needs moves.
- **Moving everything forward**: `UPGRADE=1 scripts/python-locks.sh <harness>`, then the harness's
  tests and, for a model client, the Model lock run above.
- Nothing newer than three days is taken, the age the repository waits for npm releases, unless
  `EXCLUDE_NEWER` names another time. `scripts/python-locks.test.ts` fails when a harness installs
  anything that is not in a hashed lock, or asks for a package its lock does not have.

To write the lock from results by hand:

```sh
bun scripts/model-compat.ts lock --changes changes.md results/*.json
bun scripts/model-compat.ts guard results/*.json
```

## The one thing CI cannot do

The smoke journey in `tests/smoke` is the only check that proves the parts are wired to each other:
the server reaches the supervisor, the supervisor builds a computer, the gateway decides before the
browser acts, and the trail records it. It cannot run in CI, and this is not a gap to be closed
later.

OpenBot only runs in Intelligence mode, and the server refuses to start without the project's
Intelligence values, which a hosted runner has no business holding. The journey also asserts
`licenseStatus` is `valid`, and no placeholder can make that true.

So it is a step a person takes, on a machine with real Intelligence credentials, before merging
the release PR:

```sh
bash scripts/start.sh
export OPENBOT_SMOKE_COOKIE='better-auth.session_token=...'   # from a signed-in browser
bun run test:smoke
```

A deployment with sign-in needs `OPENBOT_SMOKE_COOKIE` from an administrator's session.

The session is the second half of "a machine with real credentials": the routes the journey proves
are behind `requireUser`, so a run without one answers 401 three times and says nothing about the
release. See [development.md](development.md#quality-checks) for where the cookie comes from.

The release PR asks for the result in a comment. That is deliberately a person rather than a robot:
it is the one gate that cannot be automated, so it is the one gate worth naming.
