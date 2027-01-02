# Architecture

OpenBot combines a React app, a Hono API server, PostgreSQL, CopilotKit Intelligence, AG-UI Bot endpoints, and governed browser computers.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="../assets/architecture-dark.svg">
  <img src="../assets/architecture-light.svg" alt="A turn goes from the app to the server, which sends it to a Bot over AG-UI. Every tool call the Bot makes returns through the gateway, which resolves the target, decides it against the configured policy, records an audit row, and only then acts, or refuses and names the rule. Allowed actions reach that Bot's own computer, one container each holding its own Chromium, logins and workspace, created by the supervisor. Every decision lands in PostgreSQL; threads and memory live in CopilotKit Intelligence.">
</picture>

Regenerate it with `bun run diagram` after changing anything it shows.

## Services and ports

| Component                | Port                       | Responsibility                                                                                                                              |
| ------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `app`                    | 3010                       | React/Vite interface for channels, Bot chat, live screen, settings, and admin pages.                                                        |
| `server`                 | 3001                       | API, CopilotKit runtime, auth, roles, tenant package, coworkers, channels, policy, audit, credentials, plugins, components, and connectors. |
| `agent-computer`         | 4100                       | Chromium, `/workspace`, browser profile, screenshots, snapshots, and file tools.                                                            |
| `agent-langgraph-agui`   | 4201 host / 4206 container | The managed Bot: the LangGraph harness the team edition's Risk Analyst runs on.                                                             |
| `agent-langgraph-ts`     | 4215                       | The TypeScript LangGraph engine new Bots run on, started in every edition.                                                                 |
| `agent-harness`          | 4202                       | The Bot framework harness chosen during setup, one of the `agent-<framework>` images, behind the `harness` compose profile.                 |
| `supervisor`             | 4500 host / 4300 container | Creates, stops, resets, and lists per-Bot computer containers.                                                                              |
| PostgreSQL               | none on the host           | Product data, audit rows, credentials, policy, grants, channels, components, and the work queue.                                           |
| `object-storage`         | none on the host           | The S3-compatible store artifacts are kept in, with versioning on, so every save is a version. Only `server` reads and writes it.           |
| CopilotKit Intelligence  | external                   | Durable threads, memory, Learning, and realtime gateway. OpenBot Desktop runs a local one through its bundled CopilotKit CLI, on k3d.      |

`scripts/start.sh` starts PostgreSQL, `object-storage`, `agent-computer`, `agent-langgraph-ts`, the managed Bot `agent-langgraph-agui` (not for the personal edition, whose Bot runs inside the server) and the supervisor (unless `OPENBOT_ONE_COMPUTER_EACH=false`) through Docker Compose. It then starts `server` as a Compose service, and `app` on the host. The server applies its own migrations when it starts and does the scheduled work itself: firing routines, cleaning up unsent attachments and suspending idle computers. The server, the computer and the supervisor run from the published OpenBot images, at the tag in `backend-images.env`; the Bots and `app` run from the checkout.

`server` and `agent-computer` run from one image, the OpenBot image, each as a container of its own started with the command for its part: `/app/bin/openbot server` and `/app/bin/openbot-computer`. The computer's container is given none of the server's settings, so a Bot's shell there reads no key, no license and no database address, and the server's executable in that image does not start from it. Every computer the supervisor makes runs from that image the same way. `server` is behind the `openbot` profile, so a plain `docker compose up` starts what it always did and `start.sh` names it. OpenBot Desktop runs it with PostgreSQL and one `agent-computer` (and `agent-harness` when a harness was picked), and starts no supervisor and none of the bundled Bots. A Compose file whose server does that work says so on one top-level line, `x-openbot-scheduled-work: server`. This release's file still defines a one-shot `migrate` and a `worker` behind the same profile, which nothing starts: they are there for one release, so an OpenBot Desktop app from the release before reads the file as current. The Compose file of a release up to 1.0.3 has no such line and uses both; Desktop reads the installed file and runs such an installation as that file requires, which is the state during an update and after one that rolled back.

Several API replicas can share one database. What one changes reaches the others through PostgreSQL `LISTEN`/`NOTIFY`: `channel_activity` (a conversation's new message or name, for the people watching it), `action_policy_changed` (a saved action policy), `enterprise_settings_changed` (the enterprise controls), `openbot_work_offered` (work was queued, so a sweep starts now instead of at its next poll), `openbot_data_changed` (something a person sees outside their conversations changed, so their app reads it again), and `openbot_artifact_activity` and `openbot_artifact_access` (an artifact's threads, viewers and who may open it). A notification is never the record: the listener re-reads the row or the queue, and a missed one is covered by a re-read on reconnect or the next poll.

