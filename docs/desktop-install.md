# Desktop install: the flow and why it is built this way

This page is for the people and agents who change the desktop app's setup. It describes what
happens from the first click to an open OpenBot, which part owns each step, and the decisions
behind the design. The code comments named here hold the details; this page is the map.

## What the desktop app is

The desktop app installs and runs OpenBot for one person on one computer, with CopilotKit's
Platform running on the same computer. The person needs no terminal, no developer tools and no
container engine of their own. The app is standalone: there is no hosted or self-hosted
Platform option, no organization sign-in and no Bot picker. It installs the default Bot. The
one other thing it can do is show an OpenBot that already runs somewhere else, described next.

Installers are published for Apple silicon and Intel Macs and for Windows x64. The Apple silicon and
Windows ones are the [native Self-Contained app](#native-self-contained-on-apple-silicon-and-windows-x64),
which needs no container engine, and the Intel one is the regular app, which runs OpenBot in one.
All three get their updates from the same feed. On an Intel Mac the
app cannot install Podman, because Podman publishes its Mac installer for Apple silicon only, so
that person needs Docker Desktop or Podman Desktop first (`install::podman_download`). Windows on
ARM cannot run WSL 2 inside a virtual machine on Apple silicon, so test Windows builds on an x64
machine.

## On this computer, or connected to an OpenBot

At setup, and later from Settings, a person chooses where OpenBot runs. **On this computer** is
everything the rest of this page describes. **Connect to an OpenBot** takes one address, such as
`https://openbot.example.com`, and shows that OpenBot in the app's window. Nothing is installed or
started on the computer, and no account, license or model key is asked for. The choice is kept in
`connection.json` in the app's configuration folder (`connected/choice.rs`), and switching back
leaves a local installation, its folder and its data exactly as they were.

The person signs in to that OpenBot in their own browser: OAuth 2.1 authorization code with PKCE
and a redirect to `http://127.0.0.1:<port>/callback` (`connected/sign_in.rs`). The refresh token is
kept in the operating system's credential store (Keychain, Credential Manager or the Secret
Service) and the access token only in memory; neither is written to a file or a log, and the page
never holds one. The window loads the app from a relay on `127.0.0.1` (`connected/relay.rs`), which
passes each request on to the one address the person typed and refreshes the token before it ends.
The access token and the organisation the person picked are added only to requests for OpenBot's
API (`/api/...` and `/.well-known/...`); the app's pages and files, and anything else the same host
name serves, such as another service's socket, are passed on without them. The relay answers only its own `127.0.0.1:<port>`, only to the
window (a secret made for each run, carried in a cookie the relay sets), and never follows a
redirect to another host. It listens at the port it had last time, kept in `relay.json` beside
`connection.json`, so the window's origin, and the settings the app keeps in the browser's storage
there, stay the same through a quit and an update; only when another program has that port does it
take a new one, which it keeps from then on.

What is about OpenBot on this computer is not there while the app is connected:

| On this computer | Connected to an OpenBot |
|---|---|
| Start, Stop and Restart, the Status window, and their tray and menu items | Not shown. The tray and menu have Show Window, Open Log Folder, Get Troubleshooting Logs…, Sign Out and Quit. |
| Get Troubleshooting Logs…: the engine, the containers and the server's log on this computer | What the app saw of the OpenBot it is connected to: its address, whether it answers, its release and the account and organization ids; the app's own recent problems (requests that failed or got no answer, each with the request id the server's logs file it under, page errors, failed runs, and a press on the message box that didn't put the cursor in it, with where the cursor was and whether something covered the box, never what you wrote); the relay's recent lines and the end of the app's log. Keys, tokens, passwords, cookies and email addresses are taken out. |
| Installing and updating OpenBot's services (downloads, the engine, the upgrade at Start) | Never run. The app still updates itself. |
| The local Platform, the account sign-in and the 30-day license | Not asked for. The OpenBot it connects to has its own. |
| Model keys and model sign-ins kept on this computer | Not shown. That OpenBot's admin sets its models. |
| Settings, Computer: services, memory and the engine | One Connection section: the address, Sign out, and using OpenBot on this computer. The app's version, updates and log folder stay. |
| Local folder access for Bots, and this computer as a Bot's computer | Not started. Bots use the computers that OpenBot gives them. |
| The connection watcher and Learning's model on this computer | Not started. |
| Quit stopping everything | Quit closes the app. Nothing on the computer runs because of it. |

Dictation, notifications, zoom, the window's place, the theme, `openbot://` links and outside
links opening in the browser work the same either way. An OpenBot running on this computer when
the person connects to another is stopped first, as Stop stops it.

Where the build offers OpenBot Cloud, the first screen also lists **OpenBot Cloud** and **OpenBot
for Business**. OpenBot Cloud's page says what it is and has **Sign in to OpenBot Cloud**, which
signs in in the browser and comes straight back. OpenBot for Business's page says how the picked
way runs, then shows the booking calendar right on the page to book a demo, with what OpenBot for
Business adds under it. Where the calendar can't load, **Book a demo** opens the OpenBot for
Business page in the browser instead (`desktop/src/BusinessBooker.tsx`). The calendar loads only
once OpenBot for Business is picked.

## The flow

The window shows four sections: **Account**, **Install**, **AI** and **Start**
(`desktop/src/Sections.tsx`). Some work runs in parallel behind them.

