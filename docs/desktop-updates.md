# Desktop updates

OpenBot Desktop updates itself with its signed updater: OpenBot's own window shows a bar when a newer version is out, with **Update and restart**, and the setup window offers it too (`app_update`, read at launch and then every 12 to 18 minutes). The installation follows the app: on the next Start, an installation that is not on the app's own release is upgraded to it, and its data comes along.

A person can also ask at any time, and every place reads the same feed: **Check for Updates…** in the tray menu on every platform (and under **About OpenBot** in the Mac's OpenBot menu), **Check for updates** in the setup window's **Updates**, and **Check for updates** on the Version row of **Settings › Computer**, which on Windows stands in for the menu bar. Each reads the feed at once and answers: "OpenBot 0.3.2 is up to date.", the newer version with **Update and restart** (named even if the bar was closed on it), or that the feed couldn't be read. The answer is kept, so the bar agrees with it. A build that is offered no updates (internal builds, and any build without the updater) has no menu item, and its setup window and **Settings › Computer** say "This version of OpenBot doesn't update itself. Install a released version of OpenBot to get updates." up front, with no button. Both read that sentence from `shared/desktop-updates.ts`.

The app update itself replaces only the app, on a Mac and on Windows alike. On a Mac the new `OpenBot.app` is put in place of the old one, then OpenBot is stopped and the app restarts: a small helper waits for the old app to exit, then opens the installed `OpenBot.app` again through LaunchServices, as Sparkle and Squirrel.Mac do, so the new version takes the OpenBot icon already in the Dock rather than appearing as a second one (`desktop/src-tauri/src/relaunch.rs`; Restart from the stuck window's alert, and opening again after a Quit, go the same way). On Windows OpenBot is stopped first, then the installer runs in update mode, which never runs the uninstaller, and starts the new version. Either way the installation, its `.env`, keys and database volumes, and the app's own settings and data stay as they are, and the restarted app's Start is what moves the installation forward. See [Windows updates](releasing.md#windows-updates).

The images are usually there before the click. As soon as the feed names a newer release, the app downloads that release's images in the background while this version keeps running: OpenBot's into its container engine and the back end's into the local Platform node, only images the installation runs. It does the same for an installation behind the app's own release, as soon as its engine answers. It only adds images, pulls one at a time, gives way to anything the person starts, and downloads nothing when the engine or the computer's drive is short of room, in which case the upgrade pulls them as before (`desktop/src-tauri/src/update_ready.rs`).

## Test builds

A test build is a candidate or a beta (`1.2.0-rc.5`, `1.2.0-beta.2`). Test builds are signed without the updater, so they don't update themselves, and say so in the setup window and in **Settings › Computer**. When one is behind the OpenBot it shows (that OpenBot's release, or test build, is newer than the app by semver: `1.2.0-rc.5 < 1.2.0-rc.6 < 1.2.0 < 1.2.24`), OpenBot's own page shows a bar: "A newer OpenBot Desktop is out. This version doesn't update itself.", with **Download**, which opens the download page in the browser, and a close button. Closing it holds until that OpenBot moves to a newer release. A released version and an internal build never show it, and nothing installs or reloads by itself.

A test build that does carry the updater follows its own channel and still gets every release, as Chrome Beta, VS Code Insiders, Slack's beta and electron-updater's prerelease apps do: it reads the release feeds, and the test channel's feed on the downloads mirror (`test/latest.json`) where the mirror serves one, and is offered whichever is newest by semver. **Update and restart** installs it from the feed that named it, verified with the same key. A released version is never offered a test build, and never reads the test channel.

## Connected to a company's OpenBot

Connected to an OpenBot that a company runs itself (not OpenBot Cloud, and not the app's own OpenBot on this computer), the app follows that OpenBot's release. It asks which release it runs (`openbotVersion` in `getPerson`, with the sign-in the app already holds) each time it reads the feed and whenever the window loads one of its pages, and keeps the answer for the next launch.

- **The admin upgrades the OpenBot past the app.** The update bar comes back, even if the person closed it on that version before. Closing it again holds until that OpenBot moves to a newer release.
- **What is offered stays inside that OpenBot's support window.** An app works against any server released in the 12 months before it ([api-and-migrations.md](api-and-migrations.md)), so, as Mattermost, Slack, Rocket.Chat and Element desktop apps do against their servers, the app is offered the Latest release whenever it is inside that window, even when it is newer than the server. When the Latest was published more than 365 days after the server's release (whole UTC days, as `scripts/support-window-days.ts` counts), the app is offered the server's own release instead, read from that release's own feed (`https://github.com/CopilotKit/OpenBot/releases/download/v<release>/latest.json`) and verified with the same key; an app already at or past it is offered nothing.
- **Every place says the same.** The bar, **Check for Updates…**, **Check for updates** in the setup window and in **Settings › Computer**, and **Update and restart** when the OpenBot needs a newer app all offer that one version, and **Update and restart** installs it from the feed it was found in.

An OpenBot that names no stable release (a candidate, an internal build) bounds nothing, and the app is offered the Latest, as on OpenBot Cloud and on its own OpenBot. Until the app has been signed in to the OpenBot once, it has no release to follow. A company that has not upgraded its OpenBot in more than a year keeps its people's apps at that OpenBot's release until it does.
## The upgrade

The app's own release is the tag it was released as, or, for an internal or candidate build, the release it was pinned to. One rule for every build: when the installed version (`.openbot-deployment`) is not that release, Start (`desktop/src-tauri/src/upgrade.rs`):

0. Checks this computer has room for the update ("Checking there's room for the update."). Without it, nothing below runs: OpenBot is not stopped, nothing is backed up or set aside, and the window says "There isn't room on this computer for the update, so nothing changed." with what is short.
1. Stops OpenBot.
2. Takes one `pg_dump` of its database (a custom-format archive, checked with `pg_restore --list`), and sets the previous version's files aside in `.openbot-previous/`: `docker-compose.yml`, `container-images.json`, `.openbot-deployment`, the installation records, and what earlier versions laid out for a browser they ran on the desktop (`agent-computer/`, `shared/`, `extension/`), which goes with the previous version.
3. Lays the new version out exactly as Install does.
4. Pulls its images.
5. Starts. The new version's server applies its migrations as it starts. A release whose server does that says so on one top-level line of its Compose file, `x-openbot-scheduled-work: server`, and Start reads the installed file for it. With the line, Start never names `worker` or `migrate`, and removes the containers a version up to 1.0.3 left for them: by this installation's Compose project and those two services, with no volume touched. (This release's file still defines both services, doing nothing, so an app from the release before reads the file as current. They go in the next release.)
6. Once the new version has started and answered, removes the images only the previous version ran (`desktop/src-tauri/src/superseded_images.rs`). Those are OpenBot's own images that the previous version's install pulled, without any the new version runs: never an image named by a tag anybody may use (the database's), never the back end's, never somebody else's. Each is removed by its reference with `image rm`, never forced and never by a prune, so an image a container was made from stays, whoever's container it is. What could not go is listed in `.openbot-superseded-images.json` in the installation and tried again after each later Start. A failed upgrade removes nothing: the previous version needs every image it had.

Putting a version up to 1.0.3 back works the same way in reverse: its Compose file has no such line and uses `migrate` and `worker`, so nothing of theirs is removed, Start runs its migrations as the dependency Compose completes before `server`, and raises its worker with the server.

If any step fails, the previous files go back, the database is restored from the dump, the previous version starts, and the window says so in one sentence before handing over. The next Start tries the upgrade again. If the app stops part way (a crash, Quit, Stop), or the previous version could not be put back, `.openbot-previous/` is still there, and the next Start (Retry, on the screen a failed Start leaves) or Install puts the previous version back first; until then the tray, reopen and Recorder handoff refuse to adopt the half-upgraded installation.

After an update stopped part way, OpenBot Desktop opens on the update's own screen, never on setup: it says that the last update was interrupted and that OpenBot is finishing it, and OpenBot opens by itself when it's ready. Once the previous version is back, the screen says what that proved about your data. "Nothing was lost" means the new version never ran. "As they were before the update" means the new version may have run, so the backup taken just before the update was restored. It says neither until then (`upgrade::data_kept`). Whether an installation was opened before is read from its launch record wherever the update left it, in the folder or in `.openbot-previous/` (`upgrade::opened_before`).

The restore works whoever is connected. Where a port is published for the database, a program on the computer can hold sessions to it and reconnect as soon as they end (a developer's OpenBot server left running on the host held twelve). So every container of the installation's Compose project but Postgres is stopped, the dump is restored in one transaction into a scratch database nobody connects to, and then the database refuses new connections, its sessions are ended, it is dropped (`WITH (FORCE)`) and the scratch database is renamed into its place (`stack::restore_runtime_database`).

An installation an earlier app left running (an installer that closed the app without its Quit, a crash, a force quit) is not shown as it is when it is behind the app's release: the window stays on setup, and Start upgrades it as above. One on the app's release, or newer, is shown at launch, and from then on it is the app's own, as one Start raised is: the menus say it is running, local folder access and the watcher for refused connections run for it, and Stop, Restart and Quit take it down. Both of those answer to the server with the per-run token Start minted and kept only in memory, so for a deployment shown at launch the app reads that token back from the `server` container's environment (`stack::server_host_token`).

A deployment newer than the app is never moved back: its database is already migrated past what the app's release knows. It keeps running, and the app's own update offer catches the app up. Releases before v0.3.0 ran the server on the host; Install lays those out again at the latest release.

What the app writes and hands the back end it starts is a contract with a number, `compatibility.launcherApi` in `release-policy.json`, which every release publishes in its `release-manifest.json` (`desktop/src-tauri/src/deployment_release.rs`). The app is built with its release's number. A first install lays out the latest release only when that release's number is not above the app's; otherwise, or when its manifest cannot be read, it lays out the app's own release, and the app's update offer brings both forward. Start does not start a deployment newer than the app whose release names a higher number: the window says "Update OpenBot" with **Update and restart**, and the deployment stays as it is. A release one number behind starts as before.

What the first app of each number hands Compose is recorded in `scripts/launcher-contracts/launcher-api-<number>.json`, and CI reads this tree's `docker-compose.yml` with each record through Compose itself (`scripts/check-launcher-inputs.ts`): Compose must take every recorded launch, and the file must still hand the server every setting the app of the published number gives it. A change that takes one away, or asks the app for a setting it never writes, fails until `launcherApi` is raised and the new app's launch is recorded.

Start also brings the local Platform up to date. When it runs a release older than the one the app's bundled CLI installs, or an earlier update of it did not finish, the window runs the CLI's `local update` once, before it starts OpenBot on that stack. The CLI keeps the stack's data and app connections and leaves the stack as it was if the update fails, and a stack is never moved back (`local_eval::update_due`).

The update does not change the database's password, because the previous version may still have to open the database. The first Start or Restart after it gives an installation that still has the shared password one of its own (`desktop/src-tauri/src/database_password.rs`), kept in the credential store and in `.env`. An earlier app reads it from `.env` through Compose, so it can still start this release's files.

Apart from that password and the settings Start writes, `.env`, keys, credentials, profiles, volumes, override files and everything else the installation keeps for itself are never touched.

## What is laid out

Every OpenBot container runs from an image the release pins by digest, the server's migrations and the tenant package included; PostgreSQL is `pgvector/pgvector:1.0.0-pg17-trixie`, pinned by digest too (`docker-compose.yml`), and Renovate proposes each new one as a pull request. So a deployment is the Compose file and image list (`deployment::LAYOUT`), and nothing runs on the host: the person's own browser runs on the one computer, shown in the OpenBot window. Nothing of `server/`, `app/`, `worker/`, `agent-computer/`, `shared/`, `toolkit/`, `scripts/`, `patches/` or `examples/` is laid out, and nothing is installed with Bun. An installation laid out by an earlier app keeps those folders until its next upgrade sets them aside with the previous version; nothing reads them.

## Distribution policy

Source tarballs, image lists and the latest release come from the repository in `<installation>/.openbot-distribution.json` when there is one:

```json
{
  "distributionId": "acme.openbot",
  "repository": "acme/openbot",
  "channel": "stable"
}
```

Otherwise from the build's compiled defaults: distribution ID and repository `CopilotKit/OpenBot`, channel `stable`, which distributors set with `OPENBOT_DISTRIBUTION_ID`, `OPENBOT_RELEASE_REPOSITORY` and `OPENBOT_RELEASE_CHANNEL`. The distribution ID follows the repository when no explicit ID is supplied. The signed app updater checks its own updates against the compiled distribution only.

## Native application delivery

Distributors can opt into the `shell-updater` Cargo feature. Every build already depends on the updater plugin (`tauri-plugin-updater` 2 in `desktop/src-tauri/Cargo.toml`). The feature only supplies the updater's configuration from compiled trust (below); checking, the offer, the signed download and the restart are the same `app_update` path as every signed build's. No updater JavaScript plugin permissions are exposed.

Registering the updater plugin makes Tauri read `plugins.updater` from the app configuration, and that block requires a `pubkey`; with none, a feature build panicked at launch. The plugin is registered in one place, `main`'s setup, and only once its configuration exists: a `plugins.updater` block in `tauri.conf.json` is used as written; otherwise the build's compiled trust supplies `pubkey` and `endpoints`; with neither, the plugin is not registered and the build is offered no updates.

Compile the distributor's `OPENBOT_SHELL_UPDATE_PUBLIC_KEY` and credential-free HTTPS `OPENBOT_SHELL_UPDATE_ENDPOINT` into that build. Both are required; downloaded runtime metadata and mutable `.openbot-distribution.json` cannot choose the shell's trust key or endpoint. The plugin verifies signed artifact bytes before OpenBot is stopped, and nothing installs until the person chooses **Update and restart**.

Use `bun desktop/scripts/build-shell-update.ts --bundles <app|nsis|appimage>` with those public settings and `TAURI_SIGNING_PRIVATE_KEY` (plus `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` when applicable). The script uses `tauri.updater.conf.json` to generate updater bundles and `.sig` files, refuses missing signing configuration, and never prints the private key. `collect-shell-update.ts` collects exactly one artifact/signature and a platform manifest fragment. `shell-update-manifest.ts` combines explicitly supplied platform URLs/signature files into the static JSON served at the configured endpoint; it refuses insecure URLs, duplicate platforms and absent signatures. Signature authenticity is checked by Tauri when downloading; the JSON generator does not replace that cryptographic check.

The protected, manually dispatched [signed artifact workflow](../.github/workflows/desktop-shell-updates.yml) builds macOS, Windows and Linux updater bundles and uploads artifacts with manifest fragments for review. Dispatch it from a release tag (**Run workflow**, then **Use workflow from**, **Tags**). It builds exactly the dispatched commit and takes no ref input, because GitHub matches an environment's deployment branch and tag rule against the run's `GITHUB_REF`, the dispatched ref, not against what a job checks out. A first job with no environment and no secrets refuses any dispatch that is not a tag, before reviewers are asked. Configure the `desktop-shell-signing` protected environment with required reviewers, a **Selected branches and tags** deployment rule for release tags only (for example `v*`), its publisher/public endpoint/asset destination variables and private signing key secrets. Protect those tags with a tag ruleset so only release managers can create them. It has read-only repository permissions and does not publish releases or change the live endpoint. Review and combine fragments before a separate explicitly authorized publication. OS installer signing/notarization remains separate from the Tauri updater signature; use the existing OS signing pipeline where required.

No signing key or endpoint is invented, no signed update is published by this task, and no actual application replacement has been exercised without distributor credentials and a disposable installed shell. Code, configuration, workflow, UI and feature compilation are implemented; signed delivery and a live install/relaunch remain unverified.

## Targeted validation

```sh
cargo fmt --manifest-path desktop/src-tauri/Cargo.toml --check
cargo test --manifest-path desktop/src-tauri/Cargo.toml --locked --lib upgrade
cargo test --manifest-path desktop/src-tauri/Cargo.toml --locked --lib --features shell-updater shell_updates
# The upgrade against a real engine: Install's layout, a real pull from a local registry, Start, pg_dump and pg_restore.
OPENBOT_TEST_REGISTRY=127.0.0.1:5050 cargo test --manifest-path desktop/src-tauri/Cargo.toml --locked --lib upgrade::real_engine -- --ignored --test-threads=1
cd desktop
bun test ../tests/desktop-updates.test.ts
bun test src/App.test.tsx
bun run typecheck
```

Run desktop tests from `desktop/` to use its own dependency graph instead of the root's preload configuration. The real-engine tests need a registry on `OPENBOT_TEST_REGISTRY` (`docker run -d -p 127.0.0.1:5050:5000 registry:2`) and `pgvector/pgvector:pg17` on the engine; each runs in its own Compose project and removes its containers, volume and image tags.