The API is REST, described in OpenAPI 3.1 under `api/`: one file per area in `api/openapi/`, bundled into `api/openapi.yaml`, which the app's client (`app/src/lib/api/generated`) is generated from. Its resources are under `/api/v2/organizations/{organizationId}/...`, where `organizationId` is an organization's id or its slug. `default` is the first organization, the one that holds everything from before organizations. An OpenBot holds more than one when `OPENBOT_ORGANIZATION_AUTHORITY` is `intelligence-platform` or `ops` (see [configuration.md](configuration.md#general-variables)), and a caller who isn't a member of the organization an address names gets `ORGANIZATION_NOT_FOUND`, the same answer as for one that doesn't exist. Errors are `application/problem+json`, lists page with `cursor` and `limit`, and every write takes an `Idempotency-Key`. The web app signs in with its session, other clients with OAuth and PKCE, and automation with an API key. `api/asyncapi.yaml` describes the WebSocket channels beside it: what changed in a person's conversations, a Bot's screen and terminal, and a run as it streams. Every client is on the API now, and the earlier addresses under `/api/` are retired except those `api/client-boundary.allow.ts` keeps in `STAYS`, such as sign-in, the CopilotKit runtime, machine callbacks, webhooks and health checks, each with the reason it stays. See [api/README.md](../api/README.md).

A client is given one address, OpenBot's. The one thing of Intelligence's a client dials is its gateway's client socket, where a run streams, and for an Intelligence that runs beside OpenBot that socket is on OpenBot's address too. On one machine the server carries it, at `/api/intelligence/client` (`INTELLIGENCE_GATEWAY_PROXY`): OpenBot Desktop does, and a source checkout does once `OPENBOT_PUBLIC_URL` is set, because the OpenBot Recorder needs the socket as a whole address; without it the checkout's app dials the gateway's own port. On a cluster the Ingress or HTTPRoute in front of OpenBot sends the gateway's path straight to Intelligence and everything else to OpenBot, and a release reached with no route, as over `kubectl port-forward`, falls back to the server carrying it. Managed Intelligence, and any other with a public address of its own, is dialled at that address. See [Configuration](configuration.md#required-api-server-variables).

## Runtime flow

1. The app opens a channel or direct Bot session.
2. The server resolves the signed-in actor and selected coworker.
3. CopilotKit runtime sends the turn to the configured AG-UI endpoint.
4. The browser registers its frontend tools for that Bot: browser and file tools, and the components granted to it. App and MCP tools the Bot holds are registered on the server's runtime.
5. Acting browser, file and app calls go through the server for authorization and audit.
6. The run's events are written to the Intelligence thread and reach the app live through Intelligence's realtime gateway, which the app joins for that thread. A run in progress is replayed from its start, so a reload or a second tab shows the whole of it. A client that is not the app asks the API for a conversation join token (`POST /api/v2/organizations/{organizationId}/conversations/{conversationId}/join-tokens`), which names the gateway address to dial; see `threadStream` in `api/asyncapi.yaml`.

## Browser action governance

The computer itself does not decide policy. The server gateway is the action boundary:

1. resolve the target from the server-held snapshot or request subject;
2. evaluate the current action policy;
3. write an audit row for the decision (an action held for a person's approval is written when they answer; see [approvals.md](approvals.md));
4. call the computer only when the decision forwards;
5. write a second audit row if a forwarded action fails.

Policy rules can inspect:

- `tool.name`
- `intent`
- `bot.id`
- `actor.id`
- `page.url`, `page.host`
- `element.ref`, `element.role`, `element.name`, `element.type`
- `key`
- `command`
- `file.path`, `file.name`, `file.extension`
- `mcp.server`, `mcp.tool`, `mcp.effect`
- `initiator.kind`, `initiator.id` — what started the run, as distinct from whose
  authority it carries. `person`, `deployment`, `routine`, `responsibility` (a goal),
  `memory` or `handoff`, with the routine, goal, memory source or Bot id where there
  is one. `actor.id` is the routine's owner on a
  scheduled run, so this is the only field that can tell an unattended run from
  somebody typing.

Rules are written in [Cedar](https://docs.cedarpolicy.com/). Each rule is one
`forbid` or `permit` policy: the principal is the Bot (`OpenBot::Bot`), the action
is the intent (`OpenBot::Action::"activate"`, `"run_command"` and so on, `"other"`
for an action with none), the resource is the organization, and the facts above
are in `context` (`context.page.host`, `context.initiator.kind`). Every fact is
always present, so no rule needs `has`. Text facts other than ids are lowercased
before a rule reads them, so `context.element.name like "*submit*"` also matches
"SUBMIT", and a literal compared with one of them is written in lowercase.

```cedar
forbid (principal, action == OpenBot::Action::"run_command", resource)
when { context.initiator.kind != "person" };
```

A Cedar rule is checked when it is saved: exactly one policy, its effect the one it
is saved as, and valid in strict mode against OpenBot's schema, so it can't name a
fact OpenBot doesn't have. A rule that fails is refused with the reason, and nothing
is saved.

Rules written before Cedar are CEL expressions plus case-insensitive `contains()`
and `matches()`. They keep applying exactly as written: OpenBot moves a CEL rule to
Cedar only once the Cedar rule has decided every past and generated action the same
way, and until then the CEL rule decides. Boundaries shows a rule still in CEL as
one to rewrite. CEL is still accepted, in a save and in `AGENT_COMPUTER_POLICY`, for
12 months.

Forbid (deny) rules are evaluated before permit (allow) rules. The policy engine
fails closed: a missing or empty policy permits nothing, a forbid rule that can't
be evaluated denies, and a permit rule that can't be evaluated does not permit.
OpenBot's shipped startup default is explicit: `deny: []` and `allow: ["true"]`,
unless `AGENT_COMPUTER_POLICY` or a saved administrator policy replaces it. A
malformed configured policy, or a Cedar rule in it that doesn't validate, stops
server startup. A policy in `dry-run` mode decides and records every action but
lets it through.

The saved boundary is one list of rules per organization, each with an id, its
Cedar, and its CEL form where it has one. Beside the list the server keeps writing
`deny` and `allow` with every rule's CEL form, so a server of the previous release
sharing the database during a rolling upgrade, or put back after one, enforces the
same rules it did. A rule written in Cedar with no exact CEL form is the one
exception: a server older than the release that saved it doesn't apply it. A save
from an app that sends only `deny` and `allow` changes the rules that have a CEL
form and keeps the others. Every server hears a change over `LISTEN`/`NOTIFY` and
reads the list again.

The deployment's enterprise controls (Use Bots, cloud browser, computer and network
use, the network policy, and the MCP allowlist) are asked before these rules, from a
snapshot kept current over `LISTEN`/`NOTIFY`; a snapshot that never loaded refuses
everything.

## Computers

`agent-computer` requires `COMPUTER_TOKEN` and permits only `/health` without it. Docker Compose binds it to `127.0.0.1:4100`.

A computer made for one person or one isolated Bot, by the supervisor or as a Sandbox, never holds the deployment's `COMPUTER_TOKEN`. It holds its own, `HMAC-SHA256(COMPUTER_TOKEN, "openbot computer token v1\n<kind>:<id>")` for whose computer it is, and the server derives the same value whenever it calls that computer. A Bot can run anything on its own person's computer, root included, and can read the token that computer was started with; that token opens that computer and no other. A computer created before this, holding the deployment's token, is replaced with its volumes kept the next time it is used. The one shared computer is not a boundary between people and keeps the deployment's token.

Compose puts it on a different network from PostgreSQL. A Bot has a shell, and a shell reaches whatever its container reaches, so the database is on a `data` network carrying only itself, the artifacts store and `server` (and, for this one release, the `migrate` and `worker` services nothing starts). The supervisor, which holds the Docker socket, is alone on a `control` network with `server`, so no computer can reach it. Everything else is on `default`. The server is on all three, which is the one place they meet.

With `COMPUTER_SUPERVISOR_URL`, each person gets a computer container of their own, and every Bot they use has its own folder and browser profile in it; a Bot marked Isolated gets a container of its own instead. Without it, all Bots share `AGENT_COMPUTER_URL`, still with a profile and folder for each person and Bot.

Each computer also filters its own outbound connections. The browser and shell commands go through a filter proxy that applies the Bot's network policy (`allow_all`, `defaults_plus_allowlist`, `allowlist_only` or `deny_all`, which is what a Bot gets when its owner's Cloud network access is switched off). The server pushes the policy before the computer acts and whenever it wakes, and until one arrives nothing may leave. `EGRESS_POLICY_REQUIRED=0` is for a computer run with no API server. Cloud metadata addresses are refused in every mode. A process that ignores the proxy variables and opens a raw socket is not stopped by this; that is a Kubernetes NetworkPolicy's job.

A command on the computer inherits PATH, locale and terminal names, and the proxy variables, not the rest of the process environment. Userinfo is stripped from a proxy URL. `COMPUTER_SHELL_ENV` names anything else a deployment wants passed.

The supervisor exposes only ensure, stop, reset, and list operations. It holds the Docker socket, so do not expose it outside the deployment network: Docker Compose binds it to `127.0.0.1:4500`, and a deployment running the server inside the compose network reaches it as `supervisor:4300` and needs no published port at all. Set `COMPUTER_RUNTIME=runsc` to run computers under gVisor on hosts that support it.

## What started a run

Every audit row records on whose authority an action was taken. A routine or a goal asserts
its owner, and a hop between Bots asserts the person who began the conversation, so that column alone cannot say
whether anybody was there when it happened. An interactive run has somebody watching who will notice
a wrong tool call; an unattended one does not, which is the case worth being able to find.

Each row therefore also names what caused it:

| `initiator_kind` | `initiator_id`         | What it means                                          |
| ---------------- | ---------------------- | ------------------------------------------------------ |
| `person`         | none                   | Somebody was in the room: the writer said so, or a person signed in the request the row was written in. |
| `deployment`     | none                   | The deployment itself, at start-up or refusing a caller it could not identify. |
| `routine`        | the routine's id       | A schedule fired it, as its owner, with nobody there.   |
| `responsibility` | the goal's id          | One of a Bot's goals was triggered, as its owner, with nobody there. The value keeps the goal's code name. |
| `memory`         | the memory source's id | Memory read a connected app to import facts, as the source's owner. |
| `handoff`        | the Bot that handed on | Another Bot asked for this, on the person's behalf.     |
| `directory`      | `scim`                 | A company's directory added, changed or removed a person. |
| `unknown`        | none                   | Nothing said what started it: the writer named nothing and no person signed in the request. Never read as a person. |

The Activity page filters on it, and **Nobody watching** is `routine`, `handoff`, `responsibility` and
`memory` together, which is
the question of what ran on somebody's authority while they were away. `deployment` is deliberately
outside that filter: a boundary held at start-up is not work done on anybody's behalf.

`deployment` exists so the column never overclaims. A row that says `person` is a row a person caused,
and the two places that have no person at all, the start-up rows and the two unauthenticated boundary
refusals, say so rather than borrowing the default. A deployment that has never run a routine or a hop
sees `A person` on every row a person made, which is what it was before this existed.

`unknown` exists for the same reason. A row whose writer names no initiator is a person's only when a
person signed in the request it was written in. Anywhere else (a sweep, a timer, work resumed with
nobody there) the row says `unknown` and Activity says "Not recorded". It used to say `person`, which
is the one answer the column exists to keep honest.

### How the call was made

A person's authority can reach OpenBot three ways: their own sign-in in a browser, an API key a
script holds, or the token one of OpenBot's apps (Desktop, the CLI, the phone app) holds for them.
Every row records which (`credential_kind`: `session`, `api-key` or `app-token`) and which one
(`credential_id`: the key's id or the app's client id, never a secret). Whatever signs a request in
says so once, for the whole request, and every row written in it reads the same answer. A row written
outside any request (a routine, a sweep, a Bot's signed callback) has none. Activity shows "with an
API key" or "in OpenBot Desktop" after who started the row, and the export carries both columns.

The value travels inside the signed run assertion, beside `depth`, for the reason `depth` does: a hop
is one run on one pod handing to another run on another, and the process that knows a routine began
it is the one that claimed the routine, not the one writing the row. Anything holding the assertion
holds the answer, so a tool call, a hop offered or refused at the desk, a Bot stopping to ask its
person, and a stream that stalls all say the same thing without each being told separately. A Bot
cannot relabel its own run, because the assertion is signed by the deployment, and a kind this
deployment does not write is read as a person rather than kept.

Computer actions carry the initiator too. A run with no browser attached (a routine, a goal,
a group turn) is given the computer tools server-side, with the Bot and the person bound before the
model supplies any arguments, and the gateway writes that run's initiator on every decision.

### Taking the trail out

The Activity page's **Export CSV** downloads the current filter as
`GET /api/v2/organizations/{organizationId}/audit-events/export`: the same filtered query as the table, walked page by
page up to 5,000 rows and returned as RFC 4180 CSV with the redacted payload as one JSON column.
What is typed in **Search events** is one of those filters (`search`), asked of the server over the
whole trail, so the count, "No matches" and the file all answer the same search. It matches an
event's stored names and ids, the words the page says for its action, every text its payload holds
(an app, a tool, a page, a file, a command, a rule, a reason), its Bot's name, and the name or
address of the person it ran for. A server from before `search` (the `deployment` answer has no
`auditSearch`) is searched as before, in the rows already loaded.
The personal edition's **Outcome**, **Bot** and **Started by** buttons are filters too, asked of the
server the same way: `outcome` (how Activity draws the row: allowed, refused or did not happen, the
rule in `shared/audit-outcome.ts` that the server runs in SQL), `bot` with `noBot` for the Bot
button's "None", and `startedBy` (what Started by says started it, `startedByKindOf` in the same
file). Their menus list every value the filter can name, not only those loaded, and carry no counts.
A server from before them (no `auditFacets`) leaves them to the rows already loaded, as before.
An export that hits the cap holds the newest 5,000 and answers with `OpenBot-Export-Truncated`
(the row count), and the screen says so, so a reviewer narrows `from`/`to` or a filter instead of
citing a partial trail. A cell that starts with `=`, `+`, `-` or `@` is prefixed with `'`, so a
name or URL somebody chose opens in a spreadsheet as text, never as a formula. Every export is
itself recorded as `audit.exported`, with who took it, how many rows, and under which filter.

## Human control and secrets

Handovers are audited as control events:

- `computer.help_requested`
- `computer.control_taken`
- `computer.control_released`

While a person controls the browser, Bot actions are refused rather than queued. A run with no browser attached pauses instead, waiting on the handover.

The handover is also the designed fallback for a bot check a Bot cannot pass (a "Verify you are human" page, a CAPTCHA). OpenBot reduces how often that happens (headed Chromium, optional Web Bot Auth signatures, an optional residential proxy; see [Getting past bot checks](configuration.md#getting-past-bot-checks)) and never solves one on anyone's behalf: the Bot asks, the person solves it in the live screen, and hands back. A help request records the page it was made on, so a computer that restarted in between reopens that page rather than handing over a blank browser.

Secret entry is separate from chat content. The audit trail records that a secret was requested or supplied and the character count, not the secret value.

## Watching a Bot work

The Computer panel beside the conversation has two tabs. **Screen** is the live browser, proxied over a websocket (`/api/v2/organizations/{organizationId}/computers/{botId}/screen`) and gated on the same question as every other route about that Bot. **Terminal** is the Bot's one live shell on its computer: each command is typed into the same bash, so `cd` and the environment carry over, and its output streams as it runs. It is proxied the same way (`.../computers/{botId}/terminal`), and whoever may watch the screen may watch it. Both sockets are described in `api/asyncapi.yaml`. **Take control** gives a person its keyboard as it does the browser's. The Activity list is what the Bot did away from the browser: every command with its output and exit code, every file read, write and listing, newest first.

A command runs for up to 2 minutes unless the Bot passes a longer `timeout`, up to 10 minutes. A command that runs past its timeout is not stopped. It carries on in the background, and the Bot is told where its output goes: a log under `.background/` in its workspace, which the Bot reads with its file tool. The Bot can also start a command in the background on purpose (`run_in_background`), such as a dev server or a long build. A background command runs for 30 minutes, or for the time the Bot asks for, up to 2 hours. The Bot stops one by stopping everything on the terminal its answer names, so a list or a loop stops whole. The next command's answer says which background commands have ended. A command that opens by sleeping 2 seconds or more is refused, with the way to wait instead. In one step, the Bot's file reads and listings go to the computer together, and a read that fails stops nothing else. A command or browser action that fails stops the rest of the step, and each call after it is answered as not run. This works the same for every Bot, connected ones included.

Activity is read from the conversation's own tool results, so reopening the conversation shows it again, and it keeps no copy of its own. It is a window rather than a record; the record is the audit trail, which is server-side, survives restarts, and is what an investigation reads. A saved file contributes its path and size and never its contents, matching the write route, which declines to echo them because a Bot may be saving something it was told in confidence.

## Coworkers and channels

A coworker is a durable Bot profile:

- `agents` stores name, runtime identity and endpoint/key reference.
- `agent_profiles` stores title, role, owner, visibility, isolation, and deletion state.
- `agent_preferences` stores per-user roster state.

A channel is a conversation with one coworker and a CopilotKit Intelligence thread mapping. Starting a new channel creates a new thread.

A message with no named Bot goes to the person's default Bot: their own General Assistant (the one
OpenBot makes every member), or in the personal edition its everyday Bot (the Bot picked at setup,
else the Personal Assistant), whichever Bot they talked to last. A person with neither (they
deleted theirs, or the deployment makes nobody their own) gets the Bot they last talked to, else
their first own Bot, and only then the organization's (`newConversationBot` in the app,
`defaultRoutingProfile` on the server). No model picks it: the app decides before the conversation
is made, with no request. A skill picked with `/` that the default Bot lacks sends the message to
the first Bot in that order that has it, and skills no one Bot has together are refused with the
message kept. Naming a Bot is explicit: `@`, To:, a Bot's own page or
a link. `POST .../conversations/route` answers the same way for released apps that still ask it.

A group conversation holds several Bots. An Intelligence thread admits exactly one agent, so each Bot gets a thread of its own in the group (`group_bot_threads`), and what the people in it read is a shared transcript (`group_messages`) with every reply attributed to its speaker. A Bot that names a peer as `@Name` hands the conversation to it under the same grant, caps and audit rows as any other hop.

A shared conversation (`shared` on the conversation) holds people and one or more Bots that work
for the conversation, not for whoever asks. Each Bot has one thread there, shared by every member,
which belongs to the conversation in Intelligence rather than to a person; the person who asked a
turn stays its actor. A run there reaches nothing that belongs to one person (their connected
accounts, memory, saved logins, their own conversations), so every member reads every reply as it
is written. Only the Bots a message names with `@` answer, side by side, one turn per Bot at a time;
a message naming no Bot is for the people and no Bot answers it, as in Slack and Microsoft Teams,
unless its sender is the only person in it with one Bot, which then answers, as in a direct message. Only
the person who asked a turn can stop it, answer its question or decide its approval
(`CONVERSATION_ONLY_ASKER`); a wait says whom it is waiting on (`askedFor`). Shared conversations are
offered per person (`getDeployment.sharedConversations`), an admin can turn them off for the
organization (`/settings/shared-conversations`), and an app that does not name the
`shared-conversations` capability is never shown one. Adding people to a plain group or to a
conversation with one Bot makes a separate shared conversation (`startedFrom`); the source is left as it
is and none of it is copied.

Every member who has a shared conversation open sees it live. The conversation events socket sends
three frames there, only to a socket that reads `shared-conversations` and never with a `channelId`:
a Bot's turn changing state (`conversationTurn`), who has it open (`conversationPresence`) and who is
typing (`conversationTyping`). A turn frame reads the transcript again; while a line is running, the
app asks a join token for that Bot (`createConversationJoinToken` with `botId`) and follows that one
run on the gateway from its line's `runId` (`app/src/lib/live/run-stream.ts`), at most four at once.
The gateway replays a run from its start on every join, compacted, so after a drop the app joins
again with a new token and builds that connection's reply from nothing, drawing it once it has caught
up. A line it does not follow, or whose connection is down, grows by the transcript's 1.5-second
refresh, as before; after three joins in a row that hear nothing it stops asking. That token always
comes with OpenBot's own address for the socket, `/api/intelligence/client`, on every deployment and
whatever `INTELLIGENCE_GATEWAY_PROXY` says, so the server carries it: a person taken out of the
conversation is cut off mid-reply (closed with 4404, `CONVERSATION_NOT_FOUND`), and a token they
were handed before opens nothing. Presence is said on open and every 20 seconds and
dropped on close (`joinConversationPresence`, `leaveConversationPresence`), behind the same switch as
artifact presence; typing is said at most every 3 seconds and shown for 6.

Who may reach one is decided by membership: every channel route resolves the caller in
`channel_memberships` and refuses without a row. `channels.allowed_groups` is declared in the
tenant package and stored, and is not part of that decision. `users.groups` is written only by SCIM
provisioning (on when `SCIM_BEARER_TOKEN` is set), and per-group
capability switches and network policies read it; channel access does not. Treat
`allowed_groups` as a declaration, not as a control that is running.

See [coworkers.md](coworkers.md).

### Main chats, subthreads and conversations: what the apps decide

The server's operations say what the server does. What an app does around them is here:

- An app opens a Bot's main chat (`openMainConversation`) only where `getDeployment` says
  `mainConversations`.
- An app offers changing a conversation's Bot (`botId` on `updateConversation`) only where
  `getDeployment` says `conversationBotChange`, and archiving only where it says `personalOrder`.
- A call with a Bot runs in the person's app, so the app keeps them from handing a subthread back
  (`handBackConversation`) during one.
- When the outcome of a conversation's first message is unknown (the connection dropped), the app
  reads the conversation's messages for its own message id before it discards anything, and sends
  `discardFailedStart` on `deleteConversation` only when the message isn't there.

## Routines

A routine is a standing instruction, created from the Routines page's form or by asking a Bot in a
conversation, that fires on a schedule, runs as the person who created it, and posts the Bot's reply
into its conversation.

The sweep that notices a routine is due sits beside the computer culler on one shared mechanism: both
write to `work_items`, one PostgreSQL table claimed with `select ... for update skip locked`, leases
timed on the database's own clock, and an attempt cap. The server runs both itself, with no worker
beside it. Only one replica looks for what is due, the one holding a PostgreSQL advisory lock, and
another takes over when it stops; a replica that only believed it led cannot fire the same routine or
suspend the same computer twice, because the queue lets exactly one claim each row. Any replica
claims and runs the routine turns. See [routines.md](routines.md).

## Components

Components are frontend tools a Bot can call instead of answering only in prose.

Sources:

- compiled React components in `app/src/components/gallery/`;
- sandboxed components authored and published from `/admin/components/new`.

Governance:

- compiled components are published when first seen by the app catalogue sync;
- sandboxed components are saved as drafts and become usable only after publish;
- every call asks the server whether the component exists, is published, and is not withheld from the Bot;
- component data functions require a separate per-component grant.

The shipped component data functions read the audit trail: `botActivity` and `recentRefusals`.

## One Bot handing work to another

A Bot can address another Bot, and the addressed one answers for itself rather than the first
relaying text on its behalf.

`message_bot` is offered beside a Bot's granted tools, so which Bots may reach which is an ordinary
grant: `plugin_grants` with a `bot` kind. A Bot granted nobody is offered nothing.

What it takes is typed. The asking model names the task, anything that bounds it and what a good
answer looks like, rather than writing a paragraph. Free text is the commonest way a handoff goes
quietly wrong: the receiving Bot infers the intent, guesses the constraints, and when it guesses
wrong it does not fail, it answers something else confidently.

Four things are decided by the deployment and never by the model:

- **Who is being addressed**, resolved against the roster the asking person may see. A Bot must not
  reach a Bot its person cannot, or this is a way around agent visibility. A Bot that does not exist
  and one that is not theirs to see are refused in the same words, so this cannot enumerate the
  roster.
- **Where the answer lands**, from the signed run assertion. Otherwise a Bot could drop a turn into a
  conversation it was never part of.
- **Who is asking**, stamped from the row this deployment wrote. A Bot able to write its own
  attribution could claim to be another one.
- **How deep the chain is**, also from the assertion, which is what stops A asking B asking C asking
  A for ever.

The second Bot runs as the same person, with its own role and its own grants, so it sees what that
person may see and no more.

**The answer lands in the conversation that asked, under the answering Bot's name.** An Intelligence
thread is owned by exactly one agent, so the second Bot cannot run in the first Bot's thread. It runs
in a scratch thread of its own that no channel shows, and its words then come home as a second hop:
the deployment writes them, word for word, into the asking conversation as a message whose id names
the Bot that said them (`bot-answer:<bot>:<run>`), and the transcript draws that message under the
answering Bot's face and name. No model runs for that second hop, and the asking Bot does not say the
answer over in its own voice.

The addressed Bot is told which Bot it is and who asked, and reads the asking conversation as context
set out inside the ask, each turn attributed to whoever said it. It is never handed that conversation
as turns of its own: every word in it was said to the asking Bot, and read as its own, a person's
"ask Knowledge, do not answer it yourself" tells Knowledge not to answer.

**A hop that fails for good is said out loud.** When one runs out of attempts, the asking Bot is sent
back into the conversation the person is watching to say plainly that nothing came back. Otherwise a
question handed on and never answered is indistinguishable from a slow one, and the conversation just
stops.

**A hop is claimed work, not a callback.** It is a row on the same queue the idle-computer culler
uses: the Bot being addressed is very unlikely to be on the pod that addressed it, and a hop held in
memory is lost the moment either is rescheduled. Every replica sweeps for hops and the queue decides
which gets which. The lease is renewed for as long as the run takes, because a run is minutes and a
lapsed lease hands the same hop to a second replica.

`BOT_HANDOFF_MAX_DEPTH` and `BOT_HANDOFF_MAX_PER_RUN` are the ceilings, and both refuse rather than
truncate. They are not polish: a hop is a whole agent turn at the other end, several Bots asked in one
turn cost several full runs, and where each Bot has its own computer a fan-out wakes a machine per
Bot. `BOT_HANDOFF_MAX_DEPTH=0` switches the capability off, and then no Bot is offered the tool and
the delivery loop does not run.

Every outcome is in the audit trail: offered, refused with which cap or missing grant stopped it,
delivered, failed, and retried. The refused row is the one that matters most, because a hop that
happened is visible in the transcript and one that was refused is invisible everywhere else.

### Asking a person

`ask_person` sits beside `message_bot` and competes with it for the same decision. A Bot that needs
judgement it does not have should stop and ask rather than guess or hand the question sideways to a
Bot that cannot settle it either; a model with no named way to stop takes one of the two it has.

It is offered to every run this deployment builds, whether or not that Bot has been granted anybody.
Reaching a second Bot spends a model call, may wake a computer and can fan out; asking the person
already in the conversation costs nothing and cannot be aimed anywhere they cannot see. A deployment
able to switch off the safe exit and keep the expensive one would be backwards.

A Bot at its own endpoint runs its own loop. A call it makes back to `message_bot` or `ask_person`
through the signed callback route is dispatched the same way as one from a Bot running here. Being
handed work is not the same as being able to hand it on, so the target of a grant may live at
its own endpoint.

The asking side works the same way. The grant check a hop goes through counts a
grant whatever the asking Bot's type, so a Bot at its own endpoint hands work on through the signed
callback, the same grant check, caps and audit rows as a built-in one, to a built-in Bot or to another
Bot at its own endpoint.

A coworker created through the UI with an endpoint is a remote one. Created without one, it runs at
the managed Bot's endpoint when the deployment has one, and otherwise runs here as a built-in Bot on
its role description.

Who "a person" is, is a seam. This template answers the person in the conversation, which is the only
answer a template can give honestly; a company has an on-call rota or a duty desk, and that is a
route the deployment hands in rather than a channel post written into the tool. `agent.escalated`
records the question and why it needed a person; `agent.escalation_failed` records one that reached
nobody, which is the row worth finding later.

## MCP and skills

MCP servers and skills share the plugin grant table, but they have different ownership rules.

- MCP tools are admin-governed because they can reach external systems with stored credentials. An administrator adds and switches on every app. A Bot's owner may give an app to a Bot they own only where an administrator opened that app to owners (`mcp_servers.owner_grants`) and the `ownerApps` capability allows it, and such a grant always uses the asking person's own account.
- Skills are reusable instructions. A person can create personal skills and attach them only to Bots they own. Administrators create deployment skills.

The curated MCP catalogue contains the public-web research providers Parallel, Exa and Firecrawl (see [web-research.md](web-research.md)), Google Drive, Notion, and the built-in Routines and OpenBot settings servers. Custom MCP servers must pass URL checks; unknown tools and custom-server tools are treated as writes unless positively classified as reads.

A catalogue entry says whose credential a Bot reaches it with, which is a different question from whether it is reachable at all. A deployment-wide token answers the same for everybody; Google Drive and Notion are both `user-oauth`, so a Bot reaches them as the person asking and sees only what that person can see. An administrator enabling the connector and a person connecting their own account are two decisions, and neither can be made for the other. See [Google Drive](plugins/google-drive.md) and [Notion](plugins/notion.md).

Every MCP call checks the grant first, then evaluates the same action policy engine with MCP context, then audits the result.

Whether a person can use an app through a Bot is answered once, on the server, from those same facts (the app's row, the Bot's grants, the person's own connection, a Shared app's team account) as one of eight states: `ready`, `not_connected`, `reconnect`, `shared_not_connected`, `shared_not_approved`, `disabled`, `not_granted` or `owner_grantable`. `shared_not_connected`, `disabled` and `not_granted` are an administrator's to fix, so a person can file a request (`app_access_requests`) for exactly what the state is missing; under `shared_not_approved` the shared-use gate files the administrator's request itself, and `owner_grantable` is the Bot owner's to do. Approving a filed request performs it (switching the app on, or granting it to the Bot) through the same code paths the admin screens use. See [Composio](plugins/composio.md#what-a-connector-is-for-one-person-on-one-bot).

### Writing a skill in a conversation

Any Bot can make a Bot or write a skill for the person asking, whatever skills it holds and wherever it is talked to: OpenBot settings' `create_bot` and `write_skill`, which every Bot holds and loads when the screen guide (`how_do_i`) or its tool search names them, the same for a Bot a person connects over AG-UI. They act as the person through the operations the New Bot sheet and the Skills page use, ask on a card first, and never run in a routine or anything else nobody started by asking. The browser tools below are an interview on top of them, for a Bot holding the creator skills.

A skill can be written from the composer as well as from `/skills`. The deployment ships a skill called `skill-creator` whose instruction is how to interview somebody about the skill they want; a Bot holding it is also offered four tools the app registers — `list_skills`, `read_skill`, `list_skill_tools`, and `save_skill`, which suspends the run on a card showing the command, the title and the whole instruction. Nothing is written until the person presses the button.

The grant is the gate. Those four tools are offered only while the Bot holds `skill-creator`, because four extra tools on every run costs the narrowing above what it exists to buy, and a Bot for looking up transactions has no business drafting skills.

They run in the browser as the signed-in person, through the same `replaceSkill` (`PUT /api/v2/organizations/{organizationId}/skills/{skillId}`) the Skills page uses, so the ownership rules and the audit row are the endpoint's rather than a second copy of them: a person's own slug, an administrator's for the deployment, and a refusal naming the slug otherwise. Written server-side, the tool would have to carry an actor into runs that do not have one (a routine, a Slack thread, a schedule), and the first way that goes wrong is a skill written under the wrong name. Nothing is lost by the restriction, because authoring is an interview and there is nobody to interview where there is no browser.
A saved skill is on no Bot yet. Granting it is the remaining step, and it stays on the Skills page, where a skill somebody wrote can go only on Bots they own.

### Which tools a run is offered

A model picks the right tool reliably out of about ten, and unreliably out of thirty. A deployment that connects two vendors passes that point on its first afternoon, so a Bot holding more than a handful of tools is offered, per run, only the tools of the skills that match the message.

Skills come from two places: a person writes one, or the tenant package ships one in `skills.yaml`. Package skills are seeded on boot as deployment skills, carrying the tool refs they need, which is what lets narrowing work on a fresh clone instead of waiting for somebody to map tools to skills by hand. A slug a person already took stays theirs and the package loses that skill rather than the deployment refusing to start.

A skill declares the tools it needs (`skill_tools`). Before the run starts, the deployment asks its own model which skills the message needs, and the Bot is built with those skills' tools plus every granted tool no skill claims. A declaration grants nothing: the offer is always intersected with what the Bot was already granted, so writing a skill can never hand anybody a tool.

This narrows the offer. It is not a boundary, and it never substitutes for one. The grant, the policy and the audit row decide what may happen; this decides only what the model can see. Every way it can fail — no skills declared, a model that cannot answer, a message that matches nothing, twelve tools or fewer — leaves the whole catalogue offered, because a narrowing that failed closed would remove capability an administrator granted, silently. `mcp.tools_discovered` records what was offered, out of how much, and why.

### Holding more tools than one request carries

Offered is not always sent. One app approval can grant a Bot hundreds of tools (Shopify brought 239), and every tool sent on every step costs context and worsens the model's choice; Chat Completions refuses a request with more than 128, and the Responses API caps the compiled size of the strict schemas in one request. So past fifty tools, an app's offered tools wait behind one ordinary tool, `search_tools`, unless a chosen skill asked for them or they find sources on the web. OpenBot's own most-used tools (the search, the plan, the guides, the clock, reading a web page, loading a skill, asking the person, making an artifact, the computer's shell and files, the browser and the cards) stay in front of the model on every step; the rest of its own are named in the Bot's instructions and load by name, as Claude Code's deferred tools do.

The model searches in a few words, and the tools a search names are sent from its next step on, under their real names, for the next few turns. Which tools those are is read back from the search answers in the conversation itself, so nothing is held between steps or on any one replica. The runtime fixes a run's tools when it starts, so this is done by wrapping the model: every step passes through it, and it decides which tool definitions go up.

Like narrowing, this is not a boundary. Every granted tool stays registered with the runtime and executes through the plugin store's `callTool`, so a waiting tool is checked, evaluated and audited exactly as a shown one is, and a search ranks only what the Bot was granted. A run whose model calls go through OpenBot's model gateway, or whose Bot loads deferred tools itself (`openbot.deferredTools`), is sent its tools the way Claude Code sends its own: the tools it needs on every step whole, one small deferred placeholder from the first step, and every other tool by name only, in the Bot's instructions. OpenBot's `search_tools` finds them on every route. A tool a search loads joins the end of the tool list from the next step on, marked deferred, and stays for the rest of the conversation, so the start of every request stays the same and the provider's cache holds. A Bot that declares nothing gets the mark (`x-openbot-deferred`) in each deferred tool's own JSON Schema; the engine hands the schema to its model unread, and the gateway turns the mark into the route's own form: Anthropic's `defer_loading` with the search's answer as a `tool_reference`, OpenAI's `additional_tools` item after the answer, or, on a route with neither, the tool called through `call_found_tool`. A call by name to a tool not loaded yet runs when its arguments fit, and is told the tool's parameters and how to load it when they don't. The provider's own tool search (`tools.search_tool` in `shared/model-call-policy.json`) is kept only for a conversation that already used it, because it needs every waiting tool sent whole on every step.

Before the model call, a run is counted, without what waits. A run that would still send more than Chat Completions accepts, or more than search allows, is refused with a sentence, and the audit trail records `agent.tool_limit_refused`.

## Personal memory

A person's memory is kept in CopilotKit Intelligence when the deployment is entitled to Intelligence
memory (`features.memory` in its runtime entitlement), and in OpenBot's own tables when it is not.
The personal edition has no memory at all: OpenBot Desktop's local Intelligence is licensed without
it, so there memory has no screens, routes, tools or sources. Everything below is the team edition.

- **Intelligence holds the content and does the recall.** Every memory the person has accepted is
  mirrored there: one they wrote, a Bot-formed or imported one once they confirm it. Editing a memory
  supersedes its Intelligence copy; pausing or forgetting it retires it, because Intelligence has no
  field for "paused". Recall for a search is ranked by Intelligence.
- **OpenBot keeps what Intelligence has no field for.** Intelligence stores only content, kind and
  scope, so the OpenBot row stays the record of where a memory came from, its review state, which Bot
  formed it and which source imported it. Those decide which Bot may see a memory, and they are applied
  to everything Intelligence returns before a Bot sees it: a Bot-formed memory still reaches only the
  Bot that formed it, while it holds the source app.
- **Only what the person reviewed reaches a Bot.** A memory a Bot formed, or one a memory source read
  in from a connected app, waits for the person and is in no Bot's turn and no recall until they
  confirm it, however recent it is. A Bot's "remember this" is the person's own only when their
  message in that run, asked for from a conversation, asked for it in words that carry the fact;
  anything else is saved for review, and the conversation draws a card to confirm it or turn it
  down with one press. The same holds for a Bot connected over AG-UI that calls OpenBot's memory
  tools. Every change to a person's memory, and every confirm and decline, is on the audit trail
  (`memory.*`), never with the memory's words.
- **What a memory source can read.** A source reads one of a Bot's apps every 15 minutes. It is
  picked from the kinds of records a person keeps in that app (emails, a channel's messages, the
  issues assigned to them, a database's rows), never from the app's raw actions: each is offered
  under its app with a readable name and a line saying what it brings in, written by hand for the
  apps people connect most and found by a rule for the rest. An app's settings, accounts, diagnostics and build machinery, and web research
  apps, offer none. The Memory page's Add source and a Bot's own `get_my_memories` and
  `manage_memory` offer the same list, so any Bot, a connected AG-UI one included, can explain a
  source and add one, with the channel, repository or search it needs. A Bot pauses or resumes a
  source with `manage_memory`'s `pause_source` and `resume_source`, the Memory page's switch: paused,
  it reads nothing new and what it already read in stays. Each shows its card, and runs from a
  routine too.
- **Only the person's own memories.** Every call names the person and asks for `user` scope with no
  project access, and project-scoped results are dropped, so one person's Bot never sees another
  person's memory.
- **Memories formed elsewhere.** A memory Intelligence holds for the person that no OpenBot row
  describes (another app on the same project, or Intelligence itself) appears in their Memory page as
  "Kept in Intelligence" and is recalled as their own. It can be edited or forgotten there, not paused.
- **Without Intelligence memory** (not entitled, a lapsed license, an outage), OpenBot reads and writes
  its tables exactly as before and nothing fails. Writes made meanwhile are mirrored by the memory sweep
  once Intelligence memory is available again; the first passes after a deployment becomes entitled are
  the backfill of everything it already holds.

## Tenant package and knowledge

`TENANT_PACKAGE_DIR` points at the tenant package. The default is `../examples/fintech`.

Required package files:

- `brand.yaml`
- `agents.yaml`
- `channels.yaml`
- `model.yaml`
- `knowledge.yaml`

Optional: `skills.yaml`, `theme.css`, and an `agents/` directory holding a coworker per file, read
alongside `agents.yaml`. See [configuration.md](configuration.md#agents).

The server validates the package at startup. Channel agent IDs must match declared agents. `knowledge.yaml` accepts Google Drive and Microsoft OneDrive declarations and is validated, but nothing reads it yet; see [configuration.md](configuration.md#knowledgeyaml).

Connector credentials are stored through the credential vault and referenced by id, not stored inline in YAML.

## Security boundaries

- Server routes enforce auth and roles; admin pages are backed by server-side administrator checks.
- Sign-in is Google, Microsoft, Okta or Apple from the environment, or a host app's embedded sign-in (`OPENBOT_EMBED_ISSUER`, see [configuration.md](configuration.md#embedded-sign-in)), plus SAML and OpenID Connect providers registered at runtime and routed by email domain. One resolver answers both questions a run asks about a person, whose threads these are and which Bots they may run, so the two can never disagree.
- `INITIAL_ADMIN_EMAILS` is a floor: an address it names is made an administrator at every sign-in and cannot be demoted from the People screen. Everybody else's role is decided there, and every change writes an audit row.
- Registering, changing or removing an identity provider is administrator-only. Better Auth's SSO plugin guards those routes with a session alone, which would let any signed-in person register a provider for a domain.
- A registered identity provider belongs to the deployment, not to whoever registered it. Better Auth scopes its own listing and removal to the registering user and cascades the row from that user, so two administrators see two different deployments and deleting the one who set sign-in up deletes the company's sign-in. Reads and removals go through OpenBot's own administrator-only routes against the whole table.
- A provider's client secret and SAML signing material are encrypted at rest with `KEY_ENCRYPTION_KEY`, through a wrapper on the Better Auth storage adapter, since the plugin stores them as plaintext JSON. OAuth access and refresh tokens use Better Auth's own encryption, keyed on `BETTER_AUTH_SECRET`.
- Signing in, being refused, and being granted the administrator role by configuration each write an audit row. They are the only record that somebody who can edit `INITIAL_ADMIN_EMAILS` promoted themselves, and the only evidence a revoked person was ever here, since revoking them deletes their sessions.
- Where the deployment keeps one organization, removing somebody deletes their sessions and denies their address, because deleting the user row alone is not removal: the next sign-in through the provider recreates it. Where it may hold several, removing somebody ends their membership of that organization only: their sessions and address stay, for any other organization they belong to.
- With `SCIM_BEARER_TOKEN` set, a directory provisions people over SCIM 2.0. A provisioned person still signs in through the company's SSO. Where the deployment keeps one organization, deactivating or deleting them in the directory ends their sessions, denies their address, retires every connector credential they granted, and stops their Bots' computers. Where it may hold several, this instead removes them from the directory's organization only, unless they own it: their sessions and address stay, for any other organization they belong to.
- With no identity provider configured, the deployment refuses to start unless `OPENBOT_SINGLE_USER=true` says every request may be one fixed administrator. That flag is the only thing that permits it; `NODE_ENV` does not. The flag alone is not enough on a public address: if `OPENBOT_PUBLIC_URL`, `OPENBOT_APP_URL` or any `TRUSTED_ORIGINS` entry resolves to an address the public internet routes to, the deployment refuses to start anyway, because no sign-in there means every visitor is the administrator. Loopback is silent, and a private address (a home LAN, a Tailnet, a VPN, a `.local` name) is allowed with a warning naming it, since that is the deployment the flag exists for.
- `KEY_ENCRYPTION_KEY` must be a base64-encoded 32-byte value. The example key is refused with `NODE_ENV=production`. A vault read or decryption fault stops an OAuth client lookup without registering a replacement, so a misconfigured replica cannot replace a client still usable by the others. Connect records `mcp.oauth_client_read_failed` with the authenticated person and server before returning a safe 503; raw vault errors and causes are neither retained nor included in the audit payload.
- Credential plaintext is encrypted at rest, never returned by APIs, and redacted from audit events.
- Browser navigation allows `http` and `https`; cloud metadata addresses are refused under every configuration.
- `POST /api/model-provider/v1/chat/completions` and `GET /api/model-provider/v1/models` exist only when `OPENBOT_MODEL_OAUTH_FILE` names a model credential file, which the desktop app sets and nothing else does. It answers a Chat Completions request using a stored xAI or Cloudflare OAuth grant. A stored Google grant is refused: Gemini takes an API key only. It does not use the session guard: the caller presents a separate local bearer taken from that file and compared in constant time, and the provider's own refresh token never leaves the server. The credential file is refused unless it is a regular file under 64KB with no group or other permission bits, and the upstream host, path and headers are fixed so a caller cannot redirect the request.
- `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true` is for local development only, and a deployment running with `NODE_ENV=production` refuses to start while it is set.
- Computer tokens and supervisor tokens must be long random values outside local development.