```mermaid
sequenceDiagram
  participant P as Person
  participant W as Window (App.tsx)
  participant N as Native side (src-tauri)
  participant C as Platform CLI (bundled)
  P->>W: Install (Welcome)
  W->>N: prepare_installation (Install starts at once)
  N->>N: engine, deployment download, image pulls
  W->>N: sign_in_to_copilotkit (Account opens)
  N->>C: login (no engine needed; opens the browser)
  Note over W,N: macOS only, when Podman needs installing: the window says the password prompt<br/>comes next and why, and it comes up only on Continue
  W->>N: local_eval_terms, once an engine answers
  N->>C: onboard local-terms
  P->>W: Accept the evaluation agreement
  Note over W,N: Once the engine answers, Platform setup is queued
  W->>N: set_up_local_eval
  N->>C: local setup
  P->>W: Choose an AI provider and key (AI)
  P->>W: Continue
  W->>N: connect_local_eval, run_local_eval
  N->>C: local connect, local start / status
  W->>N: start_stack
  Note over W: Finishing setup says OpenBot is ready
  P->>W: Open OpenBot
  W->>N: show_openbot
  Note over W: The window becomes OpenBot
```

1. **Welcome.** The big downloads start as soon as this screen shows, before any click: the
   engine machine image, Podman's installer and Compose, the deployment and OpenBot's images, each
   checked against its pin, into a cache Install then uses (`src-tauri/src/early_downloads.rs`).
   The first click starts Install in the default folder, `~/OpenBot`. Install needs no account, so
   it runs while the person signs in.
2. **Account.** The browser sign-in opens as soon as the step does: the CLI's `login` needs no
   container engine, and answers at once for a sign-in it already has. Then the person accepts the
   local evaluation agreement, which the CLI reads only once an engine answers (`onboard
   local-terms` checks the engine first), so on a new computer the step waits for Install here and
   says what Install is doing. Nothing licensed is set up before this acceptance.
3. **Install.** The app makes a container engine answer, lays out the deployment, and pulls the
   images. The screen shows each image, its size and the download speed
   (`desktop/src/SetupProgress.tsx`, `src-tauri/src/pull_metrics.rs`). Platform setup starts
   as soon as the engine answers, not after the whole install, because the Platform runs on the
   same engine.
4. **AI.** The person chooses a provider and gives a key or signs in with that provider. OpenAI,
   Anthropic, Google Gemini, Grok, OpenRouter and Any OpenAI-compatible endpoint are listed first;
   LiteLLM, TrustedRouter, Privatemode AI, Cloudflare and Amazon Bedrock are under **Show more**
   (`shared/ai-providers.ts`). Amazon Bedrock asks for the AWS Region and a Bedrock API key. If Start is later refused because of the model, the person comes
   back here and changes it.
5. **Start.** Continue starts everything in order: connect OpenBot to the local Platform, start
   the Platform, then start OpenBot. This screen, Finishing setup, holds the usage-data choice.
   Once the stack answers, it says OpenBot is ready and stays until the person selects **Open
   OpenBot**, so there is time to read the choice and change it. The window then becomes OpenBot.

A return visit with a recorded local stack goes straight to Start, and the window becomes OpenBot
as soon as the stack answers. So does a Start that updates an existing installation. Only a first
run waits for Open OpenBot. Any other saved state,
including an installation that an earlier app connected to a hosted Platform, starts at the
first screen and keeps its finished install.

### Native Self-Contained on Apple silicon and Windows x64

A package built for the native profile, for Apple silicon (`aarch64-apple-darwin`) or Windows x64
(`x86_64-pc-windows-msvc`), runs the same window with these differences. It is what a stable release
carries for these two ([releasing.md, "The native app"](releasing.md#the-native-app)): signed from the
release's tag while the release is a draft (`release-signing.yml` with `native`). Each build compiles
in its target's committed stable parts policy and its release's container-images.json, and keeps
its updater, which reads the same `latest/latest.json` as the regular app. So an update brings the
next release's app and its images together. Windows needs Windows Hypervisor
Platform (`win::native_blocker`). The
person-facing steps are in [Set up OpenBot Desktop with no container
engine](using-openbot.md#set-up-openbot-desktop-with-no-container-engine).

- **macOS 15 for the runtime, not for the app.** The app opens on the regular app's oldest macOS. The
  runtime and the Computer need the version in `desktop/src-tauri/native-runtime-macos-minimum.txt`:
  below it nothing is downloaded or started (`mac_runtime`), setup shows "OpenBot needs macOS 15",
  and an app connected to OpenBot Cloud or a company stays connected.
- **The earlier OpenBot is stopped first.** The update stops the earlier OpenBot's server and
  database, and goes on even when that fails. So each Start here, and the move, looks whether they
  are down and stops them (`desktop_scv1_move/earlier_server.rs`). If they can't be stopped, nothing
  of this OpenBot starts and no move begins. The screen says "Your earlier OpenBot is still running
  and couldn't be stopped, so OpenBot can't go on." with **Retry** and **Use the earlier version**.
  OpenBot's own Podman machine that is off runs nothing, so Start goes on. Docker that doesn't answer
  is started first. If it still doesn't answer, the screen asks the person to start it and select
  **Retry**.
- **Use the earlier version.** Beside Retry after a failed move or a failed Start, and on the screens
  that say this computer can't run OpenBot, while an earlier OpenBot is here and its removal hasn't
  begun (`scv1_can_go_back`). `scv1_use_earlier` puts back what the move left, then installs the
  regular app of the latest release through the same updater and signature check, from
  `regular.json` beside the regular `latest.json` (`desktop_scv1_move/earlier_version.rs`). An app
  older than the running one is refused. After the download this OpenBot is stopped, and nothing is
  installed until its server, database and Computer are seen down (`this_one_down`). Both OpenBots'
  data stays where it is.
- **Welcome's disk figure.** What this computer needs says "10 GB of free disk space for setup"
  when the native side reports `nativeMacFreshSetup` in `already_configured`, and "20 GB of free
  disk space" otherwise: stock Mac, Windows, and a native Mac whose installation is already
  prepared (`already_configured` sets the flag only before `native_lifecycle::prepared_at`). The native package no longer carries the Computer
  image, which downloads on first Start. On the screen shown when switching from a saved
  connection, the disk line waits until that flag is read, so a native Mac never shows 20 GB first
  (`desktop/src/Welcome.tsx`).
- **Account gets the evaluation license.** When the shell's `native_operator_license_status`
  answers with a status, the Account step is `desktop/src/NativeEvaluationAccount.tsx`. A valid
  license goes straight to AI. Otherwise it is Regular's sign-in and agreement
  (`CopilotKitAccount`, without the apps step, which native does not have). On a native host
  `sign_in_to_copilotkit` and `local_eval_terms` run the bundled CLI with no engine
  (`local native-license --terms`). Once signed in and agreed, the window waits for preparation and
  calls `native_evaluation_license` with the accepted version. The shell runs `local native-license
  --license-file` (with `--previous-license-file` when an evaluation license is held), imports the
  result into the native license store, and removes the file. A blocked answer
  (`authentication_required`, `eula_acceptance_required`, `eula_unavailable`) is shown with
  **Try again** and **Sign in again**. Start renews an evaluation license that has 15 days or
  fewer left (`native_intelligence::renew_evaluation_if_due`, no acceptance sent). For a license
  that still works the renewal runs on its own thread and Start does not wait; a failure is logged,
  keeps the license, and `.openbot-evaluation-renewal-attempt` holds the next try off for a day. An
  ended license is renewed before Start goes on; if it can't be, Start stops with the cause (the
  blocked reason, or no connection to CopilotKit). Start writes
  `.openbot-local-evaluation-identity.json` (installation id and organization, 0600) and passes it
  to the Platform as `APP_LOCAL_DEMO_IDENTITY_FILE` with `APP_LOCAL_DEMO_NATIVE_INSTALLATION`, which
  the Platform requires to run an evaluation license natively.
- **No pasted license.** Regular has no way to paste a license, so native has none either: the
  Account step is only the evaluation sign-in above. A legacy build, whose shell has no
  `native_operator_license_status`, keeps its Account step. The window shows nothing while the
  status read is pending. If the shell does not answer within 10 seconds, or the read fails, the
  screen shows the problem, such as "OpenBot did not hear back from the local installation.",
  with **Try again**, which reads the status again (and prepares again first when preparation
  failed).
- **Native Start and Finishing setup.** Continue on AI calls `start_stack` for the native root
  (`startNative` in `desktop/src/App.tsx`). Finishing setup says "Starting the local services…",
  then "OpenBot's local services are running." with **Open OpenBot** (`show_openbot`) and the
  usage-data choice. As in Regular, only a first run waits for that press: a later Start opens
  OpenBot by itself, unless an earlier OpenBot is still to be moved. A failed Start shows its problem with **Retry** and **Back** to AI. Start in
  the Status window starts the services again once they have stopped, also from a ready screen.
- **Status, Settings → Computer, the tray and About.** The shell asks `LocalInstall`
  (`desktop/src-tauri/src/local_openbot.rs`) whether OpenBot is set up here and whether this
  session runs it, for Regular and native alike. A native OpenBot this session started shows as
  **Running** in the tray and in Settings → Computer, with **Restart** and **Stop**. Neither
  Settings → Computer nor the Status window shows **Software OpenBot runs on**, because native runs
  on no container engine, and Copy diagnostics leaves out the engine. About says
  **OpenBot (Self-Contained)** once the installation is prepared.
- **Network policy in the Computer.** The person's network policy applies to the programs in the
  Computer that use its proxy settings: they go through the Computer's filter. A program that
  doesn't use them, such as apt, connects directly, by TCP, UDP or ping, also under **deny all** or
  an allowlist (see [Architecture](architecture.md)). The carrier's address floor applies to all
  traffic from the guest: Desktop's carrier keeps it from this computer's own addresses, its
  networks' broadcast addresses and cloud metadata addresses. A Bot reaches the person's own
  services on this computer at `host.docker.internal`; OpenBot's own services there stay refused,
  apart from the app ports Desktop names for that launch.
- **First-Start Computer download.** The installer does not carry the Computer image. The first
  Start downloads and verifies the signed image (`GuestCache::select` → `acquire_candidate`)
  under the startup lock. Stop and Quit end the download (`stop_guest_download`). The next Start
  resumes the partial file only when the source sent one strong ETag (`download_immutable`).
  Otherwise it downloads the image again from the start. The refusals come from `guest_problem`
  in `native_computer_vm.rs`: "Update Desktop for the newer Agent Computer." (the image needs a
  newer Desktop), "OpenBot could not download its Computer. Check your connection and try again."
  (the download did not finish), and "OpenBot refused the downloaded Computer image." (the image
  failed verification).
- **Computer image updates.** `watch_guest_updates` checks the feed at launch and every 12 to 18
  minutes. `GuestCache::refresh` does nothing until a first image is ready, because the first
  download belongs to Start. After that, it downloads a newer image beside the running Computer,
  and the next Start uses it. A newer backend runtime is downloaded the same way.
- **Restart applies a ready update.** When a newer runtime or Computer image is ready (Desktop's
  log says "Restart to update OpenBot"), the bar at the top of OpenBot says "An OpenBot update is
  ready." with **Restart to update** (`restartToUpdate` in the update offer,
  `native_restart_to_update` in `main.rs`). That button, like **Restart** (Settings → Computer,
  the Status window), stops OpenBot and starts it again, so Start switches to the new
  part, with its checks and its rollback. Its data stays; PostgreSQL itself stops and starts
  again, and a new runtime may migrate it, so this Restart takes longer than a plain one. With no
  update ready, Restart starts only the OpenBot server again (`restart_openbot_now` in
  `main.rs`). Whether a part is ready is read from the parts store's records alone: a ready
  Computer image the running runtime cannot use still makes Restart stop and start, and Start then
  keeps the image it has.
- **The picked Bot engine comes from its own image.** Every engine but LangGraph (TypeScript), the
  default, runs in the Computer's guest from the same image Regular runs as its `agent-harness`
  (`guest_engine` in `native_openbot.rs`). Start takes the image's digest from the
  `container-images.json` compiled into the signed app (`deployment::pinned`) and from nothing
  else, and only from `ghcr.io/copilotkit/openbot-agent-*`. The host checks the index, the
  manifest, the config and every layer against the digest and size that names it, and streams the
  layers, decompressed and in order, into one tar, each layer opened by an empty
  `.wh..wh..layer` marker (`native_engine_image.rs`). The tar is kept beside a record of its sha256
  and size and hashed again before every start; one that no longer matches is pulled again. The
  host unpacks nothing.
- **The guest unpacks it into a read-only digest folder.** QEMU attaches the tar as a read-only
  disk (serial `openbot-engine-v1`). `openbot-engine-prepare.service` (`engine-prepare.py
  prepare`, as root) checks the whole disk against the sha256 and size in the config before it
  reads any of it as a tar, unpacks it into a new root-owned folder, applying OCI whiteouts layer
  by layer and refusing absolute paths, `..`, device files and links that lead outside, drops
  setuid, setgid and file capabilities, flushes it to disk and renames it to the digest under
  `/var/lib/openbot-engine`. That folder is bound read-only, nosuid and nodev at
  `/run/openbot-engine/root`, the engine's root.
- **Earlier images go only after the engine answers.** Start waits up to five minutes for the
  engine's health path on its host forward (`confirm_engine`). Only then does the host remove the
  tars of engines this build's image list no longer names (`sweep_engine_images`), and
  `openbot-engine-settle.service` (`engine-prepare.py settle`) remove the guest's folders of
  earlier digests. A start that fails keeps every image it had.
- **How the engine runs.** `openbot-engine.service` runs the image's Entrypoint and Cmd from
  `/app` as its own user, `openbot-engine`, never root and never the Bot's `pwuser`, with no
  capabilities, `NoNewPrivileges`, a system-call filter that fails a refused call with EPERM,
  IPv4 and IPv6 sockets only (no Unix socket), and
  limits of 1536 MB of memory (1280 MB high), 512 tasks and three of the guest's four CPUs. Its
  environment is a fixed list of names (`RUN_KEYS` and `IMAGE_KEYS`, checked on the host in
  `native_engine_config.rs` and again in the guest), with no quote, backslash or line break in any
  value, written to a 0600 file. Every engine's telemetry is off in its own settings: litellm's
  bundled cost map, `CREWAI_DISABLE_TELEMETRY`, `OTEL_SDK_DISABLED`, `MASTRA_TELEMETRY_DISABLED`
  and `DO_NOT_TRACK`.
- **The engine's firewall.** `openbot-engine-rules.service` loads an nft table before the network,
  the engine and the Computer start (`engine-prepare.py rules`). Engine ports are 4200-4299
  (`shared/harnesses.json`), and the host reaches the engine through a forward on `127.0.0.1`
  only. Only the engine's user answers from an engine port. The engine's user reaches the relay
  and the engine's port, and nothing else. An engine port answers the host's forward and
  root's health check, and nobody else in the guest. Nobody but the engine reaches the relay.
- **The engine's one way out is the relay.** The guest reaches the server at `10.0.2.100:3001`.
  QEMU's `guestfwd` hands each connection to
  `native_engine_relay.rs`, on a private Unix socket in the run's scratch folder, which passes only
  `/api/model-provider/*` and `/api/agent-tools/call` to the server on `127.0.0.1` and refuses
  everything else before the server sees it. The server checks the engine's own tokens.
- **The engine's settings are a read-only disk for one start.** `native_engine_config.rs` writes
  the tar's digest and size, the port, the command and the environment with this start's three
  tokens to a file that is owner-only before any byte goes in, and QEMU attaches it read-only
  (serial `openbot-engcfg-v1`). The model keys carry the gateway token only, never a provider's
  key or a plan's sign-in. On macOS the file is removed as soon as QEMU holds it; otherwise it is
  removed at Stop, and any a crash left is removed at the next Start.
- **A pick moved from Regular comes along.** The move from Regular (`scv1_move.rs`,
  `carry_picked_harness`) carries the Bot engine pick into native's folder before native Start
  and before the Bots are imported, so a Bot on that engine keeps it. An engine this release
  installs is carried by name and source (`ai_connection::native_picked_harness`), never
  Regular's image or container addresses, and never over a pick native already has. The server
  gets `PICKED_HARNESS_NAME` and `PICKED_HARNESS_SOURCE`, as in Regular. A Bot the person runs
  themselves (`byo`) is carried with its name and address (`byo_pick`) and moves with them: http or
  https with a host, never one of this start's services on this computer. An address native
  refuses is carried as it was, so native Start stops with the Bot's name and never starts the
  default engine in its place. The server alone dials it; no guest engine, settings disk or token
  of this start goes with it.
- **An engine that can't start stops the Start.** No pick file is no pick. A pick file that can't
  be read, names an engine this release does not install, has no image in this build, or whose
  engine never answers its health path, stops the Start with "The Bot you picked, <name>,
  could not start." and the cause (`engine_problem`). Start never falls back to the default
  engine.
- **On Windows, the relay goes through the Recorder's guest bridge.** QEMU on Windows has no Unix
  socket to hand a `guestfwd` to, so it runs Desktop's own executable as the guest bridge for each
  connection, as the Recorder's relay does there (`EngineRelay::start_bridged`). The bridge dials
  the relay's port on `127.0.0.1` and opens with a per-run token read from a private file in the
  run's folder, never from a command line. A connection without the token is closed unanswered.
  The image on 64-bit Windows is the index's `linux/amd64` one; on a Mac it is `linux/arm64`.

## Usage data and account attribution

The last setup screen, Finishing setup, ends with a usage-data checkbox, checked by default, above
**Open OpenBot**. Whatever the box says when the person selects Open OpenBot is the setting. It
says OpenBot shares diagnostics like errors, hangs, updates and available memory, never any
content, and links [Desktop telemetry](../desktop/TELEMETRY.md). Once the person signs in, the
data is linked to their OpenBot account (their CopilotKit sign-in), as that document says. The
checkbox and **Settings > General > Privacy > Share usage data** are one setting, and either turns
it off. Off is the same opt-out as launching with `COPILOTKIT_TELEMETRY_DISABLED=1`: it is
kept for the next launch, the desktop's own events and identity are deleted at once, every CLI call
gets the variable, no `telemetry link` runs, and the server gets it the next time OpenBot starts.
With `COPILOTKIT_TELEMETRY_DISABLED` or `DO_NOT_TRACK` set at launch, the switch shows off and
cannot be turned on.

After a successful CopilotKit sign-in, an existing-account check, app setup, or a successful Start,
the native shell runs the bundled CLI's `telemetry link --installation-id <UUID> --json` on a
background worker. The CLI uses its verified Ops session to return an opaque account fingerprint.
Desktop saves that binding before calling again with `--account-id <hash>`. Ops emits the existing
identity-link event; the telemetry sink aliases the desktop UUID to the Clerk person in PostHog. The
desktop never reads CLI credential files or adds email addresses to product events.

The first account keeps the existing installation UUID, so its anonymous setup history can join the
account. A different account gets a new UUID before linking. A signed-out CLI result clears a
previous binding and rotates the UUID. Queued events keep the UUID they were recorded under,
including queues written by older desktop versions. The personal-edition runtime receives the
current UUID through `CPK_TELEMETRY_ID` when it starts. Only the native desktop launch selects the
separate telemetry Compose override; shared Compose and Enterprise charts are unchanged. The handoff
adds no readable PII or user content. Opaque account linking is pseudonymous, not anonymous.

A sign-in to OpenBot Cloud, while the person shares usage data, also tells OpenBot Cloud the
installation id (the UUID above) once: OpenBot Cloud's page sends it after the window's sign-in, and the desktop
sends it after Move to Cloud's. It joins this installation's events with OpenBot Cloud's pseudonym
for the person. Only OpenBot Cloud's own address is told, never a company's OpenBot or Cloud's
staging copy, since sharing usage data is consent to CopilotKit
([OpenBot Cloud sign-in link](../desktop/TELEMETRY.md#openbot-cloud-sign-in-link)).

Nothing here can keep OpenBot from opening. Sign-in and Start never wait for `telemetry link`: Start
hands the runtime the identity as it stands and links afterwards, so an account change found then
reaches the runtime at the next Start. Required CLI calls preempt optional linking, and duplicate
hooks do not queue. Each of at most two CLI calls has an eight-second budget plus 250 ms kill grace;
a failure logs a fixed deferred message and retries at the next hook. Once a link is confirmed for
an installation and account, later hooks in the same launch skip it until the next sign-in, which
keeps the CLI's own analytics to one link per account per launch; a terminal logout is noticed at the
next sign-in or launch. If the optional Compose settings probe fails or a telemetry override cannot
be written, Start logs it and continues without the override, opted out or not.

A successful CLI response means Ops accepted the authenticated verify request. Aliases are
best-effort and require the Ops telemetry sink to be enabled. The bundled CLI is pinned to a
`CLI_ENV=production` build that includes `telemetry link` (`desktop/intelligence-cli.json`).
Validate a real sign-in, task and restart under one PostHog person, then switch accounts and verify
that the second person's activity remains separate. Production delivery has not been established by
the local tests.

## Who owns what

| Owner | Owns |
|---|---|
| Window (`desktop/src`) | Screens, order, what the person reads. Holds no credentials. |
| Native side (`desktop/src-tauri`) | Engine install, deployment layout, images, Compose, host processes, secrets, Stop and Quit. |
| Platform CLI (`copilotkit`, bundled) | Platform topology, sign-in, license, readiness and its endpoints. |

**The CLI owns the Platform.** The app runs the CLI as a bounded child process
(`src-tauri/src/local_eval.rs`) and never reads its credential files or probes its containers to
fill a gap. Three rules hold that boundary:

- **Nothing unverified runs.** The CLI and its Node runtime are bundled into the installer and
  checked by SHA-256. There is no fallback to `PATH`, `npx` or a global install.
- **Arguments are fixed.** Only known subcommands, a validated stack id and `--json`, with no
  shell. The CLI's `resumeCommand` text is never executed. The account sign-in adds
  `--mode openbot`, so the sign-in page explains OpenBot's setup, only when the CLI's own
  `login --help` lists it: an older CLI refuses an unknown flag.
- **Only allowlisted facts cross into the window.** Raw stdout and stderr never reach the window or
  a log. Readiness and license come only from the exact values of `local status`; anything else
  reads as unknown, and unknown keeps chat closed.

## Decisions and the reasons for them

- **Install before sign-in, sign-in before the engine.** Downloading software needs no account, and
  it is the slow part. Starting it on the first click means the person signs in while it runs. The
  sign-in waits for nothing: someone who leaves while Podman installs has still signed in.
- **No password prompt until the person has read why and chosen Continue.** On macOS, Podman's
  package needs an administrator, so macOS asks for the person's password. Install downloads the
  package while the person signs in, then waits: a card on whichever step the person is on says
  "Your Mac will ask for your password" and why, with Continue, and the prompt comes up only on
  Continue (`install::install_with_password`, `install::GoAhead`). The prompt comes from the system
  and comes up over every window. Raised on a timer after a line on OpenBot's window, it came up over
  the browser's sign-in page on the 1.2.0 Mac run while that line sat behind the browser. The
  prompt says why in OpenBot's words (`do shell script ... with prompt`). Closing it without a
  password is said plainly, with Try again, and Install waits for it: a closed prompt is the
  person's answer, and nothing raises it again by itself (1.2.7 did every 15 s, forever). Docker
  Desktop's update does the same, and starts the old Docker Desktop again while it waits, so the
  person is never left without Docker. Windows installs Podman for the person's own account with no
  prompt. When WSL is missing, the Windows blocker says what Windows will ask and starts the change
  by itself; a declined administrator prompt waits for Try again the same way. The restart after
  it is the one step that waits for the person's click: OpenBot never restarts the computer on its
  own, because the person may have unsaved work open.
- **On Windows, the engine's disk follows the install folder.** OpenBot's Podman machine is a WSL
  disk of about 40 GB. By default, Podman puts that disk in the user profile, usually on C:, for
  every install folder.
  - **`XDG_DATA_HOME`, on `podman machine init` only:** on Windows, Podman reads it for its data
    folder, and init puts a new machine's disk there. No flag or `containers.conf` key sets this
    location. OpenBot sets it to `<install>\engine` (the machine home) for init alone
    (`engine::podman_command`, `use_machine_home` in `main.rs`). Every later command finds the disk
    through WSL and the absolute paths in the machine's config, which stays in
    `%USERPROFILE%\.config`.
  - **Every other Podman command keeps Podman's default data folder.** Podman keeps state there
    that the person's own Podman and the uninstaller share: the API proxy's record
    (`win-sshproxy.tid`, which stop reads to end the proxy on `\\.\pipe\podman-openbot`), and the
    user-mode networking distribution `podman-net-usermode` with its count of machines and its lock.
    For the same reason, init runs without `--user-mode-networking`, and `podman machine set
    --user-mode-networking` turns it on right after, so `podman-net-usermode` is made in the default
    folder, not in the install folder.
  - **A drive that cannot hold a WSL disk** (a network share, a removable drive, exFAT, FAT32)
    keeps the disk in the user profile (`windows::holds_wsl_disk`). Install does not stop, and the
    `create-machine` row says where the disk is. An installation saved on Docker Desktop has no
    machine home.
  - **The space check measures the machine's drive:** the WSL `BasePath` of an existing machine,
    else the machine home, else the user profile (`early_downloads::disk_place`).
  - **An existing machine moves only on a click.** The move runs `wsl --shutdown`, which stops
    every WSL distro on the computer, Docker Desktop included. If the install folder's drive has
    room and this WSL supports `wsl --manage --move`, the space message offers **Move OpenBot's
    storage to F:** (`move_engine_here`, `[engine move]` in the log).
  - **The download cache stays in `~/OpenBot/openbot-engine`.** It holds Compose, which
    `podman compose` runs. If the cache moves, every existing install loses `podman compose` until
    Install runs again.
- **License work after acceptance.** Platform setup waits for the evaluation agreement, and
  uses the version of the terms the person accepted.
- **One engine for both.** OpenBot and the Platform share one container engine. The app uses, in
  order: a Docker that answers; on macOS and Windows a stopped Docker Desktop that has run before,
  which it opens; otherwise Podman, which it installs and runs as a rootful machine, because k3d
  needs a rootful engine. The choice is saved with the installation, and later runs use only that
  engine (`src-tauri/src/install.rs`, `acquire.rs`).
- **The person's own Podman machine is left as it is.** A machine made with `podman machine init`
  is rootless, which the local Platform can't run on, and on Windows any machine but OpenBot's lacks
  the networking OpenBot's containers need to reach the Platform (user-mode networking and the
  host-gateway setting). So OpenBot passes such a machine over and makes and uses its own rootful
  machine, `openbot`, as on a computer with none (`engine::passed_over_machine`). On Windows it runs
  beside the person's, which keeps running untouched. While `openbot` starts, the app holds the name
  of Docker's default pipe, `\\.\pipe\docker_engine`, which Podman otherwise gives to the first
  machine that starts, so `openbot` gets only its own pipe (`acquire::DOCKER_PIPE`). On a Mac, where Podman runs one machine at a
  time, a rootless machine of the person's is the only kind passed over: the window says OpenBot
  needs its own and offers to pause theirs while OpenBot runs, and nothing is paused until they
  choose **Pause my Podman**. Quit then stops `openbot` and starts theirs again with the containers
  that were running in it (`src-tauri/src/own_machine.rs`). A rootful machine on a Mac, and Docker,
  are used as before. The person's default Podman connection is never changed.
- **An engine too old to run OpenBot is updated for the person.** At setup and at every Start,
  before Compose reads the project, the app reads the engine's version and its Compose version and
  compares them with the minimums in `src-tauri/src/engine_versions.rs`: Compose 2.27.2 (the first
  with `config --environment`, which Start uses), Docker Engine 20.10 and, on macOS and Windows,
  Podman 6.1. A Podman that is too old gets OpenBot's own pinned installer run over it, and an old
  Compose gets OpenBot's own placed in front of it; machines and their data are kept. Every Podman
  machine running before the update, the person's own included, is running afterwards with its
  Docker API answering: on Windows each is stopped before the MSI and started after it, and any
  whose API does not answer is stopped and started, with the containers that were running in it
  (`install::update_podman`). The row says why: "The Podman on this computer is too old for
  OpenBot, so OpenBot is updating it." Nothing is called updated until the engine answers. At every
  check on macOS and Windows, a Podman machine that answers `podman` (over SSH) while its Docker API,
  the pipe or socket Compose uses, does not is stopped and started once ("Restarting the software
  OpenBot runs on."), and one that still does not answer is a failure with Try again
  (`engine_versions::ensure`, `acquire::engine_answers`). The machine is the one OpenBot reaches,
  through Podman's default connection when detection found it there (`acquire::machine_reached`). A
  relaunch does the same before the back end is asked (`wake_engine`), whose own check says only
  that Docker is unavailable, and Stop and Quit do it once before both their stops (`compose
  down` and the back end's `local stop`). The install's `engine` row is said done only after this
  check, so the back end's setup, which starts on it, never runs against an engine about to be
  updated. While a row says the engine is updating, the account's license check is not asked; one
  refused before that waits for the engine instead of asking again. A Docker
  Desktop that is too old (4.31 and earlier) is updated to Docker's newest release with Docker's
  own installer command line, after its checksum and Docker's signature are checked
  (`src-tauri/src/docker_desktop_update.rs`). The containers running before Docker Desktop is quit
  are started again once it answers. Docker's terms are never accepted for the person. Only
  what cannot be updated (a Docker that is not Docker Desktop, an old Podman on an Intel Mac, a
  macOS or Windows too old for the newest Docker Desktop) is one plain step. Linux is left as it is.
  `cargo run --example engine_update_check` shows what the app would do on a machine without
  changing anything.
- **Everything fetched is pinned.** Engine installers, Compose, the CLI and Node are pinned by
  digest. A mismatch is refused, never run. Docker Desktop's update is the exception, because only
  Docker's newest release is offered: it is checked against its build's published checksum and
  Docker's code signature instead.
- **A small installer, a downloaded deployment.** The installer is the app and the bundled CLI.
  The deployment is `docker-compose.yml`, out of the release's source tarball at a tag, laid out
  under the installation folder; everything else, server, app, computer and tenant package,
  runs from the images that release's `container-images.json` names by digest
  (`src-tauri/src/deployment.rs`). Nothing runs on the host: the person's own browser runs on the
  one computer and is shown in the OpenBot window, as hosted OpenBot shows it.
  A new deployment takes the latest release, or the app's own release when the app is newer
  (`src-tauri/src/deployment_release.rs`). An existing one keeps its version through Install
  and Repair; the first Start after the app updates itself upgrades it to the app's own release
  (`src-tauri/src/upgrade.rs`, [desktop updates](desktop-updates.md)).
- **The app's own Compose project.** Every new installation runs as the Compose project
  `openbot-desktop`, not the folder's name. A source checkout called `openbot` would otherwise share
  containers and volumes with the app (`src-tauri/src/stack.rs`, `project`).
- **An upgrade keeps its data.** An installation an earlier app made ran as its folder's name
  (`openbot` for `~/OpenBot`), and Stop and Quit took its containers down. It keeps that project,
  and with it its database and its Bots' computers, when an earlier app finished installing in the
  folder and the project's database volume is still on the engine. If another folder is running
  that project right now, Install says so and decides nothing until it stops. Nothing is deleted.
- **Images download in parallel, with progress.** Four images download at once
  (`IMAGE_PULLS_AT_ONCE`). The screen shows what is downloading and how fast, so a slow network
  looks slow, not stuck.
- **A dropped download is tried again.** A file that downloads.copilotkit.ai keeps a copy of is
  asked of it first, once, then of GitHub. A GitHub download whose connection fails, goes 30
  seconds without a byte, or whose server answers 5xx or 429, is tried up to six times, waiting
  longer each time, about four minutes at worst (`deployment::get`). A 404 is reported at once.
  `install.rs` still checks the digest of whatever arrives.
- **Secrets stay out of `.env`.** `.env` holds settings a person can read. Model keys and service
  tokens go to an owner-only file on macOS and Linux and to DPAPI on Windows, and reach processes
  only as environment (`src-tauri/src/vault.rs`). A value never goes on a command line.
- **Open as soon as it answers.** An earlier design asked the Bot a test question before the
  handover. It was removed: the stack answering is the signal, and a failure inside OpenBot is
  shown there.
- **A stale sign-in goes back to Install.** If the saved CopilotKit sign-in no longer works, the
  app returns the person to the step that can fix it instead of stopping on the AI step.
- **Changing the AI retries a refused Start.** If Start was refused because of the model, choosing
  another one runs Start again with it.
- **Failures in two registers.** Every failure has `said`, a sentence a person reads, and
  `detail`, the real output behind a disclosure (`src-tauri/src/problem.rs`). Raw engine output is
  never the headline.

## Stop, Quit and uninstall

- **Stop** stops OpenBot first, then the local Platform stack that OpenBot created. A stack
  OpenBot did not create is left alone.
- **Quit** runs the same order with time limits: host processes, Compose down, then the Platform,
  with up to 120 seconds for the CLI. The screen reports each part, and a part that did not stop
  always gets its row (`exit_cleanup_reporting` in `src-tauri/src/main.rs`).
- **Windows install and uninstall** first stop every process running from the installation's own
  `cli-bundle`. The CLI's background sign-in service keeps `node.exe` open, and Windows cannot
  replace or delete an open file. No other `node.exe` is touched (`src-tauri/windows/hooks.nsh`).

## Where things are on disk

| Path | What |
|---|---|
| `~/OpenBot/` | The installation: deployment, `.env` settings, `.openbot-*` records |
| `~/OpenBot/.openbot-project.json` | The Compose project this installation runs as |
| `~/OpenBot/.env` | Settings only. A person's own `COMPOSIO_API_KEY` goes here and always wins |
| Protected store (see `vault.rs`) | Model keys, service tokens and a provisioned Composio key |
| `%LOCALAPPDATA%\OpenBot` (Windows) | Recorder host files, and the browser profile earlier versions kept in `local-computer` |
| `<install>\engine` (Windows) | The disk of the Podman machine `openbot`: `containers\podman\machine\wsl\wsldist\openbot\ext4.vhdx`. It holds the images, containers and data, about 40 GB (`engine::machine_home`) |
| `%USERPROFILE%\.local\share\containers\...` (Windows) | The same disk, when the install folder's drive cannot hold a WSL disk: a network share, a removable drive, exFAT or FAT32 |
| `%USERPROFILE%\.config` (Windows) | Podman's config for the machine, with absolute paths to its disk |
| `~/OpenBot/openbot-engine` | The engine download cache: the Podman installer and Compose. It stays here for every install folder (`early_downloads::cache`) |

## Apps through Composio

A person's own Composio key, in `.env` or the environment, is passed to the server at Start and is
never moved or rewritten (`src-tauri/src/composio.rs`, `resolve`).

Without one, the app gets this installation's own Composio project from CopilotKit, with the
CopilotKit sign-in the bundled CLI already holds. The CLI runs `integrations composio provision`
(`local_eval.rs`, `apps_arguments`): it posts the installation id to Ops with its own session, and
writes the project key into `~/OpenBot/.openbot-apps/composio.env`, an owner-only folder the app
removes as soon as it has read the key. The key goes to the protected store as
`COMPOSIO_PROVISIONED_API_KEY`, never to `.env`, and Start passes it to the server as
`COMPOSIO_API_KEY`. The app never reads the CLI's session.

It runs on the Account step once the person is signed in, where a failure shows Set up connectors and
Continue, and on every Start of an installation with the local Platform that still has no key. An
installation signed in under 0.3.0 gets its key on its next Start. Ops replays the same key for an
installation, so a retry never makes a second project. A failure never stops Start: OpenBot starts
with apps unavailable.

## Builds

An installer bundles the Platform CLI chosen in `desktop/intelligence-cli.json` and a Node
runtime pinned by version and SHA-256. Internal builds and release candidates also pin the
deployment and its images to the exact commit they were built from, and Start moves an
installation on another release to that pin, as it does for a stable app's own release
(`src-tauri/src/upgrade.rs`). See [Releasing](releasing.md#internal-builds) and
[Desktop updates](desktop-updates.md#the-upgrade).

## Where to start in the code

| Area | Files |
|---|---|
| Screens and order | `desktop/src/App.tsx`, `Welcome.tsx`, `CopilotKitAccount.tsx`, `ProviderPicker.tsx`, `LocalIntelligence.tsx` |
| CLI calls from the window | `desktop/src/localEvalCli.ts` |
| CLI process boundary | `desktop/src-tauri/src/local_eval.rs`, `local_eval_state.rs` |
| Engine | `desktop/src-tauri/src/install.rs`, `acquire.rs`, `docker_desktop.rs`, `engine.rs` |
| Deployment and release | `desktop/src-tauri/src/deployment.rs`, `deployment_release.rs`, `preparation.rs` |
| Compose and processes | `desktop/src-tauri/src/stack.rs` |
| Downloads | `desktop/src-tauri/src/early_downloads.rs`, `early_images.rs`, `pull_metrics.rs`, `desktop/src/SetupProgress.tsx` |
| Secrets | `desktop/src-tauri/src/vault.rs`, `saved_intent.rs` |
| Native Bot engines | `desktop/src-tauri/src/native_engine_image.rs`, `native_engine_config.rs`, `native_engine_relay.rs`, `native_openbot.rs`, `desktop/native-vnext/qemu-guest/engine-prepare.py`, `engine*.service` |
| Windows installer hooks | `desktop/src-tauri/windows/hooks.nsh` |

## Testing a change

- `desktop/src/App.test.tsx` covers the flow screen by screen. Run `bun test src` in `desktop`.
- Rust: in `desktop/src-tauri`, run `cargo fmt --check`, `cargo clippy --all-targets -- -D warnings`
  and `cargo test --locked --lib --bins`.
- To test a real first run, remove what the previous run left: the containers and volumes of the
  `openbot-desktop` project, the local Platform stack the app created (`copilotkit local
  delete`), `~/OpenBot`, and the CLI sign-in (`copilotkit logout`). Otherwise the app resumes
  instead of starting fresh.
