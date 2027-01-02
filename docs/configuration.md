# Configuration

OpenBot is configured with environment variables and a tenant package. The API server validates both at startup.

## Environment setup

```sh
cp .env.example .env
```

Fill the required values, then run:

```sh
bash scripts/start.sh
```

## Required API server variables

| Variable                      | Meaning                                                                                               |
| ----------------------------- | ----------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                | PostgreSQL connection string.                                                                         |
| `KEY_ENCRYPTION_KEY`          | Base64-encoded 32-byte key for encrypted stored credentials. Generate with `openssl rand -base64 32`. |
| `INTELLIGENCE_API_URL`        | CopilotKit Intelligence API URL.                                                                      |
| `INTELLIGENCE_GATEWAY_WS_URL` | CopilotKit Intelligence realtime gateway URL.                                                         |
| `CPK_INTELLIGENCE_API_KEY` | Runtime key written by the CopilotKit CLI. Preferred when non-empty. |
| `INTELLIGENCE_API_KEY` | Legacy runtime key; used when `CPK_INTELLIGENCE_API_KEY` is empty or absent. |

All five above stop server startup if missing. The three `INTELLIGENCE_` values are additionally
checked as a set, so a partial set is refused as a misconfiguration rather than treated as
unconfigured.

**One address.** The browser opens the Intelligence gateway's socket itself, at the address the
server gives it, and an Intelligence that runs beside OpenBot is reached at OpenBot's own address,
never at a second host or port. Two variables say how; set one of them, not both.

- `INTELLIGENCE_GATEWAY_PROXY=on` has the server carry the socket itself, at
  `/api/intelligence/client` on its own address. This is the install on one machine: Compose turns
  it on for an Intelligence on this machine, which is OpenBot Desktop, and the Helm chart does for a
  release reached with no Ingress or HTTPRoute, as over `kubectl port-forward`. From a checkout,
  `scripts/start.sh` turns it on only when `OPENBOT_PUBLIC_URL` is set: the OpenBot Recorder needs
  the socket as a whole address, and with the server in a container there is none to write without
  a public URL. Without one a checkout keeps the gateway's own port for the browser, as before. The
  socket needs a signed-in session, and the gateway still checks the join token on it. `off` or
  unset is off, and any other value refuses to start. Whatever it says, the server always carries a
  shared conversation's socket at that address, so a person taken out of the conversation is cut
  off mid-reply on every deployment; a person's own conversations follow this setting.
- `INTELLIGENCE_BROWSER_GATEWAY_WS_URL` names where the browser reaches the gateway when the server
  does not carry it: a path on OpenBot's own address, such as `/client`, where whatever is in front
  of OpenBot sends that path straight to the gateway (the Helm chart's Ingress or HTTPRoute does,
  for an Intelligence in the same cluster), or a whole `ws://` or `wss://` address.

With neither, the browser is given `INTELLIGENCE_GATEWAY_WS_URL`, which is right for managed
Intelligence and any other that has a public address of its own.

Where the address is a path and `OPENBOT_PUBLIC_URL` is set, clients are given it whole, on that
URL. With no `OPENBOT_PUBLIC_URL`, the page is told the path and resolves it against itself. The
OpenBot Recorder is not on the page, so its capture pass names the socket on the address the
Recorder reached OpenBot at, and only where that is this machine's loopback, as over
`kubectl port-forward`. A Recorder that reaches OpenBot any other way needs `OPENBOT_PUBLIC_URL`.

The server starts only with a CopilotKit license or an Intelligence project key, and it checks that
before anything else loads. With `COPILOTKIT_LICENSE_TOKEN` set, the license is verified offline
against CopilotKit's public keys: one that is not valid, or has expired, refuses to start and never
falls back to the key, and a demo license (`local_evaluation`) is accepted only inside the local
cluster the CopilotKit CLI makes. A connected OpenBot starts on the newest renewal it was given of that
same license ([deployment.md](deployment.md)). With it unset, the project key is the entitlement: the server asks
the Intelligence at `INTELLIGENCE_API_URL` whether it accepts the key, and refuses to start when it
does not, when that address never answers, or when there is neither a license nor a key. Each
refusal is one sentence naming the variable to fix.

The server then checks that the Intelligence has every operation OpenBot calls (threads, their
messages, locks and connections, memory and the entitlement read). One that is missing any refuses
the start, naming what is missing and the oldest Intelligence known to have them all
(`0.16.0-rc.12`). Both checks ask again for up to ten minutes while Intelligence is still starting,
with one `licence-gate-waiting` or `intelligence-compatibility-waiting` line.

`COPILOTKIT_LICENSE_TOKEN` is optional on managed Intelligence, which issues no license token. A
self-hosted Intelligence that has one sets this and has it forwarded to the runtime. That
Intelligence needs the same license on its own deployment as well, or it refuses memory and the
other licensed features while conversations carry on. OpenBot asks Intelligence at boot and logs
`intelligence-entitlement-not-ready`, naming the fix, when the answer is not ready. An
Intelligence still starting, as one installed beside OpenBot is while its migrations run, is asked
again for up to ten minutes, with one `intelligence-entitlement-waiting` line; only one still not
answering then is logged as `intelligence-entitlement-unreadable`. A refused key is logged at once.

`MANAGED_AGENT_AG_UI_URL` names the Bot in the box: the default endpoint for coworkers created in
the product. It needs `MANAGED_AGENT_TOKEN` beside it, or the server refuses to start. Unset, the
server starts without a managed Bot, the shipped Risk Analyst coworker is omitted, and a coworker
created without its own endpoint runs in the server as a built-in Bot on its role description. A
leftover token with no URL is ignored. The
one-container image has no Bot process, so leave the URL unset there. `scripts/start.sh` points it
at the LangGraph harness, `agent-langgraph-agui`, on a laptop.

`LANGGRAPH_TS_AG_UI_URL` is where the server finds the TypeScript LangGraph engine,
`agent-langgraph-ts`, which new Bots run on. It is called with `MANAGED_AGENT_TOKEN`, like the managed
Bot, and the server refuses to start with the URL set and no token. It reaches the model through the server's model gateway with `MODEL_GATEWAY_TOKEN` where one
is set. The engine is required for new Bots: a server that cannot find it refuses them, with a
sentence telling the person to ask an admin, and logs why. It does not run them on its built-in
agent instead. The server looks in this order: `LANGGRAPH_TS_AG_UI_URL`; then the picked harness,
when it is that engine (OpenBot Desktop's); then, only where no harness was picked in setup,
`LANGGRAPH_TS_COMPOSE_AG_UI_URL`, which `docker-compose.yml` always sets to its own
`agent-langgraph-ts` service. A plan is a way to reach the model, not an engine of its own: on a
ChatGPT plan, new Bots run on this engine and their model calls go through the server's model
gateway, which reads OpenBot Desktop's Sign in with ChatGPT record (`OPENBOT_CHATGPT_SIGN_IN_FILE`),
or the plan's token store set where OpenBot runs (`CHATGPT_AUTH_FILE`), and calls the plan itself; on a
Claude plan, new Bots run on this engine too, and their model calls go through the same gateway,
which reads the Claude plan sign-in OpenBot Desktop hands it (`OPENBOT_CLAUDE_SIGN_IN_FILE`, a file
only the person can read, written at every Start and when somebody signs in, and emptied off the
plan) or the plan's token set where OpenBot runs (`CLAUDE_CODE_OAUTH_TOKEN`), and calls Claude on the
plan. So Compose and
`scripts/start.sh` run the engine and wire it in every edition, the personal edition included, and
OpenBot Desktop needs neither setting. The one-container image runs the engine itself, beside the
server on the container's loopback, and wires it in with nothing set (see
[deployment.md](deployment.md)); `EMBEDDED_ENGINE=off` turns that off, for an image pointed at an
engine that runs elsewhere through this address.

Asked to stop, the engine finishes the runs it is in the middle of, as the server does: it keeps
serving for `SHUTDOWN_KEEP_SERVING_SECONDS` (0 unless set) while a load balancer stops sending it
new runs, then stops taking connections and lets the runs under way finish for at most
`SHUTDOWN_DRAIN_SECONDS` (6 unless set, so it fits inside the ten seconds `docker stop` gives). A
connection it has already taken that hasn't sent its run yet has up to five of those seconds to send
it, and the run is answered. A run still going when the time is up is cut, and the server carries it
on from where it was. The Helm chart sets both, and a termination grace period that covers them.

`OPENBOT_DEFAULT_BOT_ENGINE=built-in` puts every Bot back on the server's built-in agent, for a
deployment that does not run the engine.

That engine speaks plain AG-UI, as a Bot somebody connects does. Its instructions are the run's
system messages, and every OpenBot tool it calls ends its run with the call unanswered, for the
server to answer and carry on, so it reads neither `AGENT_TOOL_TOKEN` nor `OPENBOT_TOOL_URL`. The
OpenBot extensions it reads and declares are the ones any connected Bot can use, listed in
[Everything OpenBot sends and reads](agent-frameworks.md#everything-openbot-sends-and-reads). Only
the model for the run is its own, in `forwardedProps` (`openbotModel`, `openbotModelRoute`,
`openbotOrganization`, `openbotUnattended`), which an agent that brings its own model ignores and a
Bot somebody else runs is never sent. `openbotModelRoute.policy` names the provider row (in `shared/model-call-policy.json`)
the gateway sends the run's calls on, since the gateway's address doesn't say which provider is
behind it: on xAI's row the engine calls the Responses API, stateless, as xAI asks.

## General variables

| Variable             | Default                            | Meaning                                                             |
| -------------------- | ---------------------------------- | ------------------------------------------------------------------- |
| `PORT`               | `3001`                             | API server port. `SERVER_PORT` names the same port; set either, or both to the same value, or the server refuses to start. |
| `OPENBOT_EDITION`    | `team`                             | `personal` runs OpenBot for one person with no sign-in and one computer, who is its admin. See [personal-edition.md](personal-edition.md). Any value other than `team` or `personal` refuses to start. `personal` also refuses to start with a sign-in provider or `OPENBOT_ORGANIZATION_AUTH_URL` configured, without `OPENBOT_SINGLE_USER=true`, or without one shared computer (`AGENT_COMPUTER_URL`, with no `COMPUTER_SUPERVISOR_URL` or `COMPUTER_SANDBOX_NAMESPACE`). |
| `NODE_ENV`           | unset                              | `production` refuses the example `KEY_ENCRYPTION_KEY` and `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS=true`. It does not decide whether sign-in is required; see `OPENBOT_SINGLE_USER`. |
| `TENANT_PACKAGE_DIR` | `../examples/fintech`              | Tenant package directory, resolved from the server's working directory (`/app/server` in its image). |
| `DEPLOYMENT_ID`      | the tenant package's id            | Names this deployment inside a shared Intelligence project, and prefixes the identity a Shared app's account is held under at the vendor. That identity is fixed when the app is made Shared, so changing this later does not move it. |
| `OPENAI_API_KEY`     | unset                              | Default model key for built-in agents and the managed Bot.          |
| `OPENAI_BASE_URL`    | unset                              | OpenAI-compatible endpoint that key is spent against. See below.    |
| `COPILOTKIT_OPENAI_API` | unset                          | Which OpenAI API the built-in Bots call behind an `OPENAI_BASE_URL` that is not OpenAI or Azure: `responses` or `chat`. Unset, the model decides. See [OpenAI-compatible endpoints](#openai-compatible-endpoints). |
| `ROUTER_MODEL`       | `claude-haiku-5-5` / `gpt-6-luna`  | Light model for OpenBot's own short checks, such as reading an app's event for a proactive check. It defaults to a light model on the deployment's provider and falls back to the Bots' model when that one is refused. Behind `OPENAI_BASE_URL` or `ANTHROPIC_BASE_URL` it defaults to the Bots' model, since the endpoint's catalogue is unknown. No model picks which Bot a message goes to: a message with no @ goes to the person's default Bot. |
| `BOT_PROVIDER`       | `openai`                           | Provider the managed Bot (`agent-langgraph-agui`) and the picked harness run on: `openai`, `anthropic`, or `google`. The other Python Bots read it too. The API server reads it for the built-in Bots as well: `anthropic`, `openai` or an empty value (read as `openai`) moves them off the tenant package's `model.yaml` provider, and `google` or an absent variable leaves them on it. |
| `ANTHROPIC_API_KEY`  | unset                              | Anthropic key when `BOT_PROVIDER=anthropic`.                        |
| `ANTHROPIC_BASE_URL` | unset                              | Anthropic-compatible endpoint that key is spent against.            |
| `GOOGLE_API_KEY`     | unset                              | Google key when `BOT_PROVIDER=google`.                              |
| `GOOGLE_GENERATIVE_AI_BASE_URL` | unset                   | Google-compatible endpoint that key is spent against.               |
| `CLAUDE_CODE_OAUTH_TOKEN`, `CHATGPT_AUTH_FILE` | unset    | A model plan sign-in in place of a key: the Anthropic token from `claude setup-token`, or the token store a signed-in ChatGPT plan writes (LangChain's ChatGPT sign-in). Set one, not both. The server holds the plan itself and serves it to every Bot through its model gateway, the same way it serves OpenBot Desktop's sign-in: a Claude plan on its token; a ChatGPT plan by reading the store, renewing its token in place under the store's own lock file (`chatgpt-auth.json.lock`, the one the LangGraph harness takes too), and calling the plan. `CHATGPT_AUTH_FILE` names the store inside the LangGraph harness's container (`/root/.langchain/chatgpt-auth.json`), and the server reads the file of the same name in `OPENBOT_CHATGPT_AUTH_DIR`: Compose mounts the same `.langchain` folder there, at `/openbot-chatgpt`. The store must be readable by the server's user and by nobody else (mode `0600`), so on Linux run the server as the store's owner (`OPENBOT_SERVER_USER` in Compose, which is `1001:1001` unless set; a store the LangGraph harness wrote is root's). Where the server can't use the store (a Compose file from before it mounted `.langchain`, a store it can't read, or one others can read), the plan keeps running through the LangGraph harness, as it did before, at `CHATGPT_PLAN_HARNESS_URL` (and `CHATGPT_PLAN_HARNESS_TOKEN`, which defaults to `MANAGED_AGENT_TOKEN`), and the server's log says once why and what to change (`chatgpt-plan-file-not-served`). OpenBot Desktop signs in to a ChatGPT plan with OpenAI's Sign in with ChatGPT and runs no harness for it: it names that sign-in's credential record in `OPENBOT_CHATGPT_SIGN_IN_FILE` (`.langchain/chatgpt-auth.json`, which Compose mounts into the server as its folder), and the server reads it the same way. OpenBot Desktop runs no harness for a Claude plan either, and never puts the plan's token in `CLAUDE_CODE_OAUTH_TOKEN`: it hands the server the plan's sign-in in `OPENBOT_CLAUDE_SIGN_IN_FILE` (`.openbot/claude-plan-sign-in.json`, readable by the person alone, in the folder Compose mounts into the server), and the server reads it on every model call and calls Claude on the plan through its model gateway, for every Bot on OpenBot's own engine. The server refuses to start with both set. OpenBot Desktop writes these itself; see below. A plan is one person's sign-in, so on a team OpenBot it can't run Bots for everyone: see [A plan is one person's sign-in](#a-plan-is-one-persons-sign-in). |
| `BOT_MODEL`          | the Bot's row in the spec file   | Model for whichever Bot is starting. Unset, it comes from that Bot's row in [the provider spec file](#the-provider-spec-file); the provider fallbacks are `gpt-5.5`, `claude-sonnet-5-5`, and `gemini-3.8-flash`. Set, it is the default for built-in Bots and the picked harness while the credential lists it; a person can still pick another in the composer. Unset, the [model list](#the-model-list) chooses the default. |
| `CHATGPT_CODEX_CLIENT_VERSION` | `0.177.3` | The Codex client version the LangGraph harness names when it reads a ChatGPT plan's model list. OpenAI lists a model to a plan only for a client at least as new as that model needs (GPT-6.3 Astra needs 0.177.0). Set it higher if a new model is missing from the plan's list before an OpenBot release moves the default. |
| `OPENBOT_MODEL_CAPABILITIES_URL` | `https://models.dev/api.json` | Where the model list reads each model's thinking levels, line and price when the provider's own listing does not say. `off` reads none: providers that publish their own (Anthropic, xAI, a ChatGPT plan) still show thinking levels, and the default falls back to the configured model. See [The model list](#the-model-list). |
| `AGENT_STALL_TIMEOUT_MS` | `330000` (5.5 minutes)         | How long a Bot's stream may produce nothing before OpenBot ends that request and carries the turn on once, in milliseconds. Silence, not duration. Never less than `BOT_MODEL_SILENCE_SECONDS` plus 30 seconds (330000 by default): a shorter value, the default included, is raised to that, since a thinking model is silent that long. `0` turns the watch off. A value that is not a whole number of zero or more refuses to start. |
| `BOT_APP_CALL_SILENCE_SECONDS` | `300`                    | How long a Bot's call to an app may go without a sign of life before OpenBot stops waiting for it and tells the Bot the call failed, in seconds. Progress the app reports and data arriving on the call both count, so a call that keeps showing life runs as long as it needs. A value that is not a whole number from 1 to 86400 refuses to start. |
| `BOT_APP_CALLS_AT_ONCE` | `6`                              | How many of one run's calls to one app may be out at once, its subagents' calls included. Calls to different apps never wait on each other. A value that is not a whole number of 1 or more refuses to start. |
| `BOT_MODEL_SILENCE_SECONDS` | `300`                       | How long a model provider may send nothing before the model gateway gives up on the call, in seconds: while a reply has yet to begin (295 by default) and in the middle of one. Silence, not duration. The call is made once more, then the person is told. A value that is not a whole number from 60 to 86400 refuses to start. |
| `AGENT_TOOL_TOKEN`   | unset; `start.sh` generates one    | The secret a framework Bot presents when it calls a tool back through this server. |
| `AGENT_RUN_ASSERTION_SECONDS` | `43200` (12 hours)        | How long the signed statement of a run a connected Bot is sent (`openbotRun`) lasts, in seconds. A Bot hands it back, beside a token, to call a tool back or to upload or read a file, so it has to last as long as a run can, a Bot waiting on a long job of its own included. It proves nothing without the token. This is a ceiling: whatever it is set to, a run's `openbotRun` is refused once the run has been over for 2 minutes, or once the person the run is for is no longer a member of the organization or is suspended in it. Beside the Bot's own callback token, or the token of an agent on the organization's list, it lasts at most this long. Beside the deployment-wide `AGENT_TOOL_TOKEN`, which is good for every Bot, it lasts at most 10 minutes from when it was sent, or this long if that is shorter. The longer lifetime is signed into `openbotRun` beside its 10-minute expiry, and only servers of the release that brought it read it, so during a rolling upgrade, or after a rollback, a server of an earlier release holds an `openbotRun` to 10 minutes, as it always did: upgrading needs no setting. A run waits only while its Bot's stream keeps sending: one that sends nothing for `AGENT_STALL_TIMEOUT_MS` is ended, whatever this is set to. A value that is not a whole number from 1 to 604800 (7 days) refuses to start. |
| `MODEL_GATEWAY_TOKEN` | unset; `scripts/start.sh` and OpenBot Desktop mint one | The token the engines present to the server's model gateway, which adds the AI connection's live key and the provider's prompt-cache marks to each call, so no engine holds a provider key and a long job reads its history back from the cache. Give the server and the engines the same value; `scripts/start.sh` writes it to `.env` and points the engines at the gateway. Unset, each engine uses its own provider keys and caches only what its framework asks for. The gateway refuses it where the deployment may hold more than one organization, since it names none. |
| `OPENBOT_TOOL_URL`   | `http://127.0.0.1:3001/api/agent-tools/call`; Compose passes `http://host.docker.internal:3001/api/agent-tools/call`, and `scripts/start.sh` passes `http://server:3001/api/agent-tools/call` | Read by the framework Bots (the LangGraph harness and the other Python Bots): where they call a tool back through this server, an app's or one of OpenBot's own they were sent (the page read, a skill, the plan and the rest a built-in Bot holds). Set it when the server is not on that address, as when it runs in a container or on another port. |
| `APP_DIST_DIR`       | unset                              | Where the built app is, when this process serves it. Set inside the container image; unset in development, where Vite serves the app. |
| `AUDIT_RETENTION_DAYS` | unset                            | Whole number of days to keep audit rows, at least `1`; older ones are removed. Unset keeps the trail forever. Any other value refuses to start. |
| `STAGED_ATTACHMENT_HOURS` | `24`                          | How many hours an attachment may sit unsent before the server deletes it, as part of the scheduled work it does itself. A fraction is a fraction of an hour. A value that is not a number greater than zero refuses to start. On Helm, `attachments.culler.olderThanHours`. |
| `OPENBOT_TOOL_GUIDES` | unset                             | Path to a JSON file of `{ "<ACTION>": guide }` that replaces or adds to the guides OpenBot ships for Composio actions; `null` for an action puts the app's own words back. Read once. A file that cannot be read is logged and left out, and the shipped guides are used. |
| `OPENBOT_GENERATIVE_UI` | unset (capability on)               | Set `false` or `0` to stop Bots from answering with generated interfaces. |
| `OPENBOT_SELF_HOST_BANNER` | unset (banner on)               | Set `false` or `0` to hide the bar offering help self-hosting OpenBot, for everybody. It never shows on an OpenBot with its own license or on a paid Intelligence plan, and each person can also close it for themselves. |
| `OPENBOT_UPDATE_CHECK` | unset (on)                        | An OpenBot your company runs looks once a day for a newer release of itself and tells its admins in Admin. `off`, `false` or `0` stops it: nothing is looked up and Admin shows nothing, as an installation with no way out to the internet wants. See [Checking for a newer OpenBot](#checking-for-a-newer-openbot). |
| `OPENBOT_BUG_REPORTS` | unset (on)                          | From OpenBot 1.2.14, Report a bug sends the report to CopilotKit. `off` turns bug reporting off for the whole install: no app offers Report a bug, and the server refuses one. On Helm, `config.bugReports.enabled: false`. See [Bug reports](#bug-reports). |
| `OPENBOT_PERSONAL_AI` | unset (off)                       | Lets each person connect an AI of their own, ahead of the one this OpenBot sets for everyone: `keys` for their own API key or address, `on` to add signing in with their own ChatGPT or Claude plan or xAI account. Anyone who connects none keeps using this OpenBot's. Unset or `off` keeps this OpenBot's AI as the only one. Any other value refuses to start, and so does any value but `off` with `OPENBOT_EDITION=personal`. On Helm, `config.personalAi`. See [Each person's own AI](#each-persons-own-ai). |
| `OPENBOT_ORGANIZATION_AUTHORITY` | `local` (one organization) | Which organization authority this OpenBot runs on, which decides how many organizations it holds. `local` keeps one: everybody who signs in is a member of `default`, and creating another is refused. `intelligence-platform`, for a self-hosted OpenBot, holds as many as people make, each with an organization, a project and a key of its own on this deployment's CopilotKit Intelligence, made through Intelligence's platform routes; it needs `INTELLIGENCE_PLATFORM_TOKEN`. A self-hosted OpenBot is one company's, so everybody who signs in there is a member of `default`, the company's shared organization, and more are made only when somebody creates one (see `OPENBOT_OWN_ORGANIZATIONS`). An organization made before it was set, such as one an OpenBot held on 1.1.2, is given its own Intelligence organization at the next start and starts fresh there: its earlier conversation history, Learning and memory stay with `default` and aren't moved, while its members, Bots and settings are kept. `ops` is a hosted OpenBot by CopilotKit's. Anything but `local` needs people to sign in. Any other value refuses to start. |
| `INTELLIGENCE_PLATFORM_TOKEN`, `INTELLIGENCE_PLATFORM_TOKEN_FILE` | unset | With `OPENBOT_ORGANIZATION_AUTHORITY=intelligence-platform`: the platform service token this deployment's Intelligence was given (its `CPKI_EI_PLATFORM_SERVICE_TOKEN_FILE`), given directly or in a file. Required there, and never logged. |
| `INTELLIGENCE_PLATFORM_URL` | `INTELLIGENCE_API_URL` | With `OPENBOT_ORGANIZATION_AUTHORITY=intelligence-platform`: where Intelligence's platform routes are, when not at its API's address. |
| `OPENBOT_OWN_ORGANIZATIONS` | `false` (one shared organization) | With `OPENBOT_ORGANIZATION_AUTHORITY=intelligence-platform`: `true` gives everybody an organization of their own at their first sign-in and puts nobody in `default` for signing in, as OpenBot Cloud does. Left `false`, everybody shares `default`. An OpenBot that gave everybody their own before and has it `false` now makes each of those people a member of `default` at its next start, once, and leaves them their own as an ordinary organization they own, with everything in it; somebody `default` had removed is not put back. Any value but `true` or `false` refuses to start. On Helm, `config.organizations.ownOrganizations`. |
| `OPENBOT_TEST_ORGANIZATIONS` | unset (none) | The organizations, by id and separated by commas, whose members get new features before everybody else. Before OpenBot 1.5, that was Bot admin and shared conversations; from 1.5 every organization has both, so the list changes nothing for them. An entry that isn't an organization id, or a value that is set and names none, refuses to start. On Helm, `config.testOrganizations`, a list or a comma-separated string. |
| `OPENBOT_SHARED_CONVERSATIONS` | `on` | Shared conversations on this whole OpenBot, for every organization on it. `off` takes them away from everyone at once; each organization's admin can also turn them off for their own organization. Anything but `on` or `off` refuses to start. On Helm, `config.sharedConversations: false`. |
| `SMTP_HOST`          | unset (no email)                   | The mail server OpenBot sends email through. Today that is an invitation to an organization. Unset, OpenBot sends no email: the invited person sees the invitation in the app when they sign in with that address, and the inviter passes its link on. The email's link is on `OPENBOT_PUBLIC_URL` (or `BETTER_AUTH_URL`); with neither, no email is sent. When the mail server does not take a message, the invitation is still made and the inviter is told to pass the link on. With `SMTP_HOST` unset, none of the mail settings below is read. |
| `MAIL_FROM`          | unset                              | The sender, such as `OpenBot <openbot@example.com>`. Required with `SMTP_HOST`: without it the server refuses to start. |
| `SMTP_PORT`          | `587`, or `465` with `SMTP_SECURE=true` | The mail server's port. A value that is not a port number from 1 to 65535 refuses to start. |
| `SMTP_SECURE`        | `false`                            | `true` or `1` is TLS from the first byte. `false` or `0` upgrades the connection with STARTTLS when the mail server offers it. Any other value refuses to start. |
| `SMTP_USER`, `SMTP_PASSWORD` | unset (no sign-in)         | The sign-in for a mail server that asks for one. Set both or neither: one alone refuses to start. The password is never logged. |
| `OPENBOT_ACCESSIBILITY_DISABLED` | unset | `true` or `1` stops naming OpenBot on the analytics the runtime already sends. |
| `OPENBOT_PRODUCT_TELEMETRY` | unset (off; on for OpenBot Desktop) | `1` or `true` sends OpenBot's product usage events; `0` turns them off. `DO_NOT_TRACK` or `COPILOTKIT_TELEMETRY_DISABLED` set to `1` or `true` turns them off whatever this says, and with them [the events CopilotKit's runtime sends by itself](managed-upgrades.md#events-from-copilotkits-runtime), which this setting doesn't touch. See [TELEMETRY.md](TELEMETRY.md). |
| `OPENBOT_ALLOW_LOOPBACK_MCP` | unset                      | `1` lets an MCP server on this machine's loopback address (`http://127.0.0.1:<port>` or `[::1]`) be added by its address, for developing an MCP server against OpenBot and for the end-to-end tests. Leave it unset everywhere people use OpenBot: every other private, local or plain-http address stays refused either way. |
| `COMPOSIO_API_KEY`   | provisioned during desktop sign-in or local setup when no broker is configured | One project key for the whole deployment. Desktop sign-in saves a provisioned key in native protected storage and supplies it on Start/restart. A key in `.env` or the environment always wins and is never moved. `start.sh` / `bun run setup:composio` uses the existing CLI login; supplied keys and Arcade are preserved. Direct server/container launches still need the prepared key. See [Composio](plugins/composio.md). |
| `COMPOSIO_<SLUG>_CLIENT_ID`, `COMPOSIO_<SLUG>_CLIENT_SECRET` | unset | This deployment's own OAuth client for one Composio app that connects with a server-to-server grant (`S2S_OAUTH2`), such as `COMPOSIO_SHOPIFY_CLIENT_ID`. Both or neither. Set, the app can be enabled and connected as one shared account; unset, it stays hidden. Read only when the app is enabled; see [rotating the client](#rotating-a-composio-apps-own-client). See [Composio](plugins/composio.md#the-56-that-are-not-offered). |
| `OPENBOT_INSTALLATION_ID` | a fresh private UUID in `.env.openbot-installation-id` | Stable Composio provisioning identity, persisted before a request. Optional explicit UUID for first setup; later values must match the saved file. Retain it for retries and restarts, and generate a fresh identity for a new installation. It never falls back to `DEPLOYMENT_ID`. |
| `ARCADE_API_KEY`     | unset                              | The Arcade project key, for a deployment that brokers apps through Arcade instead of Composio. See [Arcade](plugins/arcade.md). |
| `OPENBOT_BROKER_PROVIDER` | unset (chosen by which key is set) | `composio` or `arcade`: which broker is live when both `COMPOSIO_API_KEY` and `ARCADE_API_KEY` are set. Any other value refuses to start, and so does naming a provider whose key is unset, or setting both keys with this unset. See [Choosing the provider](plugins/arcade.md#choosing-the-provider). |
| `PARALLEL_API_KEY`   | unset (Parallel's keyless free tier) | This deployment's own Parallel key. The default Parallel web search is reached with it in every organization, and every Bot is told to search with Parallel. Never stored or shown. On Helm, the Secret key `parallel-api-key`. See [Web research](web-research.md). |
| `OPENBOT_COMPOSIO_CALLS_PER_MINUTE_PER_ORGANIZATION`, `OPENBOT_ARCADE_CALLS_PER_MINUTE_PER_ORGANIZATION`, `OPENBOT_SMTP_SENDS_PER_MINUTE_PER_ORGANIZATION`, `OPENBOT_INBOUND_EMAILS_PER_MINUTE_PER_ORGANIZATION` | `1200`, `1200`, `120`, `600` | How many calls one organization may make in a minute to each account the deployment shares: Composio, Arcade, the mail server, and mail to Bots' trigger addresses. Set each to the organization's share of that vendor plan's own limit. A value that is not a whole number of 1 or more refuses to start. |
| `OPENBOT_TASK_THREADS` | unset (on)                         | On, a Bot that hands work to agents hands a person's ask into a task thread of its own, shown as a "Working" card in the conversation. `off`, `false` or `0` turns them off for the whole OpenBot, in the new design too: every Bot then does the work itself in the conversation, and a task started earlier keeps its card and its thread. Any other value leaves them on. On Helm, `config.taskThreads: false`. |
| `OPENBOT_OWN_GENERAL_ASSISTANT` | `true`                    | Every member of an organization gets a General Assistant of their own. `false` keeps one General Assistant the organization shares. Any other value refuses to start. On Helm, `config.ownGeneralAssistant`. |
| `OPENBOT_DATABASE_POOL_MAX`, `OPENBOT_DATABASE_SYSTEM_POOL_MAX` | `5`, `2` | How many connections each server holds on each database, for requests and for the work across organizations. A server also holds two more of its own and its lock connections, so each server holds both + 2 + `OPENBOT_DATABASE_LOCK_POOL_MAX`: see [How many database connections](#how-many-database-connections). A value that is not a whole number of 1 or more refuses to start. On Helm, `database.pool.max` and `database.pool.systemMax`. |
| `OPENBOT_DATABASE_LOCK_POOL_MAX` | `2`                     | The most lock connections each server holds on each database at once: one for each piece of work that must run one at a time across every server (setting up a person's checks across Bots, an import, a cleanup sweep), held while it runs. More such work waits for one to be free, up to a minute. A value that is not a whole number of 1 or more refuses to start. On Helm, `database.pool.lockMax`. |
| `OPENBOT_DATABASE_IDLE_SECONDS` | `60`                      | How long a pooled connection may sit unused before it is closed. `0` keeps it. On Helm, `database.pool.idleTimeoutSeconds`. |
| `OPENBOT_DATABASE_WAIT_SECONDS` | `120`                     | How long a starting server, and `openbot migrate`, wait for a database that doesn't take their connection yet (full, failing over, still starting). Each attempt is one connection, and the waits between them back off with jitter, up to 15 seconds each. The server isn't ready while it waits. Past this, it exits saying why, and is started again. A value that is not a whole number of 1 or more refuses to start. On Helm, the `wait-for-database` step before the server reads `server.waitForDatabaseSeconds` (`900`). |
| `OPENBOT_REQUEST_LIMITS` | on                             | How much one person, API key and organization may ask of each server at once and per minute; over it, a request is refused with 429 and `Retry-After`. `off` turns the limits off; any value but `on` or `off` refuses to start. Each limit is `OPENBOT_LIMIT_{PERSON,API_KEY,ORGANIZATION,DEVICE_REGISTRATION}_{PER_MINUTE,BURST,CONCURRENT}`, the share of the request pool is `OPENBOT_LIMIT_PERSON_CONNECTIONS` and `OPENBOT_LIMIT_ORGANIZATION_CONNECTIONS`, and `OPENBOT_REQUEST_STATEMENT_TIMEOUT_MS` (`15000`, `0` for none) is how long one statement may run. Counted per server. On Helm, `server.requestLimits`. |
| `FILES_STORE`        | `postgres`                         | Where a file's bytes are kept: `postgres`, or `objectStorage`, the one store named by `S3_BUCKET` (with `S3_REGION`, default `us-east-1`, `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`, and `S3_ACCESS_KEY_ID` with `S3_SECRET_ACCESS_KEY` or the pod's identity), `GCS_BUCKET` (Application Default Credentials), or `AZURE_STORAGE_CONTAINER` (with `AZURE_STORAGE_ACCOUNT_URL` or `AZURE_STORAGE_CONNECTION_STRING`). Switched to `objectStorage`, new files go to the bucket and the files already in Postgres move there in the background; switched back with the store still named, they move back. `FILES_PREFIX` (`openbot/`) is the key prefix and `FILES_DELETE_AFTER_DAYS` (`7`) how long a deleted file's bytes are kept. With `objectStorage`, the store also keeps the web app's files from the last five builds and every build of the past week, under `app-builds/` in the prefix, so a page left open during an update still loads its own files, whichever server answers. Naming more than one store, or `objectStorage` with none, refuses to start. On Helm, `attachments.store` and `objectStorage`. |

**`OPENBOT_GENERATIVE_UI`** enables generated interfaces by default: streamed HTML/CSS/JavaScript
in a sandboxed iframe, and A2UI 1.0 interfaces built from CopilotKit's standard catalog (every
standard component except Map, Favicon, LinkCard and Citation), plus OpenBot's own Breakdown:
editable amounts that add up to a total, each in its own color, with a bar of how the total splits.
Their buttons send their named action and the values entered back to the current conversation's Bot.
Set `OPENBOT_GENERATIVE_UI=false` or `0` to disable both. `true`, `1`, an empty value, or an unset
value leave the capability on. The server configures both runtime renderers and reports the same
setting to the browser as `generativeUi` in `GET /api/v2/organizations/{organizationId}/deployment`.

**`OPENBOT_SELF_HOST_BANNER`** shows a slim bar at the top of the signed-in app offering
CopilotKit's help self-hosting OpenBot, linking to the OpenBot for Business page,
`https://open.bot/business`, where a call can be booked. Closing it is saved to that person's
preferences, so it stays closed on every device they sign in from. Set `false` or `0` to hide it for everybody, which suits a fork running
OpenBot for its own organization. Any other value, or none, leaves it on.

Left on, it still never shows on an OpenBot that runs on a license of its own, a trial or a paid
one, before or after its end: that OpenBot is self-hosted already. Nor does it show on a deployment
that pays for Intelligence. The server reads the
deployment's Intelligence entitlement and hides the bar when it is active on a paid plan (`pro`,
`team`, `team_self_hosted` or `enterprise`) or comes from an AWS Marketplace license. A free or
developer plan, an inactive entitlement, and one that cannot be read all show it. The answer is
kept for ten minutes, so a plan bought today hides the bar within ten minutes, and a page waits at
most a second for the first answer after the server starts. In Helm, set the variable through
`config.extraEnv`.

**`OPENBOT_ORGANIZATION_AUTHORITY`, its platform settings and the mail settings** reach the server
from `.env` under Docker Compose: the `server` service reads that file, and its own `environment:`
names none of them. In Helm, the mail settings are `config.mail` (`host`, `from`, `port`, `secure`,
`user`), with the password in `secrets.smtpPassword`, and the organization authority's settings go
through `config.extraEnv`.

**`OPENBOT_MULTIPLE_ORGANIZATIONS`**, which 1.1.2 and earlier read, is no longer read. An OpenBot
that still sets it to `true` or `1` with no `OPENBOT_ORGANIZATION_AUTHORITY` refuses to start and
says what to set, rather than keep one of the organizations it held. On `local`, an OpenBot that
holds organizations besides `default` with no Intelligence organization of their own, such as the
ones it held on 1.1.2, refuses to start too and names them, since their Bots could not answer there:
`intelligence-platform` keeps them.

**`OPENBOT_SHARED_CONVERSATIONS_PEOPLE`**, a list of sign-in emails that were offered shared
conversations, is no longer read: shared conversations are offered to every member of each
organization. An OpenBot that still sets it starts as before, says once at start that it is ignored,
and offers nobody anything for being on it. Remove it. To take shared conversations away from
everyone on the OpenBot, set `OPENBOT_SHARED_CONVERSATIONS=off`.

The component catalogue has separate per-Bot grants. Its sortable data table (`showTable`),
interactive form (`askForm`), and other compiled components and the ones an admin writes remain
governed by those grants. To write one, open Admin → UI components and press **New UI component**:
edit a draft and its sample arguments, preview it, then publish it for Bots to use. Only published
code renders in conversations and the administrator's gallery; invalid JSON blocks saving and
publishing.

Generated HTML runs without the app's session or same-origin access to its data. It can load
libraries from a CDN; deployments that prohibit that browser traffic can disable generated UI.

**`AGENT_STALL_TIMEOUT_MS`** watches for the failure a Bot has that nothing else in the trail can
show: a stream that stops producing anything. Every other audit row is something that happened, and
this one is the absence of anything happening, which leaves no trace of its own. Claude Code's own
stream watchdog waits five minutes; a thinking model sends nothing for as long as
`BOT_MODEL_SILENCE_SECONDS` allows (300 unless set), so the server never takes a value under that
plus 30 seconds: a shorter one, the default included, is raised to it, and a configured one is said
as the server starts. Shorter would end turns whose Bot is thinking, not stuck. That silence ends
the request and writes `agent.stream_stalled`. The turn then carries on by itself once, from where it
was: nothing the Bot finished is run again. A second silence in a row ends the turn, and the person is
told the Bot stopped responding, with **Carry on**. Any byte on the stream counts as a sign of life,
an SSE comment (`: ping`) included, and waits that are OpenBot's own (a tool it runs, an approval, a
question to the person) happen between a Bot's runs, so they never count. OpenBot's own engines are
watched at twice `BOT_MODEL_SILENCE_SECONDS` and a minute more, or this value if it is longer, so a
model that goes quiet is reported by the model gateway first. `0` switches the watch off and nothing
is watched. See [If your Bot goes quiet](agent-frameworks.md#if-your-bot-goes-quiet).

**`BOT_MODEL_SILENCE_SECONDS`** is how long OpenBot waits on a model provider that sends nothing. It
covers two waits:

- **Before the reply begins**, counted from when the call reaches OpenBot. Headers with nothing after
  them don't count as a beginning. This wait is 295 seconds by default, five less than the setting's
  300, so that OpenBot ends the call, and can name the provider, before a caller with a five-minute
  limit of its own hangs up. A value under 295 is used as it is.
- **In the middle of a reply**, counted from the last byte. This wait is the whole value. Any byte
  counts, a provider's keep-alive included, so a long answer is never cut for being long.

When either runs out, the call is made once more. If that is silent too, the turn ends and the person
is told that the model provider didn't respond in time. At the default, that is about ten minutes for
a provider that never replies.

Raise it for a model that is slow to begin, such as a large one on your own hardware. Above 300, both
waits are the value you set, for the built-in Bot and for an agent of yours that calls its model
through OpenBot and waits that long itself. It doesn't help a Bot on the LangGraph (TypeScript)
engine: its own connection gives up after 300 seconds of silence, whatever this is set to. The
silence allowed on every Bot's stream rises with it (`AGENT_STALL_TIMEOUT_MS`, above).

**`AGENT_TOOL_TOKEN`** exists because a framework Bot runs its own loop in its own process and still
may not reach a vendor directly. It calls the deployment that granted the tool, which is where the
grant, the policy and the audit row live. Absent, no Bot may call tools back, and it is told so
rather than quietly allowed.

That default is right for a deployment and wrong for a laptop, where it meant every granted MCP tool
was refused before it reached the grant, the boundary or the trail — and a refusal at that point is
not visible in the transcript, so a Bot reported no results rather than an error. `scripts/start.sh`
therefore generates one and writes it to `.env`, as it already does for `MANAGED_AGENT_TOKEN`. A
value already set is kept.

It is one of a pair, and they are not interchangeable: `MANAGED_AGENT_TOKEN` is the server proving
itself to a Bot, this is a Bot proving itself to the server. Rotating either means the process
holding the old one refuses every call, which is why `start.sh` restarts the server and recreates the
Bot containers on a run that mints one.

### Checking for a newer OpenBot

An OpenBot your company runs can't update itself, so it tells its admins when a newer release is
out, as GitLab, Grafana, Metabase and Mattermost do. Admin's overview and Admin → Managed updates
name the release it runs and the newest one, with the release notes and the [update
steps](deployment.md#updating-openbot), and the Admin tab in Settings carries a small mark. When
CopilotKit has said the running release has a security problem, the notice is in the warning color
and says updating fixes it. Only admins of the organization `default` see it, and a member's
browser asks nothing. Admins can also ask a Bot whether OpenBot is up to date.

- **What the server reads.** Two plain HTTPS requests to GitHub, to the repository the release was
  built from (`CopilotKit/OpenBot`, or a fork's own): `/releases/latest`, which GitHub answers with
  a redirect naming the newest release, and that release's `security-floor.json`, CopilotKit's
  signed statement of the lowest safe release, which the server checks against the key it ships
  with before believing it. A floor that is missing or doesn't verify counts as no security problem.
- **What it sends.** Nothing about this installation: no version, no id, no address, and a plain
  User-Agent. The browser never asks GitHub; the server does, and hands its answer to the admins'
  browsers.
- **How often.** On the first time an admin opens Admin after the server starts, then once a day.
  A look that fails is tried again after an hour. No page waits more than about a second for it.
- **Behind a proxy.** The server reads `HTTPS_PROXY`, as for every other request it makes.
- **No internet.** Every look fails quietly and Admin shows nothing. Set
  `OPENBOT_UPDATE_CHECK=off` so the server doesn't try at all.
- **Where it never looks.** OpenBot Cloud, which CopilotKit updates; the OpenBot inside OpenBot
  Desktop, which updates with the app; and a build that isn't a release, such as a development
  server or an image built from a checkout.

On Helm, set it through `config.extraEnv`; under Docker Compose, in `.env`.

### Rotating a Composio app's own client

`COMPOSIO_<SLUG>_CLIENT_ID` and `COMPOSIO_<SLUG>_CLIENT_SECRET` are read when an administrator
enables the app. Enabling creates an authorization config at Composio named after the app with
`(OpenBot)` at the end, such as `Shopify (OpenBot)`, and saves the client on it. Composio then uses
that saved client for every token. While that config stands, enabling never replaces it, so changing
either variable later and restarting changes nothing at Composio.

To rotate the secret, do one of these:

- **Update the config at Composio.** In the Composio dashboard, under Auth Configs, open the
  `(OpenBot)` config for the app and replace the client secret. The shared account, its grants and
  every Bot that uses it stay as they are. Set the new value in the environment as well, so a config
  created later carries it.
- **Turn the app off and on again.** Set the new values, restart, then on the connector's page under Connectors
  turn **Enable for this organization** off and back on. Turning it off deletes the config at Composio
  and ends the shared account and every Bot's grant on the app. Turning it on creates a new config
  with the new client. Then make the app shared, connect the team account and grant it to Bots again.

An app on its own client connects only as one shared account. Because the credential is this
deployment's client, a personal account would give anyone who can see the app its full access, so
**Connect** refuses one and the screens don't offer it. Make the connector shared on its page under Connectors, and
an administrator connects it there.

### How many database connections

Each server holds, on each database it uses:

| What | How many | Setting |
| --- | --- | --- |
| Requests | 5 | `OPENBOT_DATABASE_POOL_MAX` |
| Work across organizations | 2 | `OPENBOT_DATABASE_SYSTEM_POOL_MAX` |
| One every listener on the server shares | 1 | none |
| The scheduled work's leader | 1 | none |
| Work that runs one at a time across servers, while it runs | 2 | `OPENBOT_DATABASE_LOCK_POOL_MAX` |
| **Each server, at the defaults** | **11** | |

Plan for the whole number, not an average: each server opens its two pools in full as soon as it's
in use, and keeps them while it's busy. An idle pool closes after `OPENBOT_DATABASE_IDLE_SECONDS`.
A lock connection is open only while its work runs, and never more than the setting at once.

Three more things to count:

- **A rolling upgrade** runs the old servers and the new ones side by side. Kubernetes starts each
  new server as soon as the old one is told to stop, and doesn't count a stopping server against
  `maxSurge`. Each old server keeps its connections until it has finished what it's running, for up
  to `SHUTDOWN_DRAIN_SECONDS`, and gives back only its scheduled work's connection straight away. So
  count every server twice, less one connection for each server that's stopping.
- **A starting server** opens one short connection at a time while it waits for the database and
  migrates it, and closes each before it takes traffic.
- **More than one database** (shards): each server also keeps one connection to each other shard
  for its health check, a small pool on the first database for the shard directory, and one for
  organization moves.

So give OpenBot at least

```
servers x (2 x (max + systemMax + 2 + lockMax) - 1)
```

connections on each database, with `servers` the most you run (the autoscaler's maximum, if it's
on). Then set the database's `max_connections` above that plus everything else that uses it: another
service on the same server, your own administrator sessions, backups, and PostgreSQL's reserved
connections (`superuser_reserved_connections`, 3 by default). Two servers at the defaults need 42.

On a small database, lower the pools. OpenBot Cloud runs every server at 2 and 1 with one lock
connection, so 6 each: at its autoscaler's ceiling of 8 servers that is 48 while nothing is being
upgraded, and up to 88 while it rolls. To see who holds what, read `application_name` in
PostgreSQL's `pg_stat_activity`:
`openbot-requests`, `openbot-system`, `openbot-listen`, `openbot-scheduled-work`, `openbot-locks`,
and while a server starts, `openbot-start`.

## Bug reports

From OpenBot 1.2.14, **Report a bug** (in the web app, OpenBot Desktop and the phone app) sends the
report to CopilotKit, never to the person's own organization, and OpenBot keeps no copy. A report
holds what the person wrote, any files they attach, the page they were on, their browser, the app
and server versions, and the ids, models, times and outcomes of their Bot runs and failed requests
just before it. It has ids for this install, the organization and the person, and OpenBot adds no
name, email address or message. The form says that OpenBot adds the technical details itself. Admin →
Bug reports and Your bug reports are gone, so reports can't be read inside OpenBot.

Bug reporting is on by default. `OPENBOT_BUG_REPORTS=off` turns it off for the whole install
(on Helm, `config.bugReports.enabled: false`): no app offers Report a bug, and the server refuses
one. A [trial license](managed-upgrades.md#on-a-trial-license) needs it on. An install with neither a
CopilotKit license nor a managed Intelligence project key can't send reports, so it is off there.

## Each person's own AI

A team OpenBot runs every Bot on the AI its configuration sets (`BOT_PROVIDER`, `BOT_MODEL` and the
provider's key). With `OPENBOT_PERSONAL_AI` set, each person can also connect an AI of their own in
Settings → AI providers → Your AI. Their Bots use it ahead of this OpenBot's whenever they work for
them, and anyone who connects none keeps using this OpenBot's, so nobody is left without an AI. A
person's key is encrypted and kept for them alone: no admin can read it, and nobody else's runs use
it. An admin's Admin → AI providers lists the same connections of their own under Your AI, every one
of them, as Settings does.

- `keys`: their own API key, or an OpenAI-compatible address.
- `on`: that, plus signing in with their own ChatGPT or Claude plan or xAI account through OpenBot.
  Each provider's own terms decide whether a consumer plan may be used inside a product an
  organization runs. `keys` keeps to API keys. Moving from `on` to `keys` stops sign-ins that were
  already connected, and those people are asked to connect a key.

The AI this OpenBot sets for everyone is still set in its configuration, not in Admin → AI providers.
Its key can be set there too, or added by an admin in Admin → Vault as a credential of type Model,
which is used ahead of the configuration's. With no key in either and `OPENBOT_PERSONAL_AI` unset,
every run is refused before it starts with "This organization doesn't have an AI connection yet. An admin can add a model key in
Admin, under Vault.", and an admin is offered **Add a model key** wherever that is said.
OpenBot Cloud always lets each person connect their own, and there a person has to have one before
Bots run for them.

### A plan is one person's sign-in

A Claude or ChatGPT plan, or a Grok account, belongs to the person who signed in, and the providers' terms don't let it be shared. So it can be the organization's AI
only where OpenBot is just for one person: OpenBot Desktop and the personal edition. Where several
people use OpenBot, the organization's AI is an API key, and each person may still sign in to their
own plan or account for their own Bots (above). Signing in to Cloudflare is different: it only
fetches a pay-as-you-go token for a Cloudflare account, which an organization can own, so it can
still be the organization's AI.

- Admin → AI providers doesn't offer a sign-in for the organization there, and the API refuses one
  with `AI_CONNECTION_PLAN_PERSONAL`.
- A sign-in connected for the organization before this keeps working, but only for the person who
  signed in. Everybody else's Bots, and work with nobody in it, run on the organization's other
  connection with an API key, on their own, with nothing for an admin to do. With no such
  connection they don't run: the sign-in reads `personal-plan`, and Admin → AI providers shows a
  notice with **Connect an API key**.
- A plan set where OpenBot runs (`CLAUDE_CODE_OAUTH_TOKEN`, `CHATGPT_AUTH_FILE`, or
  `OPENBOT_AI_CONNECTION` naming a sign-in) on a team OpenBot can't run Bots for everyone either.
  Admin → AI providers shows the same notice, saying whoever runs OpenBot has to set an API key
  instead, and the server logs it at start.

## The provider spec file

`shared/model-providers.json` is one file, and every language in the box reads it: the TypeScript
Bots through `shared/model-providers.ts`, the Python Bots through `shared/model_providers.py`, and
any other implementation straight as JSON. The one Bot that does not is `agent-claude-sdk`, which has
no `bots` row. It has two sections: the facts per provider, and the
provider and model each Bot runs:

```json
{
  "providers": {
    "openai": {
      "label": "OpenAI",
      "key_variable": "OPENAI_API_KEY",
      "base_url_variable": "OPENAI_BASE_URL",
      "default_model": "gpt-5.5"
    }
  },
  "bots": {
    "agent-agno": { "provider": "openai", "model": "gpt-5.5" },
    "agent-adk": { "provider": "openai", "model": "gpt-6-luna" }
  }
}
```

The lookup order for `BOT_PROVIDER` and `BOT_MODEL` is unchanged, and the file sits in the middle
of it:

1. the environment — how a deployment overrides what the repository decided;
2. the Bot's row in this file — what the repository decided;
3. the provider's `default_model` — what is left when neither says.

Each Bot retains its existing default: for example, `agent-mastra` uses `gpt-6-luna`, while
`agent-agno` uses `gpt-5.5`. Editing a Bot's row changes that Bot's default without changing
another Bot's choice. The Python LangGraph harness also accepts `BOT_PROVIDER=google_genai` as an
alias for the spec's `google` provider.

A blank value is read as unset, which is what a compose file passing `${BOT_MODEL:-}` hands a Bot
when nobody chose a model. API keys never appear in the file: they arrive in the environment
under the `key_variable` the provider row names.

Adding a Bot in any language is adding one `bots` entry — `"agent-java": { "provider":
"anthropic", "model": "claude-sonnet-5-5" }` — after which that Bot resolves its model the same
way everything else does. A row that names a provider no `providers` entry exists for, or leaves a
field empty, stops every Bot at startup with the path of the key that is wrong, rather than at the
first model call.

Adding a **provider** is three places rather than one: a row under `providers` here, one entry to
`PROVIDER_IDS` in `shared/model-providers.ts`, and one entry to `PROVIDER_IDS` in
`shared/model_providers.py`. Each loader checks this file against its own list in both
directions, so neither the Python Bots nor the TypeScript ones start against a provider row their
own loader has never heard of, nor against a provider their own loader names when the file has no
row for it. Either refusal names the key that is wrong, at startup rather than at the first model
call, in either language.

## The model-call policy

`shared/model-call-policy.json` says, for each way OpenBot reaches a model, how that provider is
best called: how it caches a prompt (a per-conversation key and routing headers, explicit cache
marks, or nothing to send), how long a cached prompt lives and the fewest tokens it caches, how a
model's reasoning is carried from one step to the next, how tools load on demand without changing
the start of the prompt, what clearing or compaction the provider offers itself, and where a
provider bills a whole request at a higher rate past a size. The model gateway, the built-in Bots
and the engines all read it, so a change to how one provider works is made once. Every fact names
the provider page it was read from.

One row per route: the OpenAI API, a ChatGPT plan, the Anthropic API, a Claude plan, Claude and
other models on Amazon Bedrock, the Gemini API, xAI, Azure OpenAI in Microsoft Foundry, OpenRouter
(with its own rows for Claude and Gemini behind it), DeepSeek, Groq, and any other
OpenAI-compatible address (Together, Fireworks, Mistral and servers of your own among them). A
route is picked by the sign-in a call uses, then by its address, then, at an address no row names
(a router, a proxy, a gateway of your own), by the family of the model behind it: Claude behind
LiteLLM gets the cache marks Claude needs, Gemini gets none (a mark makes OpenRouter and LiteLLM
create a paid explicit Gemini cache, while Gemini's own implicit cache reads the same for free), and
anything else is called the OpenAI way.
An address a row names that serves other makers' models too (`shared_address`: Foundry, OpenRouter)
gives a family with no row of its own there its family's row, so Claude on Foundry keeps Claude's
marks. The table marks which hints such an endpoint may refuse (a cache key, a cache mark), so a
caller can drop one an endpoint refuses rather than fail a message over it. A row may also name a
body field that carries the same per-conversation value as the key (`session_body_field`,
OpenRouter's `session_id`), fields never sent (`never_send`: Azure's models before GPT-5.6 refuse
`prompt_cache_options` and `prompt_cache_breakpoint`), what must stay the same through a
conversation (`fixed_per_conversation`), the most a cache mark can hold (`max_cacheable_tokens`,
20,000 on Amazon Nova), and dated changes to what its cache costs (`cache_charges`). A minimum the
provider doesn't publish is written `null` with `verified: false`, never 0.

Each row also says how its provider says a model declined (`refusals`): in an answer (Anthropic's
`stop_reason: "refusal"`, OpenAI's `content_filter`, Gemini's safety stops, Bedrock's guardrails) or
as an error (OpenAI's 400 "your prompt was flagged as potentially violating our usage policy",
Anthropic's "Output blocked by content filtering policy", Azure's `content_filter`). Every engine and
the gateway read them through `refusalInAnswer` and `refusalInError` (`refusal_in_answer`,
`refusal_in_error` in Python), so a refusal is always told as one, in plain words, never as a broken
request. An error shape may name the tries the model gateway makes before the refusal stands
(`retry`): `as_sent` sends the same request again, and `without_reasoning` sends it once more with the
reasoning carried from earlier steps taken out. OpenAI's flagged 400 takes both. A refusal with no
tries named stands at once, and the run is tried once more from the start.

`sampling` says which sampling settings (`temperature`, `top_p`, `top_k`) each model family takes.
Claude 4.7 and later, Claude Mythos Preview, and any Claude model called with API version
2026-10-21 or later refuse all three with a 400; Claude 4.1 to 4.6 refuse `temperature` and `top_p`
together. OpenAI's reasoning models (the o-series, GPT-5 and later) refuse `temperature` and `top_p`
unless the request sets reasoning effort `none` itself, and a ChatGPT plan refuses them on every
model. The rule is written by version, not as a list of models, so a Claude model released
tomorrow is covered today, and a Claude model id it can't read is taken to refuse them, since
leaving a setting out costs nothing. `samplingToDrop` (`sampling_to_drop` in Python) names the
settings a request carries that its model refuses, so the caller leaves them out rather than fail
the call. A family the table says nothing about takes all three.

Each row also says how its provider counts the tokens a call used (`usage`): where the input, the
cache's reads and the cache's writes are in the provider's own answer, whether the input count
includes the cache (OpenAI's and Gemini's do, Anthropic's and Bedrock Converse's don't), and what a
cache-read count left out of the answer means. `zero` means nothing was read: Gemini leaves a zero
count out, and routers drop the details on a miss, so such a call is counted as the miss it was.
`unknown` means the provider may not count at all (a vLLM server without its
`--enable-prompt-tokens-details` flag), so the call stays "not reported". An answer with no usage at
all is never read as zero. `reports_cache: false` marks a provider that can't measure what it caches,
and the cache share reports that route as unmeasured rather than counting it as missing its target.
`usage_shapes` holds where each answer shape keeps its counts, for an answer on a route's other API
and for an AG-UI run's `usage` entries. `usageCounts` (`usage_counts` in Python) reads one answer's
counts the same way everywhere, disjoint: the input neither read from nor written to a cache, the
reads, the writes, the output and its reasoning.

TypeScript reads it through `shared/model-call-policy.ts` (`routeFor`), Python through
`shared/model_call_policy.py` (`route_for`), and any other language straight as JSON; both readers
are held to the same real addresses in `shared/fixtures/model-call-routes.json`, and to the same
refusals in `shared/fixtures/model-refusals.json`. A row may
`extends` another and say only what differs. A row the file gets wrong stops the process at startup
with the path of the key.

## OpenAI-compatible endpoints

`OPENAI_BASE_URL` decides where an OpenAI-shaped request is answered. Unset, that is OpenAI. Set, it is any endpoint speaking the same API: a gateway in front of several providers, a proxy, or a model on hardware you control.

It moves the whole deployment rather than one Bot. The API server reads it for package built-in agents, and the managed Bot and the other harnesses read it for `BOT_PROVIDER=openai`.

`OPENAI_CONTAINER_BASE_URL` overrides that value inside Compose's containers only (the Bots, and the `server` service when OpenBot itself runs in Compose), for an endpoint the containers reach by a different route than the host does. Unset, the containers use `OPENAI_BASE_URL` like everything else. Compose's `server` service takes `INTELLIGENCE_CONTAINER_API_URL` and `INTELLIGENCE_CONTAINER_GATEWAY_WS_URL` the same way, in place of `INTELLIGENCE_API_URL` and `INTELLIGENCE_GATEWAY_WS_URL`. A gateway given a container address is on this machine, so the server carries the browser's socket to it (`INTELLIGENCE_GATEWAY_PROXY`, above) and the browser is given OpenBot's own address, unless whoever starts the service sets `OPENBOT_GATEWAY_PROXY` empty and names the browser's own address in `OPENBOT_BROWSER_GATEWAY_WS_URL`, as `scripts/start.sh` does when no `OPENBOT_PUBLIC_URL` is set.

The other two providers work the same way under their own names, because they are different APIs rather than different URLs for this one: `ANTHROPIC_BASE_URL` and `GOOGLE_GENERATIVE_AI_BASE_URL`. All three are the names the API server already reads, so one line moves the built-in agents and the Bots together and a deployment cannot end up with half of itself pointed somewhere else.

Model names travel verbatim, so use whatever the endpoint publishes. An endpoint that namespaces its catalogue wants both halves of the name, in `BOT_MODEL` and in the tenant package's `default_model` alike.

A gateway that fronts several providers behind one key is addressed the usual way:

```sh
OPENAI_BASE_URL=https://gateway.internal/v1
OPENAI_API_KEY=...
BOT_MODEL=openai/gpt-5.6-terra
```

and in the tenant package, where the name is namespaced the same way:

```yaml
model:
  provider: openai
  credential_secret_ref: openai-api-key
  default_model: openai/gpt-5.6-terra
```

Most gateways publish a model list, which is the way to check a name before configuring it.

### Gateways the AI provider picker names

The AI provider picker (Settings, AI providers, and OpenBot Desktop's setup window) shows OpenAI,
Anthropic, Google Gemini, Grok, OpenRouter and Any OpenAI-compatible endpoint first, and LiteLLM,
TrustedRouter, Privatemode AI, Cloudflare and Amazon Bedrock under **Show more**. The named
gateways are OpenAI-compatible endpoints with the address filled in, so a person pastes a key and
nothing else; the connection keeps the gateway's name. Both lists come from
`shared/ai-providers.ts`, and each provider's name and logo, as its owner gives them, from
`shared/ai-provider-brands.ts`. The row for xAI's models is named Grok, as its owner (now SpaceXSI)
names its API; the API and the configuration still call the provider `xai`.

| Provider | Address | Model when nobody picked | Key |
| -------- | ------- | ------------------------ | --- |
| OpenRouter | `https://openrouter.ai/api/v1` | `anthropic/claude-sonnet-5.5` | An OpenRouter API key, made at [openrouter.ai/keys](https://openrouter.ai/keys). |
| LiteLLM | Your proxy's own address. The row starts at `http://localhost:4000/v1`, the proxy's default, and the address can be changed. | The model name your proxy's config gives. The row asks for it. | A LiteLLM [virtual key](https://docs.litellm.ai/docs/proxy/virtual_keys), where the proxy has a master key. Optional. |
| TrustedRouter | `https://api.trustedrouter.com/v1` | `anthropic/claude-sonnet-5.5` | A TrustedRouter API key. |
| Privatemode AI | `https://proxyless-api.privatemode.ai/v1` | `glm-latest` | A Privatemode AI API key. |
| Amazon Bedrock | `https://bedrock-runtime.<region>.amazonaws.com/openai/v1`, in the AWS Region the row asks for. | `global.anthropic.claude-sonnet-5-5`, Claude Sonnet 5.5's global inference profile. | An Amazon Bedrock API key, made on the Bedrock console's [API keys page](https://console.aws.amazon.com/bedrock/home#/api-keys/long-term/create). |

#### A model on your own computer (Ollama, LM Studio)

On OpenBot Desktop, your Bots can run on a model server on the same computer. In Settings, AI
providers, choose **Any OpenAI-compatible endpoint** and type:

| Server | Address | Model name | Key |
| ------ | ------- | ---------- | --- |
| Ollama | `http://localhost:11434/v1` | The name `ollama list` shows, such as `llama3.2:latest` | Leave it empty |
| LM Studio | `http://localhost:1234/v1` | The model's name in LM Studio | Leave it empty, unless you set one |

Keep the server's own settings as they are: Ollama listens on this computer only
([Ollama's FAQ](https://docs.ollama.com/faq)), and OpenBot Desktop reaches it there on macOS and
Windows. `localhost`, `127.0.0.1` and `[::1]` all work, and the address stays as you typed it. If
OpenBot says it couldn't reach the address, start the model server and press **Connect** again.

- **OpenBot Cloud** runs on another computer, so it refuses `localhost` and every private address
  ("localhost is on a private network, so OpenBot won't reach it."). That includes OpenBot Desktop
  while it is connected to OpenBot Cloud. Use an OpenBot that runs on your computer, or give the
  model server an address the internet reaches, with a key.
- **Self-hosted OpenBot in a container** dials `localhost` as the container itself. Set
  `OPENBOT_THIS_MACHINE_CONTAINER_HOST=host.docker.internal` for the Compose file, which gives the
  server `OPENBOT_THIS_MACHINE_HOST`. With Docker Engine on Linux that name is Docker's bridge
  address, which a server listening on `127.0.0.1` alone doesn't answer: have Ollama listen there
  too, with `OLLAMA_HOST=172.17.0.1:11434` (or your bridge's address).

#### Amazon Bedrock

Amazon Bedrock's row asks for two things: the AWS Region your Bots' models run in, and a Bedrock API
key. A long-term key is the one a connection can keep; a short-term key lasts 12 hours at most
([Bedrock API keys](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys.html)). The
regions offered are the commercial ones where Bedrock takes API keys
([supported Regions](https://docs.aws.amazon.com/bedrock/latest/userguide/api-keys-supported.html));
a GovCloud address still connects on the OpenAI-compatible endpoint's row.

Bedrock pairs a model with the region it is called in. The model list offers only what your account
can call in the connection's region, and where AWS serves a model only through a cross-region
inference profile (Claude Sonnet 5.5 is one), it offers the profile, not the bare model
([cross-region inference](https://docs.aws.amazon.com/bedrock/latest/userguide/cross-region-inference.html)).
A model that isn't available in the region, or a profile of another geography (a `us.` profile on a
connection in Europe), is refused in words that say so. Moving a connection to another region starts
it on the global Claude Sonnet 5.5 profile, which every offered region can call. Models that can't
call tools aren't offered, since no Bot can work on them.

Every Bot runs on a Bedrock connection: the built-in Bots through Bedrock's own Converse API, and
the engines and Bots connected over AG-UI through OpenBot's model gateway, on OpenAI's or
Anthropic's API as each speaks it. OpenBot Desktop keeps a Bedrock connection as an OpenAI-compatible
endpoint at Bedrock's address, and the server knows it as Amazon Bedrock by that address.

OpenRouter names its models `vendor/model`, as its [model list](https://openrouter.ai/api/v1/models)
gives them ([OpenRouter quickstart](https://openrouter.ai/docs/quickstart)). A LiteLLM proxy
answers OpenAI's API under `/v1` on port 4000 ([LiteLLM proxy](https://docs.litellm.ai/docs/proxy/quick_start)),
and its model names are the ones its config sets. On OpenBot Desktop a proxy on this machine
(`localhost`) is reached as [a model on your own computer](#a-model-on-your-own-computer-ollama-lm-studio)
is. On OpenBot Cloud a private address is refused, so the proxy needs an address the internet reaches.

Without the picker, the same gateways are addressed the usual way:

```sh
OPENAI_BASE_URL=https://openrouter.ai/api/v1
OPENAI_API_KEY=sk-or-...
BOT_MODEL=anthropic/claude-sonnet-5.5
```

Two things are worth knowing before pointing a deployment at any gateway. Not every catalogue entry accepts tools, and a Bot without tool calling cannot drive its computer; the model list says which do. And a model that takes tools only through the Responses API (see the next paragraph) needs an endpoint that implements it, not only chat completions. `BOT_RESPONSES_API=true` is read only by the example Bots in `examples/langgraph-bot` and `examples/mastra-bot`, where it turns that API on for a model they do not recognize; the managed Bot and the built-in Bots do not read it.

The built-in Bots call a gateway's Chat Completions API (`/chat/completions`), which every OpenAI-compatible endpoint serves, unless their model takes tools only through the Responses API: `gpt-5.6` and later, the `-pro` models and `gpt-5.3-codex`, under a gateway's `openai/` name too. For those they call `/responses`, which a gateway or a proxy in front of OpenAI also serves. `COPILOTKIT_OPENAI_API=responses` or `chat` picks one API for every model instead. When OpenBot picks `/responses` itself, the server logs `openai-api` once at start-up, naming the model; a value you set is never changed, `chat` included, and any other value is an error when a built-in Bot runs.

## The model list

The model picker in a Bot's composer offers the models the deployment's credential can use, and how hard each one can think, per conversation and turn by turn: a change applies to the next message. It applies to built-in Bots and to the harness picked in setup when it is OpenBot's own LangGraph or Claude Agent SDK harness; a Bot on any other framework picks its own model.

Who decides what is offered depends on who uses the deployment. With `OPENBOT_SINGLE_USER=true` (OpenBot Desktop among them), the one person is offered every model the credential lists, and no allowlist narrows it. In a team, people pick among the models an admin allows in Admin, AI providers; until an admin allows one, people get the default and see no picker (in the new design, a picker that says Auto and offers nothing else, as it does wherever one model is all there is). An allowed model the provider stops listing drops out on its own, and a pick saved on it runs on the default. "Only allowed models" in the same place also refuses runs on any other model, a remote Bot's own included.

| Signed in with | Models listed from | Thinking levels from |
| -------------- | ------------------ | -------------------- |
| OpenAI key | `GET https://api.openai.com/v1/models`, chat models only, dropping any past its `shutdown_date` | models.dev |
| Anthropic key | `GET https://api.anthropic.com/v1/models` | Anthropic's own `capabilities.effort` |
| Google key | Google's model list (the OpenAI-compatible `/models`) | models.dev |
| xAI key or sign-in | `GET https://api.x.ai/v1/language-models` | xAI's own `capabilities.reasoning_effort` and default |
| ChatGPT plan | the plan's own Codex listing, read on the plan's sign-in through the server's model gateway (or by a LangGraph harness of your own, named by `CHATGPT_PLAN_HARNESS_URL`) | the plan's `supported_reasoning_levels` and default |
| Claude plan | `GET https://api.anthropic.com/v1/models` with the plan's token | Anthropic's own `capabilities.effort` |
| Any other `OPENAI_BASE_URL` | the endpoint's `/models`, as it is | models.dev, for names it knows |

The default, when nobody has picked, is the operator's model: `BOT_MODEL`, or the model chosen on the Desktop setup screen, while the credential lists it. When nobody named one, or the named one is not in the credential's list (a ChatGPT plan given `gpt-5.5`, say), the default is the middle of the provider's current line: the newest model of each line still current, ordered by price, and the one in the middle (GPT-6.1 Terra, Claude Sonnet, Gemini Flash). A person who signs in with their own Claude or ChatGPT plan and never picks starts on the plan's strongest everyday model at medium thinking, as Claude Code and Codex do: Claude Opus 5.6 or GPT-6.2 Sol. Claude Opus 5.5 and Sonnet 5.5 stay listed, and a conversation that picked one keeps it. A gateway keeps the model its operator named while it lists it. Nothing in OpenBot names a model on the operator's behalf: `docker-compose.yml` leaves `BOT_MODEL` empty when unset, and the Desktop writes it only for a model the person chose. A model nothing describes yet is still listed, and runs on its own default effort.

Nothing in this is a table OpenBot ships. The listing and the capability data are read at start-up and then every six hours in the background, never on a message. A refresh that fails keeps the last good list. When a provider refuses a model as unknown or unsupported, the list is read again at once, at most once a minute, so a retired model drops out without waiting. Set `OPENBOT_MODEL_CAPABILITIES_URL` to a mirror of models.dev, or `off`.

### A Bot's allowed models

Where Bot Admin is on, a Bot admin can narrow the picker for one Bot: open the Bot's **Settings**, then **Allowed models** under **Default model**. **All accessible models** keeps every model the organization and the person's teams allow. **Only specific models** offers only the ones ticked; the Bot's default model is always among them. The list only ever narrows: a model the organization or a team doesn't allow stays off, whatever the Bot's list says. Models are named `provider/model`, as the organization's allowlist and team lists name them. A Bot that brings its own model, such as one connected over AG-UI on its own framework, says the list doesn't apply to it. A person can also ask their Bot to do it ("only let the Sales Bot use Claude Sonnet"); it shows the models that come in and go on an approval card first.

In a conversation with that Bot, the model picker and the model card a Bot shows list only the models its list allows, with the Bot's default among them. So does the picker before the conversation starts, once the Bot is chosen: on Home with the Bot named with `@` or opened from the Bot, and on **New conversation** with the Bot in To. Until a Bot is chosen, the picker lists every model you may use. Picking a model it doesn't allow, in a tab opened before the list changed or through the API, is refused: the picker says "*Bot* doesn't allow that model. Pick another one, or ask one of its Bot admins to allow it." and drops the model from its list.

In a conversation with more than one Bot, the picker and the model card list only the models every Bot in it allows; a Bot that allows every model narrows nothing. Picking one a Bot there doesn't allow is refused with the same sentence, naming that Bot. Where the Bots share no model, there is nothing to pick: the card says "No model is allowed by every Bot here, so each Bot answers on its own default."

## Voice dictation

Dictation inserts recorded speech into the composer for review before sending. It works with any
agent because the agent receives an ordinary text message. Audio configuration is independent of
the chat model provider; neither `OPENAI_BASE_URL` nor `OPENAI_API_KEY` is inherited.

| Variable | Meaning |
| --- | --- |
| `TRANSCRIPTION_PROVIDER` | `openai-compatible`, the first transcription adapter. Unset with all other transcription variables unset disables dictation. Setting any of them requires this, `TRANSCRIPTION_BASE_URL` and `TRANSCRIPTION_MODEL`, or the server refuses to start. |
| `TRANSCRIPTION_BASE_URL` | Required. Explicit HTTP(S) API base URL, including the version path if required, with no credentials, query or fragment. The adapter appends `/audio/transcriptions`. |
| `TRANSCRIPTION_MODEL` | Required model name, passed verbatim to the configured service. |
| `TRANSCRIPTION_API_KEY` | Dedicated server-side bearer credential. Optional for services that intentionally require no authentication. |

For OpenAI, set the base URL to `https://api.openai.com/v1` and select an available transcription
model such as `gpt-transcribe`. A compatible local endpoint can instead use
`http://127.0.0.1:8000/v1` and its own model name. Compatibility with chat completions alone does
not imply transcription support. See the [OpenAI transcription guide](https://developers.openai.com/api/docs/guides/speech-to-text).

The composer shows the microphone when the service is configured. Browser microphone access needs
HTTPS or localhost. While recording, a live waveform replaces the editor and normal controls.
Press **Stop** to transcribe into the draft, **Send** to transcribe and submit, or **Cancel** to
discard the recording. **Retry** retries a failed transcription with the same selected action.
Text is appended to the current draft, preserving edits, mentions, and files. A failed send restores
the combined draft through the normal message flow. The waveform shares the recorder's microphone
stream and does not use an ElevenLabs service or credential.

The browser stops recording at two minutes. Uploads are limited to 10 MiB, and provider requests
time out after 60 seconds. There is at most one active transcription per user and eight per server
process. These are concurrency limits, not a distributed usage quota; deployments requiring spend
quotas should also enforce them at their audio gateway. Provider failures never switch to another
service. OpenBot keeps audio in memory only, retaining a failed recording in the browser for retry
until cancellation or navigation. Your configured provider's retention policy still applies.

Dictation is separate from live voice calls and does not enable them automatically.

## Live voice calls

The waveform button in an existing channel opens a floating call widget. The realtime voice model
handles conversation, advice, and brainstorming directly, using the selected agent's identity.
Requests needing tools, connected accounts, current facts, or specialist work are delegated to that
channel's existing agent. Delegated requests, agent replies, tools, and generated interfaces use the
normal AG-UI thread. The voice model speaks the returned result and continues the conversation.
Joining includes recent thread messages and previous voice chats, capped at 12,000 characters.

Ending a nonempty call saves its text transcript to the database and creates a compact, expandable
Voice chat card in the same channel. A separate summary request uses the deployment's default chat
model and its existing credential: OpenAI-compatible or Anthropic API keys, Claude or ChatGPT plan
sign-in, or the deployment's xAI OAuth proxy. It does not need a separate OpenAI key when
another provider is selected. Plan summaries use an isolated conversation with no tools. A failed
summary leaves the saved transcript available with a retry button. A successful retry updates the
sidebar preview only while that call is still the latest activity. Interrupted answers are marked
as interrupted rather than treated as fully heard.
Later voice calls and typed agent requests receive the saved voice context. Voice cards are stored
separately from AG-UI messages; ordinary voice conversation does not trigger an agent run.

The browser temporarily keeps unconfirmed transcripts in a local outbox scoped to the signed-in
user, so a failed save or closing the tab can be recovered on returning to the channel. Confirmed
saves are removed from that outbox. No call audio is recorded by OpenBot.

| Variable | Meaning |
| --- | --- |
| `VOICE_PROVIDER` | `openai-realtime` or `xai-realtime`. All voice variables unset disables calls. Setting any of them requires this, `VOICE_MODEL` and `VOICE_API_KEY`, or the server refuses to start. |
| `VOICE_MODEL` | Required realtime voice model available to your provider account. |
| `VOICE_API_KEY` | Required server credential. Set explicitly; no chat or dictation credential is inherited. Bun `.env` files can explicitly reference `$OPENAI_API_KEY` or `$XAI_API_KEY`. |
| `VOICE_NAME` | Provider voice name; defaults to `marin` for OpenAI or `ara` for Grok. |

OpenAI uses WebRTC, with an authenticated OpenBot endpoint exchanging the browser's SDP offer
using server-owned session configuration. Grok uses WebSocket PCM audio at 24 kHz; OpenBot mints
a short-lived client credential and returns the configured session. Permanent keys stay on the
server. Microphone audio travels directly between the browser and the chosen voice provider.
These are separate transports behind one call interface; an OpenAI-compatible transcription API
does not imply realtime voice support.

Calls require HTTPS or localhost, microphone permission, and browser audio playback. You can mute,
minimize, or end the call. Joining is silent: the agent waits for you to speak. Mute affects only
your microphone; you can still hear the agent. The compact widget shows both participants, with
optional live captions in call settings. Speaking interrupts audio playback. With OpenAI, background
noise such as typing and footsteps is filtered out before the provider decides someone is speaking
(`far_field` noise reduction), so it doesn't interrupt; the browser's own noise suppression is on
for every provider. Agent actions already started
continue until completion or the stop button in chat is pressed; hanging up does not undo work.
A second agent request while the thread is busy is refused with an explanation rather than run
concurrently. Existing typed-message queuing remains available. Switching channels or leaving the
page ends the call. A call has no time limit of its own. A provider session does (OpenAI Realtime:
60 minutes), so after 50 minutes, at a pause, the call moves to a new provider session that is
handed what was said, and the person hears no break. A session that drops reconnects the same
way; the call ends only if that fails. Actions are never repeated. A call too long to save as one
transcript is saved in parts while it goes on.

Configuration enables the voice call button but does not prove provider/model availability. Connection
failures appear in the widget while text chat remains available. The call endpoint verifies channel
membership and limits connection attempts. OpenBot does not record call audio; provider retention
policies apply. See [OpenAI WebRTC](https://developers.openai.com/api/docs/guides/voice-webrtc) and
[Grok Voice](https://docs.x.ai/developers/model-capabilities/audio/speech-to-speech).

## Authentication

| Variable                     | Meaning                                                                                |
| ---------------------------- | -------------------------------------------------------------------------------------- |
| `OPENBOT_SINGLE_USER`        | One fixed administrator and no sign-in. **Required** when no identity provider is configured, or the deployment refuses to start. Refused on a public address. Ignored when a provider is configured. |
| `OPENBOT_INSTALL_TOKEN`      | The install's own token. The personal edition only admits requests carrying its install's token: a browser once through `/api/install/enter?token=<token>&to=/`, which leaves it a cookie, and a script in the `X-OpenBot-Install-Token` header. OpenBot Desktop and the Recorder keep the token out of every address they open: they `POST /api/install/codes` with the header, and open `/api/install/enter?code=<code>&to=/` with the code it answers, which is good once for a minute. **Required** for a single-user server in a container. OpenBot Desktop and `scripts/start.sh` generate it. API keys on `/api/v2` do not need it. |
| `GOOGLE_OAUTH_CLIENT_ID`     | Google OAuth client id.                                                                |
| `GOOGLE_OAUTH_CLIENT_SECRET` | Google OAuth client secret.                                                            |
| `MICROSOFT_OAUTH_CLIENT_ID`  | Microsoft Entra ID application id.                                                     |
| `MICROSOFT_OAUTH_CLIENT_SECRET` | Microsoft Entra ID client secret.                                                   |
| `MICROSOFT_OAUTH_TENANT_ID`  | Directory to admit. `common` by default, which admits personal accounts too; a GUID admits one directory. |
| `MICROSOFT_OAUTH_API_SCOPE`  | OpenBot's own API in Entra, as a scope. `api://<client id>/.default` by default. See [Company systems behind Microsoft Entra](#company-systems-behind-microsoft-entra). |
| `MICROSOFT_OAUTH_ALLOWED_CLIENTS` | The apps that may call OpenBot with a person's Entra token, as client ids separated by commas. Unset, no app may. An entry that is not a client id (a GUID) refuses to start. See [Company systems behind Microsoft Entra](#company-systems-behind-microsoft-entra). |
| `OKTA_OAUTH_CLIENT_ID`       | Okta client id.                                                                        |
| `OKTA_OAUTH_CLIENT_SECRET`   | Okta client secret.                                                                    |
| `OKTA_OAUTH_ISSUER`          | Which Okta, for example `https://example.okta.com/oauth2/default`.                     |
| `OKTA_OAUTH_SCOPES`          | Optional. The scopes sign-in asks for, separated by spaces or commas, always including `openid`. Unset, it asks for `openid profile email`; set `openid` for a provider that grants nothing else. |
| `APPLE_OAUTH_CLIENT_ID`      | Sign in with Apple's Services ID, such as `com.example.openbot.web`. See [Sign in with Apple](#sign-in-with-apple). |
| `APPLE_OAUTH_TEAM_ID`        | Your Apple Developer team id.                                                          |
| `APPLE_OAUTH_KEY_ID`         | The id of the Sign in with Apple key.                                                  |
| `APPLE_OAUTH_PRIVATE_KEY`    | The contents of that key's `.p8` file. The server makes the client secret Apple asks for from it; there is no secret to copy from Apple. |
| `APPLE_OAUTH_APP_BUNDLE_IDENTIFIER` | Optional. An iPhone app's bundle id, so sign-in from that app's own Sign in with Apple is accepted as well as the web's. |
| `BETTER_AUTH_SECRET`         | At least 32 characters. Required with any provider.                                    |
| `BETTER_AUTH_URL`            | Public API server base URL, where OAuth callbacks return. Required with any provider.  |
| `TRUSTED_ORIGINS`            | Comma-separated app origins accepted by the API, plus every host in a registered OIDC provider's discovery document. Unset, sign-in accepts the app on port 3010 at `127.0.0.1`, `[::1]` and `localhost`. |
| `INITIAL_ADMIN_EMAILS`       | Comma-separated administrators. **Required** with any provider.                        |
| `OPENBOT_PUBLIC_URL`         | Public address of this API. Defaults to `BETTER_AUTH_URL`.                              |
| `OPENBOT_API_URL`            | Where programs reach this same server, when that is another address: one whose edge never asks a caller to prove it is a person (no bot check, no challenge page). Every address OpenBot gives a program is on it: a goal trigger's webhook address, a GitHub repository's webhook address, token requests, SCIM. People's browsers stay on `OPENBOT_PUBLIC_URL`. Defaults to `OPENBOT_PUBLIC_URL`. |
| `OPENBOT_APP_URL`            | Where the browser app is served. Defaults to the first `TRUSTED_ORIGINS` entry, then the public address. |
| `SIGNIN_ALLOWED_EMAIL_DOMAINS` | Comma-separated email domains admitted at sign-in. Empty means no opinion. Exact, no wildcards. |
| `OPENBOT_ORGANIZATION_AUTH_URL` | An OpenBot deployment that verifies employee identity and roles. Decides sign-in ahead of `OPENBOT_SINGLE_USER`. |
| `CLIENT_IP_HEADER`           | Optional. The one request header your front door writes the caller's own address in, such as `cf-connecting-ip`, so sign-in attempts are limited per person rather than per proxy. Unset, the address is read from `X-Forwarded-For` only when it holds exactly one. Set it only where every request comes through the proxy that writes it. A value that is not a header name refuses to start. |
| `OPENBOT_RECORDER_EXTRA_EXTENSION_IDS` | Extra extension ids OpenBot trusts besides the Recorder's own, for a fork or a build signed with another key. Comma separated, each 32 letters from a to p, or the server refuses to start. Unset trusts only the Recorder's own id. |

**Some variables belong to the desktop app, not to you.** A desktop installation runs the
[personal edition](personal-edition.md#openbot-desktop), so it writes `OPENBOT_EDITION=personal`,
`TENANT_PACKAGE_DIR=../examples/personal` and `COMPUTER_PERSON_ID=personal`, and writes
`COMPUTER_SUPERVISOR_URL` and `COMPUTER_SUPERVISOR_CONTAINER_URL` empty. It also writes these into
its own deployment's `.env` and owns their values: `OPENBOT_MODEL_OAUTH_FILE`,
`OPENBOT_CHATGPT_SIGN_IN_FILE`, `OPENBOT_CLAUDE_SIGN_IN_FILE`, `CHATGPT_AUTH_FILE`,
`CLAUDE_CODE_OAUTH_TOKEN`, `COMPUTER_LOOPBACK_RELAYS` (see the computer table below), and the
`PICKED_HARNESS_*` names that describe the Bot picked during setup
(`PICKED_HARNESS_IMAGE`, `PICKED_HARNESS_URL`, `PICKED_HARNESS_PORT` and the rest). The server reads
`PICKED_HARNESS_IMAGE` and `PICKED_HARNESS_URL` to hand that Bot `MANAGED_AGENT_TOKEN`, and refuses to
start when they are set without it. It hands the server `OPENBOT_DESKTOP_HOST_TOKEN` too, minted on every
Start and never written to `.env`: its folder worker answers the server with it, and without it the
server has no desktop host, so Settings → Computer says folders need OpenBot Desktop (see
[Folders on this computer](personal-edition.md#folders-on-this-computer)). It also hands the server
`OPENBOT_HOST_OS` on every Start, never from `.env`: the computer's system (`windows`, `macos` or
`linux`). On Windows the desktop sets Windows permissions on its sign-in files and their folders,
and the server, which sees them through WSL2 with Linux modes Windows doesn't have, then no longer
checks those modes. `windows` is handed only once those permissions are set. On a drive that keeps
none (exFAT, some network drives) it is left empty, OpenBot starts as before, and only a ChatGPT
sign-in is refused, saying to install OpenBot on an NTFS drive.
When a model provider is connected by OAuth rather than by key, the
desktop also points `OPENAI_BASE_URL` at OpenBot's own loopback route and sets `OPENAI_API_KEY` to a
local proxy credential rather than a provider key, so those two do not mean what the table above says
in that mode. A server you configure yourself is unaffected by all of this.

**With no provider at all, `OPENBOT_SINGLE_USER=true` is required.** A deployment that configures
nothing to sign anybody in and does not say that was deliberate refuses to start, naming what to
configure, because a public URL where every visitor is an administrator fails silently. `NODE_ENV`
does not enter into it. `.env.example` ships the line switched on, so a clone runs with no
configuration at all. `OPENBOT_DEV_NO_AUTH=true`, the flag's former name, is still honoured.

**But not on a public address.** The flag says you meant an open deployment; it does not say who can
reach it. If `OPENBOT_PUBLIC_URL`, `OPENBOT_APP_URL` or any `TRUSTED_ORIGINS` entry is an address
the public internet routes to, the deployment refuses to start and names it. Loopback is silent. A
private address is allowed and warned about once at boot, because a home server, a Tailnet, a VPN
address and a `.local` name are what this flag is mostly used for, and anybody on that network is
the administrator. A value that cannot be parsed as a URL counts as public, because nobody checked
it.

**And only to this machine, unless you name more.** The administrator is admitted only for a request
addressed to one of this machine's own names (`localhost`, `127.0.0.1`, `[::1]`) or the host of a
configured URL, so a web page whose name was pointed at your machine is not it. Where the server runs
outside a container and no address beyond this machine is
configured, it is admitted only for a caller on this machine, and the app's own servers
(`app/serve.ts`, the Vite dev server) answer only this machine too. To open it from another machine
on your network, set `OPENBOT_APP_URL` (or `TRUSTED_ORIGINS`) to the address they use. OpenBot's
image sets `OPENBOT_IN_CONTAINER=true`, because there every caller arrives through the
container engine, so the caller is not checked. That covers OpenBot Desktop and `scripts/start.sh`,
which run the server from that image: there `docker-compose.yml` publishes the server's ports on
this machine's loopback addresses only. Set it yourself only for a container of your own that runs
this server. Routes
that containers and services call back on (Bots' tool calls, the model proxy)
prove themselves with their own secrets and are not affected.

**A single-user deployment has its own identity at Composio or Arcade.** Both keep accounts apart
by a user id OpenBot sends, and the one person of every single-user deployment is `dev-local-user`,
so two of them on the same `COMPOSIO_API_KEY` or `ARCADE_API_KEY` used to share one set of
connections: one deployment's Gmail, or its consent to Google, was used by the other, and a
disconnect in one ended it for both. Now each is given its own user id at its broker,
`dev-local-user:` and a random part, at its first start with that broker's key, and keeps it in its
database (the `brokered_identities` table, one row per broker), so it is the same after a restart
and on every replica. Only the name at the broker changes: threads, memory and everything else stay
with `dev-local-user`.

A deployment that already had connections under `dev-local-user` gets its own id too, at the same
start, and **connects each of its apps once more**. Neither broker can move a connection to another
user id: Composio's connected-account update takes no user id, and Arcade's user connections can
only be listed and deleted. Nor can either say which deployment made a connection under the shared
id, and before this change one deployment opening an app another had connected recorded that
account as its own. So at that start the deployment removes its own records of connections under
`dev-local-user` (its `brokered_connections` rows for the active broker whose `user_id` and
`vendor_user_id` are both `dev-local-user`), logs the apps it removed as
`single-user-connections-retired`, and asks the broker nothing. Each app then reads as not connected
and one Connect files it under the new id. The accounts themselves stay at the broker under
`dev-local-user`, because another OpenBot on the same key may still be using them. If this was the
only OpenBot on its key, remove them there: they are Composio's connected accounts for user id
`dev-local-user`, and Arcade's user connections for `user_id=dev-local-user`
(`GET /v1/admin/user_connections`).

A consent begun under `dev-local-user` before that start and finished after it is refused, and the
person is asked to press Connect again; nothing held under `dev-local-user` is confirmed or
withdrawn. A deployment that signs people in keeps filing each person under their own id. To see
the id in use, run `select provider, vendor_user_id from brokered_identities`; no row for the
active broker means the person's own id. That is also the `--user` to give
`bun run composio:smoke`.

**`SIGNIN_ALLOWED_EMAIL_DOMAINS` decides who may sign in**, as distinct from who is an
administrator once in. Matching is exact with no wildcards, so `example.com` admits neither
`sub.example.com` nor `evil-example.com`, and both sides go through the same IDNA normalisation, so
a rule may be written `@Example.COM.` or in punycode and still mean what it says. Two arrangements
are refused at start-up rather than documented and hoped for: a list that normalizes to nothing,
which `@` and a stray `.` both produce, because it is a non-empty list no address can match; and a
list combined with a `MICROSOFT_OAUTH_TENANT_ID` that names no directory (`common`, `organizations`
or `consumers`), because there the address the list is checked against is one the signing-in tenant
writes for itself. A production deployment that names no domains and leaves the tenant multi-tenant
is warned rather than refused.

**`OPENBOT_ORGANIZATION_AUTH_URL` names an authority, not a provider.** It must be an HTTPS OpenBot
origin, or HTTP on loopback, and a bare origin: a username, password, query, fragment or any path
other than `/` is refused at start-up. Naming one settles sign-in by itself, ahead of
`OPENBOT_SINGLE_USER`.

**A browser connected with the OpenBot Recorder is signed in as its person, and only while they
are.** Its connection ends after a week unused, as a session does, or, with
`OPENBOT_ORGANIZATION_AUTH_URL`, when the organization session cookie it was connected with expires.
It ends at once when the person signs out, when their sessions are ended any other way (signing out
everywhere, the directory deactivating them where the deployment keeps one organization, SSO-required
being turned on, or their organization ending the session), and when they are removed. Where the
deployment may hold several, a browser connected in the organization a directory removed them from is
refused from its next request. A sign-out that cannot end their Recorder connections does not happen:
the person is told to try again, still signed in, and a `recorder.sign_out_failed` row goes on the
audit trail.

**Recordings cannot be deleted from OpenBot yet.** A recording goes from the person's browser to
Intelligence, into their own Learning space (see [Automatic Learning](automatic-learning.md));
OpenBot keeps only which recordings are whose. Intelligence has no API a server credential can call
to delete a recording, or a Learning space that still holds one, so nobody can delete a recording
from OpenBot, and a person's recordings stay in Intelligence after they are removed from OpenBot.

**Any one provider turns sign-in on**, and several may be configured at once. So does embedded
sign-in (`OPENBOT_EMBED_ISSUER`, below), which may be the only way in. Each provider's id and
secret must be set together, Okta additionally needs its issuer, Apple needs its Services ID, team
id, key id and private key together, and any of them requires
`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` and `INITIAL_ADMIN_EMAILS`. Every incomplete combination is
refused at start-up rather than at somebody's first attempt to sign in, and so are the leftovers of
one: `BETTER_AUTH_SECRET` or `BETTER_AUTH_URL` with no provider, and `OKTA_OAUTH_ISSUER` or
`OKTA_OAUTH_SCOPES` without Okta's id and secret.

`INITIAL_ADMIN_EMAILS` is required because nothing else grants the administrator role at first: an
address it names becomes an administrator at every sign-in and cannot be demoted from the People
screen, which is what guarantees a way back in. Everybody else's role is decided there instead.

SAML and OpenID Connect providers are not configured here. They are registered while the deployment
runs, under Admin → Identity providers, and routed by email domain.

Signing in through an organization's provider makes the person a member of that organization.
Somebody an admin suspended (Admin → People → **Suspend**, `suspendPerson`) has no access to the
organization until an admin presses **Reactivate** (`reactivatePerson`): neither signing in again nor
the directory ends a suspension.
Somebody the organization removed (Admin → People → **Remove**, `revokePersonAccess`, or its SCIM
directory) is not made a member again by signing in through its provider: they stay removed until an
admin presses **Restore** (`restorePersonAccess`), they accept a new invitation, or, for a removal
by the directory, the directory makes them active again.

**Registering an OpenID Connect provider needs its endpoints in `TRUSTED_ORIGINS`.** Better Auth
fetches the discovery document and refuses any endpoint inside it that is not a trusted origin, which
is what stops a registration pointing the deployment at an address of somebody else's choosing. It is
every host in the document and not only the issuer, so a Google issuer also needs
`oauth2.googleapis.com` and `openidconnect.googleapis.com`; a typical Okta tenant serves all of them
from one host and needs only that. A registration refused this way names the host it objected to.

What is registered belongs to the deployment rather than to whoever registered it. Every
administrator sees the same list and can remove any of it, and a provider outlives the person who
added it. The client secret and any SAML signing material are encrypted at rest with
`KEY_ENCRYPTION_KEY`.

The redirect URI to register with each provider is `<BETTER_AUTH_URL>/api/auth/callback/<provider>`,
where `<provider>` is `google`, `microsoft`, `okta` or `apple`.

`OPENBOT_PUBLIC_URL` and `OPENBOT_APP_URL` matter only for a connector each person connects their own account to, such as Google Drive.

`OPENBOT_PUBLIC_URL` builds the redirect URI the vendor sends somebody back to after they consent, which has to match what an administrator registered with that vendor character for character, so it comes from configuration rather than from the incoming request. Most deployments never set it, because `BETTER_AUTH_URL` is already the same public address. With neither, the Apps page says the deployment cannot complete a consent flow, and no account can be connected.

`OPENBOT_APP_URL` is where the callback sends the person afterwards. It is a separate setting because the app and the API are separate addresses: locally the app is Vite on `3010` and the API is `3001`, so a relative redirect would land on the API, which serves no pages. A deployment serving both from one origin can leave it unset.

A [Composio](plugins/composio.md) app needs `OPENBOT_APP_URL` and nothing else of the two: the consent lives at the broker, so no redirect URI of ours is registered anywhere, but the address Composio returns somebody to has to be absolute and this is where it comes from. Connecting a brokered account refuses where it resolves to nothing, rather than sending somebody to a consent screen with no way back.

### Sign in with Apple

The sign-in screen offers Continue with Apple once `APPLE_OAUTH_CLIENT_ID`, `APPLE_OAUTH_TEAM_ID`,
`APPLE_OAUTH_KEY_ID` and `APPLE_OAUTH_PRIVATE_KEY` are set. Everything they name is made in your
Apple Developer account, under Certificates, Identifiers & Profiles.

1. **An App ID with Sign in with Apple.** Turn on the Sign in with Apple capability for it.
2. **A Services ID, for the web.** Turn on Sign in with Apple for it, with that App ID as its primary,
   and configure it with the domain OpenBot is reached at and the return URL
   `<BETTER_AUTH_URL>/api/auth/callback/apple`. Its identifier is `APPLE_OAUTH_CLIENT_ID`.
3. **A key.** Create a key with Sign in with Apple, for the same App ID, and download its `.p8`
   file; Apple lets you download it once. Its key id is `APPLE_OAUTH_KEY_ID`, the file's contents are
   `APPLE_OAUTH_PRIVATE_KEY`, and `APPLE_OAUTH_TEAM_ID` is the team id shown on your developer
   account. Apple has no client secret to copy: the server makes the one Apple asks for from this
   key itself.

**Apple needs HTTPS on a real domain.** It accepts no `localhost`, no IP address and no plain
`http://` as a domain or return URL, so Apple sign-in can't be tried at `http://localhost:3001`.
Use the deployment's own address, or a tunnel with a valid certificate.

**Apple comes back by posting a form.** Apple returns somebody to the return URL by submitting a form
from `https://appleid.apple.com`, another site than OpenBot's. The server trusts that origin for
Apple's callback by itself, so it does not go in `TRUSTED_ORIGINS`.

**Register where OpenBot's mail comes from.** Somebody signing in can choose Hide My Email, and
OpenBot then gets an address at `privaterelay.appleid.com` that forwards to theirs. Apple forwards
mail to those addresses only from sources you register: under Services, configure Sign in with Apple
for Email Communication and add the domain or address OpenBot's mail is sent from. The domain needs
an SPF record, and DKIM where your mail provider sends from its own domain. Mail from a source that
isn't registered bounces, so invitations and notices never reach people who hid their address.
See Apple's [Configure private email relay service](https://developer.apple.com/help/account/capabilities/configure-private-email-relay-service/).

`APPLE_OAUTH_APP_BUNDLE_IDENTIFIER` is only for an iPhone app that signs people in with Apple
itself: its bundle id, so the server accepts that app's sign-in as well as the web's.

### Company systems behind Microsoft Entra

A company MCP server protected by Entra can be reached as the signed-in person, so the system sees
the real person with only their access, never a shared service account. An admin adds it as a
server by URL and marks it with the system's Entra scope:

```http
PUT /api/v2/organizations/{organizationId}/apps/hr
Idempotency-Key: <a key of your own>
{ "title": "HR", "url": "https://hr.example.com/mcp", "entraScope": "api://hr-api/.default" }
```

Each call then goes out with a token Entra issues for the person asking, through Microsoft's
on-behalf-of exchange (`requested_token_use=on_behalf_of`) with that scope. The token it exchanges
is the person's token to OpenBot's own API: the one their app sent, or, for work nobody is watching
(routines, proactivity), one OpenBot gets from their stored Microsoft sign-in. Tokens are reused until
a few minutes before they expire. A person who has not signed in with Microsoft, whose sign-in has
expired, or whose admin has not granted OpenBot access to the system or to OpenBot's own API is told
so in those words.
Marking a server this way needs Microsoft sign-in configured. Adding the same server again without
`entraScope` keeps the mark; send `"entraScope": null` to reach it on a token again. The server's
page under Connectors shows the mark and its scope.

**Apps can call OpenBot with an Entra token.** An app that signed somebody in with Entra asks for a
token to `MICROSOFT_OAUTH_API_SCOPE` and sends it as `Authorization: Bearer <token>` on any API or
agent request. It is checked against the directory's published keys, its issuer (the directory
`MICROSOFT_OAUTH_TENANT_ID` names, so this needs the GUID rather than `common`), its audience
(OpenBot's client id or the scope's `api://` identifier) and its expiry, and the request runs as
that person exactly as a signed-in browser does. Somebody OpenBot has not seen before is signed in
the way Microsoft sign-in signs them in, under the same SSO, domain and removal rules.

**Only the apps you list can do this.** Entra issues a token for OpenBot's API to any app that a
person or an admin consents to, including other companies' multi-tenant apps if your tenant lets
people consent to apps themselves. So OpenBot also checks the token's `azp` claim, the client id of
the app the token was issued to, against `MICROSOFT_OAUTH_ALLOWED_CLIENTS`. A token from any other
app is refused, and the server logs `entra-token-client-not-allowed` with that app's client id.
With the setting unset, no app can call in. Routines and proactivity still reach marked servers from
each person's stored Microsoft sign-in.

**Routines need a browser sign-in once.** A token from a person's app lasts 60 to 90 minutes and
is kept in memory only, so it can't stand in for them later. Work nobody is watching (routines,
proactivity) uses their stored Microsoft sign-in, which only signing in to OpenBot in the browser
with Microsoft creates. Someone who has only ever used OpenBot through an app is asked to do that
once, in the message their routine leaves.

In Entra, on OpenBot's app registration:

1. **Expose an API** (an Application ID URI such as `api://<client id>` and a delegated scope such
   as `access_as_user`), and set `requestedAccessTokenVersion` to `2` in the manifest so its tokens
   name the directory's v2.0 issuer. Then add that scope to the registration's own API permissions
   (under My APIs) and grant admin consent: OpenBot asks Entra for a token to its own API from each
   person's stored sign-in, and without the consent Entra refuses with `AADSTS65001`.
2. **Add a delegated API permission for each company system** to OpenBot's app registration, and
   grant admin consent.
3. **Let the company's apps request tokens for OpenBot's API**: add them as authorized client
   applications of the scope from step 1, or have them request it with consent.
4. **List those apps' client ids in `MICROSOFT_OAUTH_ALLOWED_CLIENTS`.** Step 3 decides which apps
   Entra issues tokens to. This setting decides which of those tokens OpenBot takes.

### SCIM provisioning

A directory such as Okta or Entra ID can create, update and remove people through SCIM 2.0 at
`<OPENBOT_API_URL>/api/auth/scim/v2`, or `<BETTER_AUTH_URL>/api/auth/scim/v2` where
`OPENBOT_API_URL` is unset. It is off while `SCIM_BEARER_TOKEN` is unset and the deployment has only
one organization. Where it may hold several, each other organization makes a directory connection
of its own, with its own token.

| Variable                 | Meaning                                                                                                     |
| ------------------------ | ----------------------------------------------------------------------------------------------------------- |
| `SCIM_BEARER_TOKEN`      | The token the directory sends as a bearer token. Setting it switches SCIM on.                              |
| `SCIM_BEARER_TOKEN_NEXT` | Optional second token accepted beside the first, so the directory can move to a new one before the old one is removed. |
| `SCIM_CONNECTION_ID`     | The name of the directory connection. Defaults to `directory`.                                             |
| `SCIM_BEARER_TOKEN_ORGANIZATION` | The id of the organization `SCIM_BEARER_TOKEN` provisions. Unset, that is `default` where the deployment keeps one organization; where it may hold several, the token is refused until this names one. |

A person the directory creates gets the `user` role, or `admin` when their address is in
`INITIAL_ADMIN_EMAILS`, and still signs in through the company's identity provider: SCIM creates no
password. Their directory groups become their OpenBot groups, which per-group capability switches
and network policies read. Deactivating or deleting someone in the directory ends their sessions,
deny-lists the address, retires the connector credentials they granted and their linked accounts
(see Linked accounts), and stops their Bots' computers. Where a deployment may hold several
organizations, this instead removes the person from the directory's organization only, unless they
own it: their sessions and address stay, for any other organization they belong to. Reactivating them
lifts a deny-list entry SCIM wrote, never one an administrator wrote.

### Embedded sign-in

An app that already signs its own people in can open OpenBot for them without a second login. These
docs call it the host app. What OpenBot shows a person calls it "the app OpenBot is part of". The
host app vouches for each person with a short-lived signed token, and OpenBot trusts that one
issuer. It is off while `OPENBOT_EMBED_ISSUER` is unset.

**The token.** The host signs a JWT and OpenBot checks it against the issuer's published keys.

- Header: `alg` is `ES256`, `RS256` or `EdDSA`, and `kid` is required. Every key in the JWKS has a
  `kid`. To rotate, publish the new key before signing with it.
- `typ` says what the token is for. The token that starts a web session (the one `getAssertion`
  returns) has the header `{ "alg": "ES256", "kid": "<kid>", "typ": "openbot-embed-session+jwt" }`.
  A token sent as `Authorization: Bearer` must not carry that `typ`; any other `typ`, or none, is
  fine. A session outlives a five-minute bearer token, so a leaked bearer token can't be traded for
  a long session.
- Claims: `iss`, `aud`, `sub` (stable and never reused for another person), `email`, `iat`, `exp`
  (at most `iat` + 300 seconds) and `jti` (required, and accepted once, at sign-in) are required.
  `name`, `org` (`{ id, name }`) and `role` are optional. Without `name`, OpenBot uses the email.
  Without `org`, everyone works in the one organization (`local`). Where there are several, a token
  without `org` is refused. A `role` other than `"admin"` means `member`.
- Clock skew of at most 60 seconds is tolerated.

| Variable                             | Meaning                                                                                                                                |
| ------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENBOT_EMBED_ISSUER`               | The `iss` OpenBot accepts. Unset switches embedded sign-in off.                                                                        |
| `OPENBOT_EMBED_JWKS_URL`             | Where the issuer publishes its keys, such as `https://app.example.com/.well-known/jwks.json`.                                          |
| `OPENBOT_EMBED_AUDIENCE`             | The `aud` the token must carry, such as `https://openbot.example.com`.                                                                 |
| `OPENBOT_EMBED_ORIGINS`              | Comma-separated origins of the host pages allowed to embed OpenBot, such as `https://app.example.com`.                                 |
| `OPENBOT_EMBED_CLAIM_EMAIL`          | Claim that holds the email. Default `email`.                                                                                           |
| `OPENBOT_EMBED_CLAIM_NAME`           | Claim that holds the name. Default `name`.                                                                                             |
| `OPENBOT_EMBED_CLAIM_ORG`            | Claim that holds the organization. Default `org`.                                                                                      |
| `OPENBOT_EMBED_CLAIM_ROLE`           | Claim that holds the role. Default `role`.                                                                                             |
| `OPENBOT_EMBED_SESSION_SECONDS`      | How long a session lasts. Default `3600`, at most `34560000` (400 days).                                                               |
| `OPENBOT_EMBED_COOKIE`               | `lax` (the default) or `none-partitioned`. Use `lax` when the host is on the same site as OpenBot and `none-partitioned` when it is on another site. |
| `OPENBOT_EMBED_HOST_TOKEN_KEY`       | Optional. A P-256 private key (JWK) to sign assertions to the host. Turns on calling an MCP server as the person (below).              |
| `OPENBOT_EMBED_HOST_TOKEN_ENDPOINTS` | Optional. Comma-separated token endpoints, besides the issuer's origin, an admin may name (below).                                     |

OpenBot refuses to start when the settings break these rules. The JWKS URL and each
`OPENBOT_EMBED_ORIGINS` entry must be `https` (`http` only on a loopback address), and each origin
is an origin only, with no path. Setting `OPENBOT_EMBED_ISSUER` requires both
`OPENBOT_EMBED_JWKS_URL` and `OPENBOT_EMBED_AUDIENCE`, and, as any sign-in does,
`BETTER_AUTH_SECRET`, `BETTER_AUTH_URL` and `INITIAL_ADMIN_EMAILS`. Embedded sign-in is refused
together with `OPENBOT_SINGLE_USER`, `OPENBOT_ORGANIZATION_AUTH_URL` or
`OPENBOT_ORGANIZATION_AUTHORITY=ops`. `none-partitioned` is refused where `BETTER_AUTH_URL` or
`OPENBOT_PUBLIC_URL` is plain `http` off loopback, because a browser keeps those cookies only from
`https`.

**Web.** The host page sets `window.__OPENBOT_EMBED__` or calls
`configureEmbed({ apiBaseUrl, getAssertion, onSignedOut })`. `apiBaseUrl` is OpenBot's `https`
origin (`http` only on a loopback address). `getAssertion` returns a token whose
header has `"typ": "openbot-embed-session+jwt"`. The app POSTs the token to
`/api/auth/embed/session` and gets OpenBot's normal session cookie back. When a request returns
`401`, it asks `getAssertion` for a fresh token and renews, once per page visit, never on a link
hover. When the person signs out inside OpenBot, the app calls `onSignedOut`, stays on the host page
and says they are signed out. It asks for no more tokens until the host page loads again or calls
`configureEmbed` with a different `apiBaseUrl` or a different `getAssertion` function. Pass the same
`getAssertion` function every time, defined once rather than as a new arrow function on each render:
a new function counts as a new configuration and ends the sign-out, so the next request signs the
person back in. Calling `configureEmbed` again with the same `apiBaseUrl` and `getAssertion` changes
nothing. A conversation-events socket that closes before it opens renews once and
reconnects. **Native apps and devices** skip the
cookie and send `Authorization: Bearer <token>` to `/api/v2` and `/api/copilotkit`, with a token
that does not carry the session `typ`. A refused token gets the same `EMBED_*` code on both (such as
`EMBED_NO_ORGANIZATION` or `EMBED_EMAIL_TAKEN`) and the same status: `/api/copilotkit` answers
`{ code, message }`, and `/api/v2` answers an `application/problem+json` problem whose `code` is that
code and whose `detail` is the sentence to show the person. Read the code, not the status alone: one
status covers several refusals.

**Removing people.** A bearer token lasts at most five minutes. A web session lasts
`OPENBOT_EMBED_SESSION_SECONDS` (default an hour) and is not renewed once the host stops issuing
tokens. To remove someone at once, use `revokePersonAccess` with an admin API key, or SCIM. The
removal lasts: the host's next token for that person, session or bearer, is refused with `403` and
`EMBED_REFUSED_REVOKED`, whatever `role` it names. They stay removed until an admin restores them
(`restorePersonAccess`, or **Restore** under Admin → People), or, for a removal by SCIM, until the
directory makes them active again. With one organization per host `org.id`, removing someone ends
their membership of that organization only: a token naming another host organization they belong to
still signs them in there.

**Trust.** OpenBot knows an embedded person by the issuer and `sub` alone, never by email. A token
with a new `sub` and an email another account already holds is refused (`EMBED_EMAIL_TAKEN`). The
issuer still decides who is signed in and their role, so the host must only put addresses it has
verified in `email`. Trust only an issuer you would trust with your people's OpenBot accounts.

**Organizations.** With `OPENBOT_ORGANIZATION_AUTHORITY=local`, everyone works in one organization.
With `intelligence-platform`, there is one OpenBot organization per host `org.id`, created by the
first `admin` to arrive. A `member` who arrives first is refused with `EMBED_NO_ORGANIZATION`. A
person in several host organizations lands in the one the token names.

**Host pages.** The pages in `OPENBOT_EMBED_ORIGINS` are trusted by OpenBot's sign-in for all its
sign-in routes, not only the embedded one, so list only host pages you control.

**Switching people.** When the host signs a different person into the same browser, the previous
person's session and their Recorders end.

**Connecting apps.** Embedded, an app's sign-in opens in a tab of its own, and the host page stays
where it is. When the person is done, the app sends them back to a page on OpenBot's public address
that needs no sign-in and closes the tab (`returnTo: window`), and the embedded app reads the
connection again once the person is back. The host page must let the browser open that tab: a
`sandbox` on a frame around it needs `allow-popups` and `allow-popups-to-escape-sandbox`, or the
vendor's sign-in page opens sandboxed too and breaks. Through Composio, the step OpenBot shows before
the sign-in is left out when embedded, because no page of OpenBot's runs on the host's origin to show
it.

**Check a token.** Before wiring up a host, check one against the same rules:

```sh
bun scripts/check-embed-token.ts --jwks <url> --issuer <iss> --audience <aud> [--token <jwt>] \
  [--use session|bearer] [--claim-email <name>] [--claim-name <name>] [--claim-org <name>] [--claim-role <name>]
```

Without `--token` it reads the token from stdin. `--use` says what the token is for: `session` (the
default), a token from `getAssertion`, which must have the session `typ`; or `bearer`, which must
not. Pass the `--claim-*` flags when the server sets
`OPENBOT_EMBED_CLAIM_*`; each defaults to the field's own name. It exits `0` when the token is
accepted, `1` when it is refused, and `2` on a usage error or when the issuer's keys could not be
fetched. It does not check `jti` reuse.

#### Calling an MCP server as the person

An MCP server added by URL can be called as the person the host app signed in. OpenBot signs a
short assertion about the person and swaps it at the host's own token endpoint for an access token
(the JWT bearer grant of RFC 7523). Each call to the server then carries that token as
`Authorization: Bearer <token>`. The server sees the host's own person, with only their access.
There is no consent screen and no shared key.

It is on where `OPENBOT_EMBED_HOST_TOKEN_KEY` is set: OpenBot signs with that key, and publishes its
public half. Without the key, `hostToken` is refused with a `400` that names both
`OPENBOT_EMBED_ISSUER` and `OPENBOT_EMBED_HOST_TOKEN_KEY`. A server that already has it can still be
replaced: send `"hostToken": null`. An administrator sets it per server, in their own organization.
In the app: on Admin → Connectors → **Add custom MCP connector**, fill in **Token endpoint**; or, on the page of a
server already added by URL, open **Reach as the person asking** (or **How this is reached**, to
change or stop it). Both appear only where `getDeployment` answers `hostTokenApps: true`. A server
that has an access token of its own can't also be reached this way: `replaceApp` keeps its token
when the request names none, and refuses `hostToken` beside it. Remove the server, which retires
its token, and add it again with a token endpoint. Through the API, it is `hostToken` on
`replaceApp`. `scope` is optional:

```http
PUT /api/v2/organizations/{organizationId}/apps/orders
Idempotency-Key: <a key of your own>
{ "title": "Orders", "url": "https://orders.example.com/mcp",
  "hostToken": { "tokenEndpoint": "https://auth.example.com/oauth/token", "scope": "orders:read" } }
```

Adding the same server again without `hostToken` keeps it. Send `"hostToken": null` to take it
away; a blank `tokenEndpoint` is refused rather than read as that. The server answers
`hostTokenEndpoint` and `hostTokenScope`, both `null` on a server not reached this way. Where the
host has several organizations, each organization's admin adds the server in their own organization.

**Which token endpoints.** An admin can name only the host's own token endpoint: one on the same
origin (scheme, host and port) as `OPENBOT_EMBED_ISSUER`, or one listed exactly in
`OPENBOT_EMBED_HOST_TOKEN_ENDPOINTS`. Anything else is refused. The rule is checked again on every
call, so a server whose endpoint is no longer allowed is refused, and the host isn't asked. The
endpoint is `https`; plain `http` works only on `127.0.0.1` or `[::1]`, never `localhost`, which can
resolve anywhere, and only where `OPENBOT_ALLOW_LOOPBACK_MCP=1`, as for MCP servers. The token
request follows `REFUSE_PRIVATE_ADDRESSES` like every other address an admin gives.

`OPENBOT_EMBED_HOST_TOKEN_ENDPOINTS` refuses an `http` entry at start unless it is on `127.0.0.1` or
`[::1]` and `OPENBOT_ALLOW_LOOPBACK_MCP=1` (exactly `1`): `localhost`, `127.0.0.2`, and a loopback
entry without that setting are all refused, naming both settings, so start never takes an endpoint
no call could reach. Blank entries are skipped. An entry with a control character or a character
outside ASCII in it, a host a URL parser would read as another, or longer than 2048 characters, is
refused. The Helm chart is stricter at install: it takes `https` only, written in plain ASCII (a
host of letters, digits, dots and hyphens or an IPv4 address, an optional port, a path, and only RFC
3986 path and query characters, with no quote, comma or bare `%`); an `xn--` host (the server takes
it as typed ASCII; never the Unicode spelling) or a loopback `http` endpoint for development goes in
through the server's environment instead.

OpenBot keeps the endpoint in one spelling, the way the URL parser writes it: lower-case scheme and
host, no default port, dot segments resolved. That spelling is what `hostTokenEndpoint` answers, what
the assertion's `aud` carries, and what OpenBot calls. An endpoint with a user, password, fragment,
backslash, space (spaces or a newline around it included: it is refused, not trimmed) or an empty
`?` is refused, as is one longer than 2048 characters. So is one with a character outside ASCII in
it, which the URL parser would map, drop or percent-encode into another address (a zero-width space,
a soft hyphen, fullwidth letters, `。`): write an internationalized host in its `xn--` form, as typed
ASCII, and percent-encode anything else. A host the parser would read as another one, such as
`h%6Fst.example.com` or `127.1`, is refused naming the host it would be read as. A host in upper
case is only lower-cased.

**The request.** OpenBot POSTs a form to the token endpoint, with no client secret:

```http
POST /oauth/token
Content-Type: application/x-www-form-urlencoded

grant_type=urn:ietf:params:oauth:grant-type:jwt-bearer&assertion=<jwt>&scope=orders:read
```

`scope` is sent only when one is set. It must be spelled as OAuth spells it (RFC 6749 §3.3): words
of printable ASCII with no quotes, backslashes or spaces in them, separated by single spaces.
Anything else is refused with `400`. An empty or blank scope is the same as none.

**The assertion.** OpenBot signs it with its own key. The header's `alg` is `ES256`, its `typ` is
`JWT`, and its `kid` is the key's own `kid`, or its RFC 7638 thumbprint where it has none. OpenBot
publishes the public key at `<OpenBot API address>/.well-known/jwks.json`. Check the assertion
against that key set, and look a key up by `kid`. The chart refuses a key whose `alg` isn't `ES256`,
whose `use` isn't `sig`, whose `key_ops`, where it has one, doesn't include `sign`, or whose `kid` is
malformed, as the server does at start. The server also refuses a key whose `x` or `y` isn't 32
bytes (43 base64url characters): RFC 7518 keeps a coordinate's leading zero bytes, and a generator
that strips them writes a key OpenBot won't take.

| Claim | Value                                                                                                                                       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| `iss` | OpenBot's API address: `OPENBOT_API_URL`, else `OPENBOT_PUBLIC_URL`, else `BETTER_AUTH_URL`. Changing it changes what every host accepts. |
| `sub` | The host's own `sub` for the person, the one their embedded sign-in token carried.                                                          |
| `org` | `{ "id": "<host org id>" }`, under the claim name `OPENBOT_EMBED_CLAIM_ORG` sets. Left out where everyone works in one organization.        |
| `aud` | The token endpoint, in the spelling above.                                                                                                  |
| `iat` | When it is signed.                                                                                                                          |
| `exp` | 60 seconds after it is signed.                                                                                                              |
| `jti` | A new random id for every assertion. Accept each one once.                                                                                  |

There is no `nbf`. RFC 7523 doesn't ask for one, and one equal to `iat` makes a host whose clock
runs a second behind OpenBot's refuse the assertion. jose, for one, checks `nbf` with no tolerance
by default. `iat` and the 60-second `exp` bound it. A host that sets jose's `maxTokenAge` must also
set a `clockTolerance` of a few seconds: `iat` is the instant OpenBot signs, so to a host whose clock
runs even a second behind it is in the future, and jose then refuses the assertion (`"iat" claim
timestamp check failed`).

With the key set, `OPENBOT_EMBED_CLAIM_ORG` can't name a registered claim (RFC 7519 §4.1) the
assertion uses or a host reads as one (`iss`, `sub`, `aud`, `iat`, `nbf`, `exp`, `jti`) or a dotted
path such as `app_metadata.org`. It is written as one top-level name; a namespaced name like
`https://example.com/org` is fine.

**What OpenBot needs back.** A `200` with JSON (a leading byte order mark is skipped) naming
`token_type` `Bearer`, in any case (`bearer` too, as RFC 6749 §5.1 allows), and an `access_token` of
printable characters with no spaces, and `expires_in` (a number, or a numeric string) for how long
the token lasts. OpenBot follows no redirects and gives up after 15 seconds. It reads at most 64 KiB
of the answer: one that says it is longer, or turns out to be, is not read further and is refused,
and the operator's log says so (`host-token-too-large`). What the person reads depends on the
answer:

| The host answers                                                                                                             | The person reads that                                                                                                              |
| ---------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| `invalid_grant` (with any `4xx`)                                                                                             | The app OpenBot is part of doesn't recognize them, or couldn't accept OpenBot's request for them, and to ask an admin of that app. |
| `invalid_client`, `unauthorized_client`, `invalid_scope`, `invalid_request` or `unsupported_grant_type`                      | The setup needs an admin, not them.                                                                                                |
| Nothing (network error, DNS failure, TLS failure or timeout), a `5xx`, a `429`, or an answer cut off before its body arrived | OpenBot couldn't reach the host, and to try again in a moment.                                                                     |
| The endpoint resolves to a private address the deployment refuses (`REFUSE_PRIVATE_ADDRESSES`)                               | An address OpenBot no longer trusts; ask an admin.                                                                                 |
| Anything else (a redirect, any other status but `200`, a `200` with no usable token, an answer longer than 64 KiB)           | The app OpenBot is part of wouldn't let OpenBot use the server as them; ask an admin.                                              |

For `invalid_grant` and anything else, the person reads that the app OpenBot is part of refused, not
the MCP server, which was never reached.

RFC 7523 has a host answer `invalid_grant` both for a person it doesn't know or no longer allows and
for an assertion it can't accept: signed with a key it hasn't fetched since a rotation, naming an
`iss` that changed with OpenBot's API address, or outside its clock. Nothing in the answer tells
these apart, so the person is told both and sent to an admin of the app OpenBot is part of, and what
they held from it in that organization is dropped either way. During a key rotation, a host that
caches OpenBot's key set answers `invalid_grant` until it fetches it again (OpenBot sends
`max-age=300`).

OpenBot logs the status and the `error` code, never `error_description`, the assertion or the token.
Text the runtime or the host wrote (an error message, a content type, a token type) is logged cut to
200 characters, with any address in it cut to its origin.

**Caching and re-checks.** A token is kept for each person, organization, host account and host
organization, until five minutes before its `expires_in`, and never longer than a day, whatever
`expires_in` says. OpenBot takes `expires_in` as a positive number of seconds, or as a string of
digits (spaces around it are ignored). Anything else (`0`, a negative number, `"1e3"`, `"3600.5"`,
words) means the token is used for that one call and not kept, and the operator's log says so. One
that lives five minutes or less, or comes with no `expires_in` (or `expires_in: null`, which says
the same), is used for that one call, and only the other cases are logged. Before it hands out any
token, cached or new, OpenBot checks again that the person is still admitted, still a member of the
organization, still has their host account, and that their organization still maps to the same host
organization. The person must have exactly one account from the host, and its subject must not be
empty or have spaces around it; the host organization it maps to must not be empty or have spaces
around it either. Otherwise nothing is signed: a person with several host accounts, or one whose
subject is empty or padded, is told their account is in a state OpenBot can't name to the app
OpenBot is part of and to ask an admin (not to sign in again); an empty or padded host organization
is refused as an organization the app OpenBot is part of doesn't have here. A refusal about the
person, the host's `invalid_grant`, the endpoint no longer allowed, or the endpoint now resolving to
a private address the deployment refuses drops what OpenBot held for them (or from that endpoint).
This includes a token that was on its way when the refusal came. A host that is down, or that turns
down how OpenBot asked, drops nothing.

**Requirements.**

- Embedded sign-in is set up, with `OPENBOT_EMBED_HOST_TOKEN_KEY`, and the person signed in through
  the host app. Anyone who signed in another way is refused.
- The person's host account names a subject. An account whose `sub` is empty is refused, and nothing
  is signed.
- Only a server added by URL takes `hostToken`. A row for a catalogue app that has `hostToken` is
  refused, not resolved.
- The server has no credential, `entraScope`, key header (`tokenHeader`) or sign-in of its own
  beside it. A request that gives one with `hostToken` is refused with `400`, and so is `hostToken`
  on a server that already signs people in or holds a token of its own: remove it and add it again.
  On a server with an Entra scope, send `"entraScope": null` with `hostToken`.
- An organization that requires single sign-on refuses it, as it refuses `entraScope`.

## One Bot handing work to another

| Variable                   | Meaning                                                                                     |
| -------------------------- | ------------------------------------------------------------------------------------------- |
| `BOT_HANDOFF_MAX_DEPTH`    | How many Bots deep a chain may go. `0` switches the capability off entirely. Default `1`.    |
| `BOT_HANDOFF_MAX_PER_RUN`  | How many other Bots one run may address. Default `3`.                                        |

Both refuse rather than truncate, and both are refused at start-up if they are not whole numbers of
zero or more: a deployment that typed `two` and silently got the default would believe it had set a
cap.

Which Bots may address which is a grant, not a variable, and no Bot may address any other until one
is made. It is made on the Bot's own page: open it from **Bots**, choose **Setup**, and switch on
each Bot under **Bots it can ask**. The pair is directional: that list is who this Bot may ask, not
who may ask it, so letting them ask each other is two switches. Only an administrator may change it;
anyone who can see the Bot can read it. The personal edition does not show this section.

With both caps above at zero the screen says the capability is switched off, because a grant made
then is a row nothing will read.

## A Bot giving parts of its work to subagents

| Variable                       | Meaning                                                                                                       |
| ------------------------------ | ------------------------------------------------------------------------------------------------------------- |
| `BOT_SUBAGENTS_AT_ONCE`        | The most of one answer's subagents that run at the same time. Any more wait for one to finish. Default `10`.  |
| `BOT_SUBAGENTS_PER_ANSWER`     | How many subagents one answer may start in all, the guard against a run that never stops. Default `100`.     |
| `BOT_HELPERS_PER_TASK`         | How many helpers (copies of the asking Bot) one task may start in all. Unset by default: no number but the two above. |

A helper runs in the background, as Claude Code runs a subagent: the Bot's call to start it is
answered at once, the Bot carries on with other work, and the helper's final message reaches the Bot
at its next step after the helper finishes. A Bot left with nothing to do but wait for a helper's
answer waits for it, and the person can still send a message meanwhile. Helpers that arrive while
others work wait their turn and start as places free up. A long list of similar items is still the
Bot's own work, read in one pass, not one helper per item. Past `BOT_SUBAGENTS_PER_ANSWER`, any
subagent is refused. `BOT_SUBAGENTS_PER_ANSWER=0` refuses every one, and `BOT_HELPERS_PER_TASK=0`
every helper. All three are refused at start-up if they are not whole numbers, and
`BOT_SUBAGENTS_AT_ONCE` must be at least `1`, because nothing would ever run.

A server that restarts while a helper works loses that helper. The Bot is told it stopped, and
starts it again if it still needs it.

How many run at once also follows the AI connection's own per-minute limit, read from what the
provider sends back with each answer (OpenAI's and Anthropic's rate-limit headers): fewer run when
the limit is small, and after the provider answers that the account is at its limit, half as many
run for a minute. A connection that says nothing about its limit runs up to `BOT_SUBAGENTS_AT_ONCE`.

A subagent runs until it answers, as a Claude Code subagent does: there is no limit on its steps,
its time or how much it reads. Its answer is its final message, whole: up to 50,000 characters it
comes back as it is, and past that the Bot gets its first 2,000 characters and a handle to read the
rest with, as with any long tool result. What stops a subagent is a runaway: 100 tool calls, 3 failed
tool results in a row, or repeating the same steps without getting further. A part the Bot marks
large, saying why, gets twice the tool calls. A subagent that is stopped writes one last answer with
no tools, with what it found and what it didn't get to, and that answer is marked partial: its line
in the conversation says which limit it reached and how many steps it took. The Bot reads what was
left itself where the request needs it, and its reply names anything it still didn't read. This holds
for every Bot, built-in or connected over AG-UI, because the server that runs subagents enforces it.
Nothing here needs setting.

A subagent runs on its conversation's model and thinking level. A Bot can give one another model,
from the models of the AI connections the person's runs can use now, as the model picker offers them
(an admin's allowed models apply). A job a Bot's main chat or subthread hands out can be given one the
same way, and its conversation then runs on that model, as if the person had picked it there. The list
is read as each one starts, so a connection added or removed while a conversation goes counts at
once. A model that isn't connected starts nothing, and the Bot is told which ones are. A Bot at its
own address given a model runs that subagent on OpenBot's own runner, as that Bot, since the model at
its address isn't OpenBot's to choose. Nothing here needs setting.

## Slack and Microsoft Teams (OpenTag pairing)

OpenBot reaches people in Slack and Teams through [OpenTag](https://github.com/CopilotKit/OpenTag),
the open-source Channels SDK front. OpenTag calls OpenBot as its AG-UI agent; OpenBot does not hold a
Slack app of its own.

| Variable                        | Meaning                                                                                                                                                                           |
| ------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `OPENTAG_SHARED_SECRET`         | Enables the pairing. At least 32 characters. OpenTag must send `Authorization: Bearer <secret>` (its `AGENT_AUTH_HEADER`), and OpenBot sends the same header on proactive posts. |
| `OPENTAG_URL`                   | OpenTag's `http(s)` base URL, for messages sent when no Slack turn is open (replies after an approval, responsibility progress, questions). Without it those sends fail visibly in the outbox, and Slack triggers are refused because channel membership cannot be checked. Setting it, or the icon template, without `OPENTAG_SHARED_SECRET` refuses to start. |
| `OPENTAG_BOT_ICON_URL_TEMPLATE` | Optional `https` PNG URL with `{seed}` (the Bot's avatar seed) or `{agentId}`, used as the Bot's Slack icon on proactive posts. `{finish}` (the name of the Bot's saved finish) and `{color}` (its colour, six hex digits) are empty when nobody chose a finish, so the icon can be drawn in the chosen finish and from `{seed}` otherwise. |

Point OpenTag's `AGENT_URL` at `<public URL>/api/delivery/webhooks/opentag/agent`. A person links
their Slack or Teams identity from a Bot's page, under **Reaching you**: OpenBot shows a one-time `link <code>` message,
valid for ten minutes, which they send to the OpenTag app in a direct message. On Slack, a code posted
in a shared channel is canceled, because whoever sends it first is linked to that Bot. After that, only that person's messages
reach their chosen Bot, in their own OpenBot conversation, with learning, governance, approvals and
audit on every turn. Anyone unlinked is told how to link and nothing runs. Approval requests appear
as OpenTag approval cards (allow once, always allow, cancel) and are decided through the approvals
service as the linked owner; a reply to a Bot's question answers that question.

A goal's Slack trigger hears Slack through this pairing, so it needs the pairing too. It is saved
only for the goal's owner, once they have linked their Slack account in that workspace (under
**Reaching you**, or on Slack's page under Connections), and only for channels they are in. Each
event is checked again, so unlinking or leaving a channel stops it. Without the pairing, and always
in the personal edition, a Slack trigger is refused, and a Bot asked to watch Slack runs the goal from
a routine that checks the person's connected Slack app instead.

The former direct Slack settings (`SLACK_CLIENT_ID`, `SLACK_CLIENT_SECRET`, `SLACK_BOT_TOKEN`,
`SLACK_TEAM_ID`, `SLACK_SIGNING_SECRET`) are refused at start-up; unset them.

SMS through Twilio honors Advanced Opt-Out: `STOP` (and Twilio's other opt-out keywords) marks the
number opted out, later messages show `opted_out` in the delivery history instead of being sent, and
`START` resumes. Twilio sends the confirmation reply itself, so OpenBot does not.

## Linked accounts

OpenBot keeps a record of a person's accounts at outside providers, such as their GitHub account
or their Slack user. Each provider is a row on `/connections`, beside the apps, listed when the
person has linked it or this deployment can link it. The row opens the provider's own page
(`/connections/github`, `/connections/slack`), whose **Your account** section shows the link with a
**Disconnect** button, or **Connect** where it can be linked. GitHub's page also lists the
repositories whose events can start a responsibility, and links to a Composio GitHub app where one is
enabled, which is then left out of the list so GitHub appears once. Disconnecting removes the link and revokes
OpenBot's stored copy of any token kept with it, and is audited. For GitHub, the grant itself stays
at GitHub until the person revokes it under GitHub, Settings, Applications.

See "Linking Slack and GitHub accounts" below for setting up each provider. An integration proves an
account in one of two ways: by the provider's own sign-in, or by a one-time code that OpenBot issues
to the signed-in person and that they send from their chat account. Whoever sends the code gets that
chat account linked to the person it was issued to, so treat it like a password and do not share it.
It is valid for ten minutes and works once, and issuing a new code for the same provider invalidates
the earlier one. An outside account links to one OpenBot user at most. Linking a new account at a
provider and workspace replaces the person's earlier link there and revokes its token.

Removing a person retires their links, whether an administrator does it or, where the deployment keeps
one organization, a SCIM deactivation does. Their unused link codes are deleted, any token stored with
a link is revoked, and each link is marked as needing reconnection. The links are kept, not deleted,
so the outside account still resolves to the removed person and is refused rather than treated as an
unlinked guest. Each retired link is recorded in the audit trail.

### Linking Slack and GitHub accounts

Slack is offered only where the OpenTag Slack webhook is set up (the pairing above, so
`OPENTAG_SHARED_SECRET` must be set) and the server can redeem identity codes. The person clicks
**Connect** on Slack's page, which shows a message of the form `link <code>`, and sends it to the
OpenBot app in a direct message within ten minutes. A code sent in a channel is refused and stays
valid until it expires. Teams cannot be linked this way.

GitHub uses a GitHub App. Create one under GitHub Settings, Developer settings, GitHub Apps, and set:

- The callback URL to `<public URL>/api/identity/github/callback`, where the public URL is
  `OPENBOT_PUBLIC_URL` or, if that is unset, `BETTER_AUTH_URL`. With neither set, the server
  refuses to start when `GITHUB_APP_CLIENT_ID` is present.
- "Expire user authorization tokens" on. A webhook is not required for linking.
- A client secret, generated on the App's page.

Then set `GITHUB_APP_CLIENT_ID` and `GITHUB_APP_CLIENT_SECRET`; set both or neither. People
then use **Connect** on GitHub's page while signed in to OpenBot in the same browser. The GitHub
user token is stored encrypted with the link.

After GitHub, the browser is sent back to GitHub's page under Connections, at `OPENBOT_APP_URL`, else the first `TRUSTED_ORIGINS` entry,
else the public URL. Set `OPENBOT_APP_URL` when the app and the server are on different origins, as
in local development (app on `3010`, server on `3001`); one origin needs nothing.

Reachability codes and account-link codes look alike, and Reachability's are checked first. A
Reachability `link <code>` binds a conversation for delivery and is not recorded as a linked
account; a `link <code>` from Slack's page under Connections links the Slack user.

## Text messages and push notifications

A provider is switched on by setting its variables and is off while none of them are set. Setting
some of a provider's variables and not all of them stops the server at start-up with
`Delivery configuration is incomplete:` and the names that are missing.

| Variable                    | Meaning                                                                                                                                                                                                                                            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `DELIVERY_PUBLIC_URL`       | The public origin providers call back on, such as a tunnel or an ingress. Twilio signs each request over the URL it was given, so this has to be the address Twilio was configured with. Unset, OpenBot uses `OPENBOT_PUBLIC_URL`, then `BETTER_AUTH_URL`. It must be an `http(s)` URL or the server does not start. |
| `TWILIO_ACCOUNT_SID`        | Twilio account SID. One of the four SMS settings, which are set together.                                                                                                                                                                          |
| `TWILIO_AUTH_TOKEN`         | Twilio auth token. Used to send and to check the signature on every request Twilio makes.                                                                                                                                                         |
| `TWILIO_VERIFY_SERVICE_SID` | The Twilio Verify service that texts the code a person enters under a Bot's **Reaching you** to confirm their number.                                                                                                                            |
| `TWILIO_FROM_NUMBER`        | The Twilio number OpenBot sends from.                                                                                                                                                                                                              |
| `EXPO_PROJECT_ID`           | OpenBot Mobile's EAS project id, a UUID. Switches on push notifications and sign-in from OpenBot Mobile (without it, the server does not trust the app's `openbotmobile://` sign-in redirect). A device registers only when the app reports this same project id; any other value is refused. A value that is not a UUID stops the server at start-up.                  |
| `EXPO_ACCESS_TOKEN`         | Optional. Sent as `Authorization: Bearer` on every request to Expo's push service; without it those requests carry no token.                                                                                                                       |
| `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY` | Optional, both or neither. The VAPID key pair (RFC 8292) browsers subscribe to push notifications with, in URL-safe base64. Unset, the server makes a pair the first time a browser asks for the key and keeps it in its database, sealed with `KEY_ENCRYPTION_KEY`. Set them only where several databases must sign with one key. One without the other, or a pair that does not match, stops the server at start-up. |
| `WEB_PUSH_SUBJECT`          | Optional. Who the browsers' push services may contact about this deployment's notifications: an `https:` URL or a `mailto:` address. Unset, an `https` `OPENBOT_PUBLIC_URL`, or OpenBot's own site. Anything else stops the server at start-up. |

With SMS on, point the Twilio number's incoming-message webhook at
`<DELIVERY_PUBLIC_URL>/api/delivery/webhooks/sms`. OpenBot passes
`<DELIVERY_PUBLIC_URL>/api/delivery/webhooks/sms/status` to Twilio as the status callback on each
message it sends.

### OpenBot Mobile with your own OpenBot

People can sign in to your OpenBot from OpenBot Mobile as it is in the App Store and on Google Play. It is
off until you set `EXPO_PROJECT_ID` to that app's project id, which is public and the same for everyone:

```sh
EXPO_PROJECT_ID=a3eaf66f-8f47-4b70-834e-bbcc2b1a8c69
```

In the Helm chart it is `config.push.projectId`. Restart OpenBot after you set it. People then press
**Use your company's OpenBot** on the app's sign-in screen and enter your OpenBot's web address
([On your phone](using-openbot.md#on-your-phone)).

- The address must be `https`, with a certificate the phone trusts. Use one from a public certificate
  authority: Android apps don't accept an authority somebody added to their phone.
- The phone must be able to reach the address, over your VPN if it is private.
- The same setting switches on notifications to the phone. OpenBot sends them through Expo's push
  service, which hands them to Apple or Google, so your OpenBot needs to reach `https://exp.host`.
  Each one carries up to the first 200 characters of the reply, question or approval it is about, and
  goes only to people who turned notifications on in the app.
- With another project id, people can sign in from the app in the stores, but it gets no
  notifications: that id is for an app you build yourself.

To build the app yourself, for your own OpenBot only:

OpenBot Mobile in `mobile/` reads two variables of its own when it is built, from `mobile/.env`:
`EXPO_PUBLIC_SERVER_URL`, the deployment's public URL (required, `https` outside development, no
credentials or query string), and `EXPO_PUBLIC_EAS_PROJECT_ID`, the same project id as
`EXPO_PROJECT_ID` above. Without a project id the app is built for OpenBot Cloud's own Expo
project. A build on Expo's build service does not read `mobile/.env`: it takes
`EXPO_PUBLIC_SERVER_URL` from the build profile in `mobile/eas.json`.

Push to browsers needs nothing set: a person turns notifications on in the web app, in their browser,
and from then on their Bots' replies, questions and approvals reach that browser the way the person's
notification settings route push. On iPhone and iPad a browser gets them only from OpenBot added to
the Home Screen, on iOS or iPadOS 16.4 or later.

## Inbound email triggers

An email trigger gets its own address, `trigger-<triggerId>@<OPENBOT_INBOUND_EMAIL_DOMAIN>`. Mail
reaches OpenBot through Amazon SES receiving: a receipt rule for the whole domain publishes to an
SNS topic, and that topic has an HTTPS subscription to `<public URL>/api/events/email/sns`. OpenBot
checks each SNS message's AWS signature and refuses any topic not listed, because a valid signature
proves AWS sent the message, not that the topic is yours. It confirms the subscription itself when
SNS asks.

| Variable                               | Meaning                                                                                       |
| -------------------------------------- | --------------------------------------------------------------------------------------------- |
| `OPENBOT_INBOUND_EMAIL_DOMAIN`         | The domain the receipt rule covers, such as `in.example.com`.                                 |
| `OPENBOT_INBOUND_EMAIL_SNS_TOPIC_ARNS` | Comma-separated ARNs of the SNS topics allowed to deliver mail.                               |

Both are needed. With either missing, the email route is not mounted, and an email trigger has no
address: its page and the Bot both say inbound email is not configured on this deployment.

## Automatic Learning

Learning is on by default; with no container assigned, nothing is collected or delivered and the
deployment still starts and chats. Until something is saved, the server assigns its Intelligence
project's `openbot` container as the default by itself once that container exists. The variables
below are optional; an administrator's saved settings under **Admin → Automatic Learning** override
them, including a saved off. See [automatic-learning.md](automatic-learning.md).

| Variable                                 | Meaning                                                                                       |
| ---------------------------------------- | --------------------------------------------------------------------------------------------- |
| `CPK_INTELLIGENCE_LEARNING_CONTAINER_ID` | Default Learning container for this deployment's Bots. 1 to 64 lowercase letters, digits and single hyphens, or the server refuses to start. Checked at start: a container the configured Intelligence does not have is logged (`configured_absent`) and ignored, and automatic assignment runs as though it was unset. |
| `CPK_INTELLIGENCE_SKILLS_REVISION`       | An exact published skills revision to pin. Read only beside a container id. Unset follows the latest. |
| `OPENBOT_LEARNING_AUTO_ASSIGN`           | `false` or `0` stops the server assigning the project's `openbot` container automatically. On otherwise. Stands aside for a `CPK_INTELLIGENCE_LEARNING_CONTAINER_ID` the configured Intelligence has. |
| `INTELLIGENCE_SERVICE_TOKEN`             | An Intelligence service token that creates the `openbot` Learning container (local evaluation installs only; see [Creating the container](automatic-learning.md#creating-the-container)). Requires `INTELLIGENCE_PROJECT_ID`. |
| `INTELLIGENCE_PROJECT_ID`                | The numeric ID of the runtime key's Intelligence project, where the service token creates the container. Set both or neither, or the server refuses to start. |
| `OPENBOT_MEMORY_SOURCE_DEFAULTS`         | `true` or `1` makes each app a person connected into a memory source for the Bots they talk to, as OpenBot did before, and imports that app's records (pages, files, issues) for review. Off otherwise: memory holds facts about the person, and a person adds a memory source by hand on a Bot's Memory page. |
| `OPENBOT_PROACTIVE_DEFAULTS`             | `true` or `1` switches on hourly proactivity on everything a Bot can read the first time a person talks to it alone, as OpenBot did before. Off otherwise: a Bot offers proactivity on one thing in the conversation, and it runs only once the person accepts. Existing settings are left as they are. |

## OpenTelemetry export

Every audit row is also sent as an OTLP log record over HTTP, so a SIEM or an OpenTelemetry
Collector receives the same events the **Activity** page shows, as they happen. Each record carries
`openbot.surface`: `bot`, `identity` or `control_plane`. Export never stops a request: when the
collector cannot be reached, records are dropped after the SDK's retries, and the row in PostgreSQL
is still the record.

| Variable                           | Meaning                                                                                                |
| ---------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `OTEL_EXPORTER_OTLP_LOGS_ENDPOINT` | Where log records go, used exactly as written. Takes precedence over the next one.                    |
| `OTEL_EXPORTER_OTLP_ENDPOINT`      | Collector base URL; OpenBot appends `/v1/logs`. Setting either endpoint switches export on.           |
| `OTEL_EXPORTER_OTLP_LOGS_HEADERS`  | Headers for the logs endpoint, as `key=value` pairs separated by commas (for a collector's API key).  |
| `OTEL_EXPORTER_OTLP_HEADERS`       | The same, used when `OTEL_EXPORTER_OTLP_LOGS_HEADERS` is unset.                                        |
| `OTEL_SERVICE_NAME`                | The `service.name` on every record. Defaults to `openbot`.                                             |
| `OPENBOT_OTEL_EXPORT`              | `off` turns export off while an endpoint is still set.                                                 |

## CopilotKit management (Kubernetes)

A team install from the `openbot` or `openbot-bundle` chart connects to CopilotKit's management
service by default, with its license, through a management agent the chart installs into
`openbot-system`. [managed-upgrades.md](managed-upgrades.md) says what it sends and how to set up
managed upgrades. It never applies to the personal edition, to OpenBot Cloud, or to a server the
chart didn't set up.

The chart values:

| Value (`openbot.` prefix on the bundle) | Default | Meaning |
| --- | --- | --- |
| `management.enabled` | `true` | Installs the management agent, and the server connects the install by itself with its license. `false` opts out: no agent, no network policy peer for it, and the server never connects on its own. A [trial license](managed-upgrades.md#on-a-trial-license) needs `true`, and so does the [monthly plan](using-openbot.md#when-your-company-pays-for-openbot-by-the-month). |
| `management.agent.enabled` | unset (follows `management.enabled`) | `false` keeps management on with the agent left out of this release, for the `openbot-agent` release, which runs upgrades, to take over. |
| `server.managementEnrollment.enabled` | `true` | Shows Admin → Managed updates to admins of `default` and turns on the server's internal port, where the agent collects its one-time token. `management.enabled` needs it. `false` (with `management.enabled=false`) hides the screen. A trial license needs `true`, and so does the monthly plan. |
| `server.managementEnrollment.tokenReview` | `false` | Checks the agent's service account token with the TokenReview API, for a cluster that removed the default service account issuer discovery binding. Grants the server's service account `system:auth-delegator`. |

The chart sets the server's environment from them. You don't set these by hand:

| Variable | Meaning |
| --- | --- |
| `OPENBOT_MANAGEMENT_ENABLED` | `true` when the chart installs the agent beside this server (`management.enabled`), so the server asks to connect by itself, by its license, on start and every hour until connected, unless an admin disconnected it. On a server that asks for approval, an admin of the license's organization approves the code it shows at CopilotKit's page (nobody has to on a trial license); 1.2.16 and earlier connect with the license alone. `false` or unset: nothing connects until an admin presses Connect and installs the agent with the Helm command shown. Any other value refuses to start. |
| `OPENBOT_MANAGEMENT_AGENT_SERVER_URL` | The server's internal port as the agent dials it, `http://<release>-server-internal.<namespace>.svc:9464`. Unset, management doesn't apply and Admin doesn't show Managed updates. Needs `RELEASE_STATUS_PORT`, or the server refuses to start. |
| `OPENBOT_MANAGEMENT_ENROLL_URL` | CopilotKit's enrollment service. Defaults to `https://enroll.bot.copilotkit.ai`. |
| `COPILOTKIT_LICENSE_TOKEN` | The license the server connects with. Without one, nothing connects. |

## Computer and supervisor

| Variable                             | Meaning                                                                                   |
| ------------------------------------ | ----------------------------------------------------------------------------------------- |
| `AGENT_COMPUTER_URL`                 | Shared computer URL. If absent, computer routes are not mounted.                          |
| `COMPUTER_TOKEN`                     | Secret every computer request must present. The computer refuses to start without it. The shared computer holds it as it is. A computer the supervisor or a Sandbox makes for one person or one isolated Bot is given its own token instead, derived from this one and whose computer it is, so a Bot that reads its computer's token cannot open anybody else's. |
| `COMPUTER_MAX_BROWSERS`              | How many Bots may hold a running browser at once. `8` by default; the least recently used is closed past it. A person's browser in a native window (a host-side computer of people's browsers) counts toward it and is closed only when no Bot's browser is left to close; a person's cloud browser is ranked by use like a Bot's. |
| `COMPUTER_SEPARATE_WORKSPACES`       | `on` gives each Bot its own folder of files on a computer many Bots share, with its shell starting there. On for Helm's `shared` computer, the docker-compose `agent-computer`, every computer the supervisor creates and a person's Sandbox; off for an isolated Bot's Sandbox and elsewhere. Files saved before it was on stay at the root of the volume. Commands can still read other folders: use `computers.mode: sandbox` to keep people apart. |
| `COMPUTER_BROWSER_IDLE_MS`           | How long an untouched browser is kept. 30 minutes by default; `0` keeps them resident. A person's cloud browser takes the same rule: the Browser page touches it every second while it is open, so it closes once nobody is on that page. A person's native window (a host-side computer of people's browsers) is never closed for being idle. |
| `COMPUTER_MEMORY_HIGH_PERCENT`       | At what share of its memory limit a computer starts closing browsers nobody is using, least recently used first and one at a time, until it is ten points under that share (75% at the default). `85` by default; `0` switches it off. Memory is the container's working set, as the kubelet reads it (usage less the inactive page cache), checked before every launch and every minute, one pass at a time however many launches arrive together. It is a check, not a guarantee: a page that grows between two checks can still run the container out of memory. A container with no limit is measured against the machine's memory; a computer outside a container (the local Chrome helper) closes nothing for memory. Never closed for memory: the browser being launched, the most recently used one, any used in the last minute, a person's own browser (cloud or native), and a Bot's whose wheel a person holds or has been asked to take. In the all-in-one image the share counts the database and the API server as well as the browsers, on purpose: the kernel's out-of-memory kill counts them too and can take the database down, and closing a browser first is how the database is protected. Each close logs `computer-browser-closed-for-memory` with the working set and the limit in bytes. |
| `COMPUTER_TAB_IDLE_MS`               | How long a Bot's background tab may sit untouched before it is closed. 10 minutes by default; `0` keeps them. A Bot is always on its newest page, so an older tab (the page a sign-in popup opened from, a link opened in a new tab) is one it cannot go back to. Navigating, being acted on, or being in front counts as use. Never closed: the page the Bot is on, a person's own browser, and any tab of a Bot whose wheel a person holds. |
| `OPENBOT_RECORDER_DIR`               | The built OpenBot Recorder (`extension/dist` after `bun run build`), absolute. Every person's browser the computer opens has it loaded and connected. Every Bot's browser has it loaded too (except in local Chrome), disconnected and silent until a person holding the Bot's control presses Record. Without it, or pointed at anything that is not a built Recorder, the computer still serves Bots, whose browsers then launch without it and cannot record, and refuses to open a person's browser, saying why. The computer image sets it to the Recorder it carries. |
| `COMPUTER_PEOPLE_ONLY`               | `on` for a computer that runs people's own browsers and no Bot (a host-side computer); it refuses every Bot. Neither `scripts/start.sh` nor OpenBot Desktop starts one. A person's browser runs only on a computer of its own: this one, or one started for it alone (`COMPUTER_BOT_ID`, as the supervisor and a Sandbox start each computer). The shared computer refuses it, and so does the server, whose Browser page says why, because a Bot's shell there could read the person's logins off the disk. The personal edition's one computer is the exception (`COMPUTER_PERSON_ID` with `OPENBOT_EDITION=personal`): every Bot on it is the one person's, so their browser runs there too, shown in the page. |
| `COMPUTER_PERSON_ID`                 | The one person a computer carries every Bot of, as the supervisor and a Sandbox start one per person and the personal edition starts its one computer (`personal`). Record runs in those Bots' browsers there. With `OPENBOT_EDITION=personal` the person's own browser runs there too; otherwise it does not. Compose hands the shared computer both. |
| `COMPUTER_LOOPBACK_RELAYS`           | Ports the computer listens on at its own loopback and passes to another address, as `<port>=<host>:<port>`, comma-separated. The Recorder reaches OpenBot only at https or at loopback, so on a laptop a browser is handed `http://127.0.0.1:<port>`, which inside a container is the container. OpenBot Desktop and `scripts/start.sh` relay the app's and the server's ports to `server:3001` and a local Intelligence gateway's to `host.docker.internal`; a value in the environment or `.env` replaces what `scripts/start.sh` works out. The supervisor passes it to every computer it makes. Unset relays nothing. A setting it cannot read stops the computer at start, naming the entry. |
| `OPENBOT_BROWSER_URL`                | Read by the server: the computer that runs people's own browsers, when it is not the Bots' computer (a host-side computer with `COMPUTER_PEOPLE_ONLY=on`). Unset, people's browsers run on the computers the Bots run on, which is how `scripts/start.sh` and OpenBot Desktop leave it. |
| `COMPUTER_BROWSER_BACKEND`           | `managed` by default (full bundled Chromium); `local-chrome` opts into installed Chrome with dedicated profiles and a loopback API. Any other value stops the computer at start. |
| `COMPUTER_BROWSER_MODE`              | Managed defaults to `headed` on Linux, which is every hosted computer (a container, a pod, the desktop app's engine): full Chromium on the computer's own Xvfb display. A computer run directly on macOS or Windows defaults to `headless`, where headed would open windows on the desktop. `headless` is full Chromium's new headless mode. Local Chrome requires `headed`. Any other value stops the computer at start. See [Getting past bot checks](#getting-past-bot-checks). |
| `WEB_BOT_AUTH`                       | `on` or `off`. Unset means off; any other value refuses to start. `on` needs an https public URL. See [Web Bot Auth](#web-bot-auth). |
| `WEB_BOT_AUTH_KEY`                   | The Web Bot Auth signing key, an Ed25519 private JWK. Unset derives one from `KEY_ENCRYPTION_KEY`. A key that is not an Ed25519 private JWK, or whose public half does not match, refuses to start. Never logged. |
| `OPENBOT_LOCAL_COMPUTER_DIR`         | Local startup helper's absolute data root. Defaults to the platform's OpenBot user-data directory; contains `profiles/` and `workspace/`. |
| `COMPUTER_SUPERVISOR_URL`            | Supervisor URL for per-Bot computers. If absent, Bots share `AGENT_COMPUTER_URL`.         |
| `SUPERVISOR_TOKEN`                   | Bearer token required by the supervisor. The supervisor refuses to start without it.     |
| `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` | Local-only private-host browsing when `true`. A deployment running with `NODE_ENV=production` refuses to start while it is set. Cloud metadata addresses are refused either way. |
| `AGENT_ENDPOINT_ALLOWED_HOSTS`       | Private addresses an agent may be registered at, comma separated; unset (none) by default. Host, optionally with a port. Exact match; no wildcards. Never-allowed addresses cannot be named. An entry that is a URL or holds a `*` refuses to start. |
| `OPENBOT_THIS_MACHINE_HOST`          | For a server in a container on the person's own machine: the host name that container reaches the machine by. An agent, or an AI provider or transcription service, at a loopback address (`localhost`, `127.x`, `[::1]`) is dialled through it; the address as typed is what is checked, stored and shown. OpenBot Desktop sets `host.docker.internal`. Unset (the default) dials addresses as written. A value with a scheme, port or path refuses to start. |
| `AGENT_COMPUTER_POLICY`              | JSON action policy: `{"mode":"enforce","deny":[...],"allow":[...]}`. `mode` is `enforce` or `dry-run`. Each rule is a Cedar policy (starting `forbid` in `deny`, `permit` in `allow`) or a CEL expression, accepted for 12 months; see [Browser action governance](architecture.md#browser-action-governance). Invalid JSON, an invalid policy, a Cedar rule that doesn't validate against OpenBot's schema, or a Cedar rule in the wrong list refuses to start. |
| `COMPUTER_RUNTIME`                   | Set to `runsc` to run supervised computers under gVisor.                                  |
| `COMPUTER_SANDBOX`                   | Set to `on` to enable Chromium's own sandbox where the host permits user namespaces. Which way it went is printed at start-up. Compose's `agent-computer` service does not pass it from `.env`, and the supervisor does not forward it to the computers it creates: in Compose put it in `egress.env` (see below), which reaches the shared computer, and on Helm in `computers.extraEnv`. |

`COMPUTER_SANDBOX` is not the cluster sandbox provider. A Kubernetes deployment can instead run each
computer as a sandboxed pod, selected by `COMPUTER_SANDBOX_NAMESPACE` with `COMPUTER_SANDBOX_IDLE_AFTER`
and `COMPUTER_SANDBOX_TEMPLATE_FILE` beside it; those are set by the Helm chart, not by Compose, and
are covered in the Helm guide that comes with the chart (`helm show readme`). The chart sets them for
`computers.mode: sandbox`, from `computers.sandbox.namespace` (the release's namespace by default) and
`computers.sandbox.idleAfter`. The server's own defaults are `30m` for the idle time, written as
`30s`, `30m`, `2h` or a plain number of milliseconds, and `/etc/openbot/sandbox-template.json` for the
template. A namespace takes precedence over `COMPUTER_SUPERVISOR_URL` and `AGENT_COMPUTER_URL`. The
similarly named `COMPUTER_SANDBOX` above only toggles Chromium's own process sandbox on a Docker
computer.

Changing `COMPUTER_BROWSER_MODE` affects new supervised computers. A computer that already exists is
left running until its image changes or its container is recreated. To apply a mode-only change to
all computers while preserving their browser profiles and workspaces, apply the new supervisor
environment and remove only the owned containers (do not remove their volumes):

```sh
docker ps -aq --filter "label=openbot.namespace=openbot" | xargs -r docker rm -f
```

The supervisor recreates each computer with the same named volumes on its next request.

### Headed or headless managed Chromium in Docker or Helm

The managed backend uses Playwright's full `chromium` channel in either mode. The Docker image
already installs that browser and Xvfb; it does not require Google Chrome. Headed is the default in
Compose (`agent-computer` and the computers the supervisor creates) and in the Helm chart
(`computers.browserMode: headed`). The computer starts its own Xvfb, so nothing appears on any screen
and the live screen, take control and hand back work exactly as before. Headed costs a little more
memory and CPU than headless.

To run headless instead, set `COMPUTER_BROWSER_MODE=headless` for Compose and recreate the shared
computer or supervisor as applicable:

```sh
docker compose --env-file backend-images.env --env-file .env up -d --force-recreate agent-computer supervisor
```

Existing supervisor-created computers retain their mode until recreated as described above. The
same per-Bot profile volumes and streamed viewer continue to work. For Helm:

```yaml
computers:
  browserMode: headless
```

Apply the Helm upgrade. A newly created computer uses the new setting; recreate existing supervised
computers through your deployment's lifecycle controls while keeping their persistent volumes. A
headless computer no longer calls itself `HeadlessChrome`: its user agent and client hints report what
the same browser reports headed.

### The person's browser

The personal edition's person's browser runs on its one computer and shows inside the page, as on
hosted OpenBot (see [Personal edition](personal-edition.md#openbot-desktop)). OpenBot Desktop writes
no `OPENBOT_BROWSER_URL`, and a Start takes out the `OPENBOT_BROWSER_URL`,
`OPENBOT_BROWSER_CONTAINER_URL`, `BROWSER_PORT` and `OPENBOT_BROWSER_ABSENT` an earlier version
wrote. Earlier versions ran a host-side browser, a separate Chrome or Edge window, with its profile
under `OpenBot/local-computer` in the platform's data directory; uninstalling OpenBot Desktop still
removes that folder and the Recorder's native messaging host manifests on Windows and from the .deb
and .rpm packages. On macOS, and for an AppImage, it stays until removed by hand.

`agent-computer` also reads:

- `PORT` (`4100`)
- `COMPUTER_BIND`: the address a managed computer listens on. Unset, every interface;
  `127.0.0.1` keeps a computer run directly on a person's machine off the network. Local Chrome
  always listens on loopback.
- `ACTION_TIMEOUT_MS` (`10000`)
- `NAVIGATION_TIMEOUT_MS` (`30000`)
- `BROWSER_TURN_LIMIT_MS`: how long one action may hold a Bot's browser before the next goes ahead
  anyway, logged as `browser-turn-overrun` (one navigation timeout plus two action timeouts)
- `WORKSPACE_DIR` (`/workspace`)
- `PROFILES_DIR` (`/profiles`)
- `COMPUTER_BOT_ID` (`shared`; letters, digits, hyphen and underscore, or the computer stops at
  start)
- `EGRESS_PROXY_DEFAULT` (in `egress.env`, see below)
- `EGRESS_PROXY_<BOT_ID>` (in `egress.env`, see below)
- `COMPUTER_SHELL_ENV`
- `COMPUTER_SCRATCH_DIR`: a folder on the computer's own disk where each Bot's caches and
  user-installed tools go (`XDG_CACHE_HOME`, npm's cache and global prefix, Bun's cache,
  `PYTHONUSERBASE`), instead of the workspace volume. Gone on a restart. The Helm chart sets
  `/tmp/openbot-scratch`; unset (Compose, OpenBot Desktop), they stay under the workspace.
- `COMPUTER_ATTACHMENT_COPIES_KEEP_DAYS`: clears the copies of a conversation's files under a
  workspace's `attachments/` once nobody has touched them for this many days. The server copies them
  back before the next run that needs them. The Helm chart sets `7`; unset, nothing is cleared.

The numeric ones take whole numbers; anything else, or a blank value, falls back to the default.
Compose's `agent-computer` service passes only the names it lists, plus whatever is in `egress.env`,
so on Compose a setting it does not list goes in `egress.env`.

A command on the computer inherits PATH, locale and terminal names, and the proxy variables, not
the rest of the process environment. Userinfo is stripped from a proxy URL, so a password in
`HTTP_PROXY` is not in `env`. `COMPUTER_SHELL_ENV` is a comma-separated list of extra names to
pass. Naming a secret or a credentialed proxy there is an operator's decision; the default does not.

### A Bot's browser console and network log

A Bot's browser keeps a log of what its pages do: what each page wrote to its console, with its
uncaught errors, and the network requests it made. A person and the Bot read the same log.

- **The person** presses **Developer tools** at the end of the Bot's browser bar. A panel opens under
  the screen with **Console** and **Network**. A failed request and an error are marked; selecting a
  request shows its headers and its body. Anybody who may watch the Bot's screen may open it, without
  taking control. It is on the web app and OpenBot Desktop, not on OpenBot Mobile.
- **The Bot** has three tools for it, the names and shapes of Chrome DevTools MCP's and Playwright
  MCP's: `openbot_browser_console_messages` (the console, by level), `openbot_browser_network_requests`
  (the requests, all or only the failed ones) and `openbot_browser_network_request` (one request's
  headers and, when asked, its body). A Bot reaches for them when a page misbehaves, a form fails or a
  request errors, so you can ask it "why won't this form submit?". Every Bot holds them, a Bot
  connected over AG-UI as much as a built-in one, in a conversation, a routine and a task. They are
  reads: they ask nobody's approval and need nobody to hand over control. They need the Bots'
  browser switch (`cloudBrowser`), as every browser tool does, and a computer that is asleep is not
  woken to read them: its browser has no log yet.

What is kept, and what isn't:

- The last 500 console messages and the last 500 requests of each tab, in the computer's memory
  only. Nothing is written to disk or to the database. **Clear browser data** and closing the
  browser drop the log, and a request's detail is gone once it falls out of the last 500.
- Text and addresses are cut to 2,048 characters and masked by the computer's secret masking, so a
  key or a token in a console message or a URL never reaches the person's panel or the Bot. The
  values of headers that carry credentials (`Cookie`, `Set-Cookie`, `Authorization`,
  `Proxy-Authorization`, and any the masking treats as secret) read `[redacted]`. A response body is
  read only when asked for, for text types only, and only its first 65,536 characters, masked.
- Reading the log leaves no row on the audit trail. It shows what the person watching the screen
  can already see.

The API is `listBotBrowserConsoleMessages`, `listBotBrowserNetworkRequests` and
`getBotBrowserNetworkRequest` under Browsers, served where the deployment answers `botBrowserLogs`.

### Per-Bot egress

The two egress variables live in `egress.env` at the repository root, not in `.env`. `EGRESS_PROXY_<BOT_ID>`
is derived from a Bot's id, so there is no fixed set of names for Compose to list the way it lists
every other variable, and Compose passes a container only the names it is given. A file of its own
rather than `.env` because that one holds the deployment's secrets and neither the browser container
nor the supervisor is given those.

```sh
# egress.env
EGRESS_PROXY_DEFAULT=http://user:password@proxy.internal:8080
EGRESS_PROXY_SALES_BOT=http://sales.proxy.internal:8080
```

The file is optional and gitignored. Without it every Bot's browser goes out directly, which is the
default. Both the shared computer and the supervisor are given it: the computer resolves its own
proxy from these names, and the supervisor forwards them into each computer it creates.

Every computer runs its own filtering proxy on `127.0.0.1`, which applies the network policy an
administrator sets under **Admin > Computers > Network**, and it sets `HTTP_PROXY`, `HTTPS_PROXY` and
`NO_PROXY` for itself and its shell to point at that filter. Do not set those three to reach an
upstream proxy; use `EGRESS_PROXY_<BOT_ID>` or `EGRESS_PROXY_DEFAULT`, which the filter chains to.

The server pushes each Bot's policy to its computer when the computer wakes, ahead of the Bot's next
action after any change to the enterprise controls, and to every running computer every 30 seconds.
A push that does not land, such as one to a computer that is still starting, is tried again after
1, 2, 4, 8 and 16 seconds. The server logs one `egress-policy-push-waiting` line when that starts,
`egress-policy-delivered` when it lands, and an `egress-policy-push-failed` error only if computers
have still not taken their policies after five minutes. Until a policy has arrived, the filter
refuses every connection. Metadata and link-local
addresses (`169.254.0.0/16`, `fe80::/10`, `fd00:ec2::254` and the like) are refused in every mode,
including `allow_all`. `EGRESS_POLICY_REQUIRED=0` (or `false`) lets the filter allow everything
until a policy arrives instead, which only a computer run with no API server should need. It is read
by the computer: in Compose put it in `egress.env`, which reaches the shared computer, and on
Kubernetes put it in `computers.extraEnv`. Of `egress.env`, the supervisor forwards only the
`EGRESS_PROXY` names, so a computer it creates does not receive it.

The supervisor also reads:

- `PORT` (`4300`)
- `COMPUTER_IMAGE` (`openbot:latest`): the OpenBot image, which it starts as a computer
  (`/app/bin/openbot-computer`)
- `COMPUTER_NAMESPACE`
- `COMPUTER_NETWORK`
- `COMPUTER_SERVER_CONTAINER`: the server's container (a name, an id or a Compose service), which
  the supervisor puts on each organization's own computer network when `COMPUTER_NETWORK` is set.
  Needed only once an organization other than `default` has computers; without it, those computers
  are refused, naming this setting.
- `COMPUTER_MEMORY_BYTES`: a memory limit for each computer it creates, as a whole number of bytes.
  Anything else stops the supervisor at start. Unset, no limit.
- `COMPUTER_BROWSER_MODE`, which it passes to each computer it creates. Anything but `headed` or
  `headless` stops the supervisor at start.
- `DOCKER_SOCKET`

`ENGINE_SOCKET` is separate from those, because it is read by Compose rather than by the supervisor:
it is the host path mounted into the supervisor as `/var/run/docker.sock`. Unset, it is
`/var/run/docker.sock`, which is right for Docker and for Podman on macOS, where `podman machine`
symlinks that path to the rootless socket. Rootless Podman on Linux needs
`ENGINE_SOCKET=$XDG_RUNTIME_DIR/podman/podman.sock`: there the default path is either missing or a
symlink to the rootful socket, which is not the one running, and the supervisor reports that it
cannot reach Docker.

`COMPUTER_NAMESPACE` defaults to `openbot` and names the deployment a computer belongs to. It is part
of every container and volume name the supervisor derives, and the supervisor acts only on computers
carrying it, so two deployments on one Docker host never adopt each other's.

Per-Bot computers belong to the supervisor rather than to Compose, so `docker compose down -v` does
not remove them: their containers keep running and their profile volumes, which hold whatever the
Bots are signed in to, survive. Remove them by the label the supervisor sets:

```sh
docker ps -aq --filter "label=openbot.namespace=openbot" | xargs -r docker rm -f
docker volume ls -q --filter "label=openbot.namespace=openbot" | xargs -r docker volume rm
```

Proxy credentials may appear in proxy URLs, but the computer strips them before reporting proxy status.

### Getting past bot checks

Sites behind Cloudflare and similar services (ChatGPT, Canva and many more) decide on every request
whether it comes from a person, a known good bot, or something to challenge. A Bot's browser gives
them three answers, in order of how much each one is in the operator's hands, and then a fallback
for when none of them is enough.

1. **A real browser.** Headed Chromium, the default for hosted computers (see above). Headless
   Chromium is what bot checks are best at spotting, and is challenged even from a residential
   address.
2. **Web Bot Auth, off unless you switch it on.** The browser signs every request as coming from
   this deployment, the way OpenAI's agent does. A site that allows signed agents lets it through.
   See below.
3. **Where the traffic leaves from.** A datacenter address is the other thing bot checks key on. A
   residential or ISP proxy changes it. See [Residential or ISP proxy](#residential-or-isp-proxy).
4. **The handoff, which is the designed fallback.** When a site still challenges (a "Verify you are
   human" check, a CAPTCHA, a sign-in), the Bot asks for help, the person takes control in the live
   screen, solves it, and hands back. OpenBot never solves a challenge on anyone's behalf. The page
   survives a computer restart: the handoff reopens it rather than showing a blank browser.

#### Web Bot Auth

[Web Bot Auth](https://developers.cloudflare.com/bots/reference/bot-verification/web-bot-auth/) is
Cloudflare's signed-agent scheme, built on HTTP Message Signatures (RFC 9421). With it on:

- The server holds one Ed25519 key and publishes its public half, signed, at
  `<public URL>/.well-known/http-message-signatures-directory` (content type
  `application/http-message-signatures-directory+json`).
- Every request a Bot's browser sends carries `Signature-Agent: "<public URL>"`, plus `Signature-Input`
  and `Signature` over `@authority` and `signature-agent`, with `created`, a 60 second `expires`, a
  nonce, `tag="web-bot-auth"` and the key's JWK thumbprint as `keyid`. The headers are added inside
  the browser as each request leaves it, so the egress filter still judges every connection, TLS is
  still Chromium's own, cookies are unchanged, and no CORS preflight is added.

**When it is on.** Only when `WEB_BOT_AUTH=on` (on Helm, `config.webBotAuth: "on"`). Unset or `off`
means off, whatever the address. An OpenBot deployment is private by design, and signing announces
it: every site a Bot visits sees the deployment's URL, and Cloudflare will only register a key
directory it can fetch from the internet. So it is a deliberate choice, made by an operator whose
public URL is reachable and who wants sites to know their Bots. `on` needs `OPENBOT_PUBLIC_URL` (or
`BETTER_AUTH_URL`) to be https and not this machine, and is refused at start-up otherwise. A private
https address (`10.x`, `192.168.x`, `*.internal`, a single-label name) is accepted, because only the
operator knows whether their verifier reaches it.

**The key.** Derived from `KEY_ENCRYPTION_KEY` (one way, with HKDF), so every replica and restart
signs with the same key and nothing new is needed to start. `WEB_BOT_AUTH_KEY` names one instead, an
Ed25519 private JWK (on Helm, `secrets.webBotAuthKey`). The server hands it to each computer with
the network policy it already pushes, because the browser is what signs: a Bot's computer can sign as
this deployment, which is what it is for, and nothing else the deployment holds can be recovered from
it. Rotate by setting a new `WEB_BOT_AUTH_KEY` and registering again.

**Registering with Cloudflare (manual, once).** Signing earns nothing until Cloudflare knows the key:

1. Check the directory answers from the internet:
   `curl -i https://openbot.example.com/.well-known/http-message-signatures-directory` shows `200`,
   the content type above, `Signature` and `Signature-Input` headers, and one key.
2. In the [Cloudflare dashboard](https://dash.cloudflare.com/), choose your account, then
   **Manage Account** > **Configurations** > **Bot Submission Form**.
3. For **Verification Method**, choose **Request Signature**. For **Validation Instructions**, give
   the key directory URL from step 1. Submit.
4. Follow the request under **BotBase** > **Submission history**.

Until it is approved, signed requests are treated like any others. Other services that verify Web
Bot Auth read the same directory.

**What it tells sites.** Every site a Bot visits, Cloudflare-fronted or not, sees this deployment's
public URL in `Signature-Agent`. That is the point (an honest agent says who it is), and it is why
it is off unless switched on.

**What is signed.** Every request the browser sends, whatever sent it: pages, redirects,
subresources, cross-site frames running in processes of their own, dedicated workers, and service
workers, including their script fetches. The signing happens in one browser-level DevTools session,
so no kind of target can be missed by not being attached. The identity is per deployment, not per
Bot. The local Chrome backend never signs: it is the person's own browser.

#### Residential or ISP proxy

`EGRESS_PROXY_DEFAULT` (and `EGRESS_PROXY_<BOT_ID>`, see [Per-Bot egress](#per-bot-egress)) takes a
residential or ISP proxy's gateway URL, credentials included:

```sh
# egress.env
EGRESS_PROXY_DEFAULT=http://customer-user:password@gateway.residential.example:8000
```

On Helm, put the URL in a Secret and turn it on:

```yaml
computers:
  egressProxy:
    enabled: true
    # existingSecret: my-proxy        # or let the chart hold it in secrets.egressProxyUrl
    # existingSecretKey: egress-proxy-url
networkPolicy:
  computerExtraEgress:                # needed when networkPolicy.enabled
    - to: [{ ipBlock: { cidr: 0.0.0.0/0 } }]
      ports: [{ port: 8000, protocol: TCP }]
```

It reaches the shared computer and every per-Bot computer as `EGRESS_PROXY_DEFAULT`. The egress
filter chains to it, so the network policy still decides what a Bot may reach, and the proxy's
credentials are split out before Chromium or any status report sees them.

**This is the operator's choice, and it is off by default.** Through a residential proxy, a Bot's
traffic leaves from an address a consumer ISP owns, so a site sees what looks like a person at home
rather than a datacenter. That is why it works, and it is a choice to make knowingly: it changes
what the Bot appears to be, where Web Bot Auth says what it is. They can be used together.

## Images

Every OpenBot image `docker-compose.yml` names is published by a release, so a machine can run the
stack without a toolchain and without waiting for Chromium to build.

| Service           | Setting             | Published image                            |
| ----------------- | ------------------- | ------------------------------------------ |
| `agent-computer`  | `COMPUTER_IMAGE`    | `ghcr.io/copilotkit/openbot`, the same image as the server |
| `supervisor`      | `SUPERVISOR_IMAGE`  | `ghcr.io/copilotkit/openbot-supervisor`     |
| `agent-langgraph-agui` | `LANGGRAPH_IMAGE` | `ghcr.io/copilotkit/openbot-agent-langgraph-agui` |
| `agent-langgraph-ts` | `LANGGRAPH_TS_IMAGE` | `ghcr.io/copilotkit/openbot-agent-langgraph-ts` |
| `server`          | `SERVER_IMAGE`      | `ghcr.io/copilotkit/openbot` |

The server, the computer and the supervisor are never built from a checkout. Unset, each is pulled
at one tag, `OPENBOT_BACKEND_TAG`, which `backend-images.env` names and `scripts/start.sh` hands to
Compose; the same name in the environment or in `.env` wins over that file. A Compose run by hand
names the file itself (`docker compose --env-file backend-images.env --env-file .env up -d`). Set to
a published reference, pinned by digest, a setting above wins over the tag. One image runs as the
server and as every computer, each service naming its own command. The two LangGraph engines,
the managed Bot `agent-langgraph-agui` and the TypeScript `agent-langgraph-ts`, are the images a
checkout builds: unset, `LANGGRAPH_IMAGE` and `LANGGRAPH_TS_IMAGE` name a local tag and Compose builds
it; set to a published reference together with `IMAGE_PULL_POLICY=missing`, Compose pulls instead. Both architectures are in every image, so the same reference works on an
arm64 laptop and an amd64 server.

`docker-compose.yml` still defines `worker` and `migrate` on the server's image, and `agent-bot`
and `agent-langgraph`, for OpenBot Desktop apps from the release before. Nothing starts them: the
server applies its own migrations as it starts and does the scheduled work itself (firing routines,
cleaning up unsent attachments, suspending idle computers).

`IMAGE_PULL_POLICY` is `missing` by default for the three pulled services. The managed Bot needs it
set because a service carrying a `build` section builds by default
however its image is named. It is also not a promise that nothing is built: a pull that fails falls
back to building, which suits a developer and does not suit a machine with no toolchain, where the
useful answer is that the image could not be fetched. Somewhere that must never build, override the
`build` sections away instead.

`docs/releasing.md` shows reading the digests straight out of a release's `container-images.json`.

## Setup checklist

**Settings → Setup** shows admins one row each for
CopilotKit Intelligence, the AI model, the Bot computer, more apps (Composio or Arcade) and Slack and
Teams. They are read from `GET /api/v2/organizations/{organizationId}/setup-checklist`, and
`POST /api/v2/organizations/{organizationId}/setup-checklist/check` asks again.

- **Ready means it works.** Intelligence is read from its own entitlement answer and the model from
  the provider's answer for the key in use now. A computer is Ready when every running one took its
  network policy; with none running it reads "not checked". More apps and Slack and Teams read Ready
  when they are configured.
- **Who reads it decides what it says.** An admin, and somebody running OpenBot alone
  (`OPENBOT_SINGLE_USER`), is shown the page or the variable that closes each gap. Everybody else sees
  whether it works and "Your admin sets this up.", and their response carries no variable name.
  Only those who can act on it get the Settings page.
- **What it costs.** Both routes need a signed-in person. Answers from Intelligence, the provider and
  the computers are kept for five minutes. A read asks again sooner only when one of them could not
  be had (Intelligence did not answer, or the provider was never asked about the key in use); a
  refusal waits for Check again or for the five minutes. Asking again, by a read or by Check again,
  happens at most once every ten seconds for the whole server, and never wakes a stopped computer.

## Ports

| Service           | Default port               | Setting           |
| ----------------- | -------------------------- | ----------------- |
| `app`             | 3010                       | `APP_PORT`        |
| `server`          | 3001                       | `SERVER_PORT`     |
| `agent-computer`  | 4100                       | `COMPUTER_PORT`   |
| `agent-langgraph-agui` | 4201 host / 4206 container | `LANGGRAPH_PORT` |
| `agent-langgraph-ts` | 4215                       | `LANGGRAPH_TS_PORT` |
| `agent-harness` (the harness picked in setup) | 4202 | `PICKED_HARNESS_PORT` |
| `supervisor`      | 4500 host / 4300 container | `SUPERVISOR_PORT` |
| PostgreSQL        | none ([below](#connecting-to-the-database)) | `POSTGRES_PORT` |
| artifacts host    | none (OpenBot Desktop: 3011) | `ARTIFACTS_PORT` |

`ARTIFACTS_PORT` is the artifacts host on this machine: a second port of the `server` service,
published on 127.0.0.1 only, where an artifact's page is served sandboxed for the app to frame.
`docker-compose.yml` names it to the server as `ARTIFACTS_PUBLIC_HOST=127.0.0.1:<port>`, so a page
always runs on another origin than the app's. A single-user OpenBot refuses any artifacts host that
isn't loopback. Unset, there is no artifacts host and pages aren't framed.

Set these in `.env` or in the environment. `docker-compose.yml` publishes on them and
`scripts/start.sh` reads the same names to decide where to look, so one setting moves a service and
everything that talks to it. Compose's `server` service reaches the database, the computer and the
managed Bot by service name on the Compose network, whatever the host ports are. The addresses built
from the ports are separate settings only for a server run outside Compose, where a moved service
also needs its URL changed: `DATABASE_URL`, `AGENT_COMPUTER_URL` and `MANAGED_AGENT_AG_UI_URL`.

Set `OPENBOT_ONE_COMPUTER_EACH=false` when using `start.sh` to run everybody's Bots against one shared computer instead of one per person.

### Connecting to the database

The database has no port on your machine. To run a query, use the `psql` in its container:

```sh
docker compose exec postgres psql -U openbot
```

If a tool of your own needs a port, or you run the server outside Compose, add this to
`docker-compose.override.yml` beside `docker-compose.yml` and start OpenBot again:

```yaml
services:
  postgres:
    ports:
      - "127.0.0.1:${POSTGRES_PORT:-5432}:5432"
```

This publishes the database on `127.0.0.1`, at `POSTGRES_PORT` or 5432. Without these lines
`POSTGRES_PORT` has no effect. The database is for the installation's own services, so keep the port
only while you need it: remove the lines and start OpenBot again. OpenBot Desktop with Podman on a Mac
does not publish it.

### The database's password

`scripts/start.sh` gives each installation a database password of its own and keeps it in `.env` as
`POSTGRES_PASSWORD`, which only you can read. A tool of your own that connects through a published
port needs that password. The `psql` command above does not.

An installation from an earlier release gets its own password the next time you run
`scripts/start.sh`. Your data stays where it is. If that start is interrupted, run it again and it
finishes. A `DATABASE_URL` in `.env` that names the published port gets the new password too.

Two kinds of installation keep the password `openbot`, which every earlier release shared, until you
run the command below: one that 1.3.2 or earlier updated with `scripts/update.ts local` and
`--topology image`, and one you start with `docker compose up` yourself. Run it in the folder with
`docker-compose.yml`. Like `scripts/start.sh`, it needs Bun:

```sh
bun --no-env-file scripts/update.ts local database-password
```

It writes a new password to `.env`, gives it to the database and, if OpenBot's server is running,
starts the server again with it. It also makes the database's container again if `docker-compose.yml`
changed, which closes the port earlier releases published. Your data stays where it is, and the
command never shows the password. It is safe to run again: if it is interrupted, the next run finishes
it. If you start OpenBot with variables that are not in `.env`, set the same ones for this command. If
it cannot start the server again the same way, it says so and changes nothing.

OpenBot Desktop changes the password itself, but not during an update. An installation from an earlier
release keeps the old password when the update starts OpenBot, and gets its own at the first Start or
Restart after that. A database that stores its password as md5 keeps the password it has. OpenBot
Desktop reads `POSTGRES_PASSWORD` only from the installation's `.env`, never from the environment it
was started with.

To choose the password yourself, set `POSTGRES_PASSWORD` before the first start, with only letters,
digits and `-` `.` `_` `~` in it. OpenBot never replaces a password you chose.

Keep `.env` when you move or copy an installation. If the start says that the database has another
password than `.env`, put the right one back in `.env`, or give the database the one `.env` names.
This asks for it:

```sh
docker compose exec postgres psql -U openbot -c '\password openbot'
```

This is for `scripts/start.sh`. In OpenBot Desktop, use the command its error message shows.

A release before this one always connects with the password `openbot`. To go back to one, first set
that password with the same command.

### Two deployments on one Docker host

To run two deployments on one Docker host, give the second one its own `COMPOSE_PROJECT_NAME`,
`COMPUTER_NAMESPACE` and `COMPUTER_IMAGE`. Container and volume names are global to a host, and the
namespace is what keeps each deployment's per-Bot computers its own.

Give it its own `DEPLOYMENT_ID` as well when it shares an Intelligence project, which a copy made
from the same `.env` does. Threads are listed per Bot and carry nothing else that says where a
conversation came from, so the name goes into every thread id a deployment mints and is how its own
conversations stay tellable from the other's.

## Tenant package

The tenant package contains five required YAML files, and two optional:

```text
examples/fintech/
├── brand.yaml
├── agents.yaml
├── channels.yaml
├── model.yaml
├── knowledge.yaml
├── skills.yaml      (optional)
├── agents/          (optional, one coworker per file)
└── catalog/         (not loaded: coworkers to copy into agents/)
    └── expense-review.yaml
```

### `brand.yaml`

```yaml
tenant:
  id: openbot
  product_name: OpenBot
```

`tenant.id` owns the Bots and channels the package seeds, and names the deployment when
`DEPLOYMENT_ID` is unset. A package that changes its id lists the ids it had before:

```yaml
tenant:
  id: openbot
  former_ids: [personal]
  product_name: OpenBot
```

A deployment set up under a former id keeps that name, and its Bots and channels move to the new id
on the next start. Without it, the server refuses the package's own Bots as another package's and
does not start.

Optional theme:

```yaml
skin:
  stylesheet: theme.css
```

The web app reads the stylesheet relative to the tenant package when it is built. Set
`TENANT_PACKAGE_DIR` for the app build as well as the server, and rebuild the app after changing
the stylesheet. The file must exist inside the tenant package. Its values override the default
theme, with unspecified variables keeping their defaults.

Theme CSS may define only `:root` and `.dark` blocks, approved theme variables, and no `@import` or `url()`.

### `agents.yaml`

```yaml
agents:
  - id: knowledge
    name: Knowledge
    title: Company Knowledge
    role_description: Answer company knowledge questions and cite sources.
    avatar_seed: knowledge
    type: built-in
    system_prompt: >-
      Answer from the sources you can reach with the tools you have been given, and cite what you
      used. If you have no tool for a source, or a tool tells you it is not connected or reports an
      error, say that plainly. Never answer from your own memory as though it came from a source, and
      never claim you lack access to something a tool has just returned.

  - id: risk-analyst
    name: Risk Analyst
    title: Risk & Compliance
    role_description: Investigate policies and controls.
    type: remote-ag-ui
    endpoint: ${MANAGED_AGENT_AG_UI_URL:-}
```

Each agent requires `id`, `name`, `title`, `role_description`, and `type`.

| Type            | Required field  |
| --------------- | --------------- |
| `built-in`      | `system_prompt` |
| `remote-ag-ui`  | `endpoint`      |
| `remote-mastra` | `endpoint`, and optionally `remote_agent_id` to pick one agent on that Mastra server |

A remote agent whose `endpoint` resolves to an empty string is left out rather than refused, and it
is dropped from every channel's `permitted_agents` too. That is how the example package carries a row
for a Bot that only exists once something is configured.

An agent may list `skills:`, slugs of skills this package ships in `skills.yaml`. A slug the package
does not ship, or the same slug twice, stops the server. Two agents with the same `id` in
`agents.yaml` stop it as well.

The two types are told different amounts, which is easy to miss. A `built-in` agent gets its
`system_prompt`; a `remote-ag-ui` agent has none, and its `role_description` is the only instruction
it ever receives from the package. Write that sentence as the whole brief for the Bot, not as a
label for a list.

Both kinds are also told, by the deployment rather than by the package, to say where an answer came
from: cite what a tool returned, and say plainly when the answer is from the model's own knowledge
rather than from anything it read. That rule is not written per agent, so it cannot be missing from
the next one somebody adds.

Any `${NAME}` in a package file is replaced with that environment variable, so one package works
against a local stack, a staging one and production. `${NAME:-fallback}` uses the fallback when the
name is unset or empty, which is how the example package points at the Bot in the box without
requiring any configuration. A name with neither a value nor a fallback stops the server with a
message saying which file wanted it, rather than leaving a Bot pointed at an address nobody meant.

### `agents/`

A coworker may also be one file of its own, in an `agents/` directory beside `agents.yaml`. Both are
read, and a package that keeps every coworker in `agents.yaml` is unchanged.

The shipped package starts with two coworkers, General Assistant and Knowledge, both in `agents.yaml`.
Its other two entries, Risk Analyst and the picked harness, register only when their endpoints are
configured. Ten more are in `catalog/`, which is not read. Copy one into `agents/` to add it:

```yaml
# examples/fintech/agents/expense-review.yaml, copied from catalog/
id: expense-review
name: Expense Review
title: Finance Operations
role_description: Check one expense claim at a time against the policy as it is written.
avatar_seed: expense-review
type: built-in
system_prompt: Quote the clause you relied on, and leave the decision to a person.
skills:
  - find-a-document
```

The file holds the coworker on its own, as above, or a list under `agents:` the way `agents.yaml`
does. Only `.yaml` and `.yml` are read, so a README beside them is left alone. Files are read in
filename order, and every check that applies to a row in `agents.yaml` applies here too: a refusal
names the file it came from.

Two files declaring the same `id`, or a file repeating an id `agents.yaml` already uses, stop the
server and both files are named. Nothing wins by being read later — which coworker a deployment runs
should not depend on what a directory listing happened to return.

The directory is in the package checksum, so adding, editing or deleting a coworker there is a
package change like any other and a running deployment notices it on the next boot.

**Deleting a file does not remove the Bot from a deployment that already registered it.** The next
boot stops declaring it, but its row stays, still owned by the package, so it is still listed and
still refused by delete as protected. Only a remote coworker whose `endpoint` is blank is retired
automatically. Retire one that is gone from the package by setting `deleted_at` on its
`agent_profiles` row, which is what delete does for a Bot somebody made.

### `channels.yaml`

```yaml
channels:
  - id: risk-and-compliance
    name: Risk & Compliance
    description: Investigate policies and controls.
    permitted_agents: [knowledge, risk-analyst]
    allowed_groups: [risk, compliance]
```

Each channel requires `id`, `name`, `description`, `permitted_agents`, and `allowed_groups`. Every `permitted_agents` entry must match an agent id. A channel `id` declared twice, or an agent listed twice in one channel, stops the server.

`allowed_groups` is validated and stored, and nothing reads it. It decides nothing today, and a
deployment that writes one must not treat it as an access control. Both halves of that control are
missing, not one: `users.groups` is filled by [SCIM provisioning](#scim-provisioning) and read by
per-group capability switches and network policies, but no channel route compares it with a
channel's list. Channel
access is decided by membership alone — every channel route resolves the caller's row in
`channel_memberships` and refuses without it.

Package-declared channels get no membership rows from `synchronizeTenantPackage`, so today they
are unreachable rather than open. The field is kept because the enforcement it is named for needs
the declaration and needs group membership arriving from the identity provider, and neither this
column nor `users.groups` is the wrong shape for it.

### `model.yaml`

```yaml
model:
  provider: openai
  credential_secret_ref: openai-api-key
  default_model: gpt-5.6-terra
```

`provider` must be `openai` or `anthropic`. `credential_secret_ref` is a reference to a stored credential, not a credential value. `default_model` is passed through as written, so an OpenAI-compatible endpoint reached through `OPENAI_BASE_URL` takes the name that endpoint publishes.

At start-up the server asks OpenAI or Anthropic, once, whether the configured key can call `default_model`. A key that cannot (a project key whose model allowlist leaves it out, say) would otherwise fail at the first message; instead the log says `model-unavailable`, naming the model and the fix. A rejected key logs `model-credential-rejected`. Nothing is asked with no key configured yet, or of an endpoint set by `OPENAI_BASE_URL` or `ANTHROPIC_BASE_URL` to another host. A base URL that is the provider's own API written out (`https://api.openai.com/v1`, say) is still asked. Start-up never waits for the answer, which the [setup checklist](#setup-checklist) also shows.

### `knowledge.yaml`

```yaml
sources:
  - type: google-drive
    roots: [Policies, Compliance]
  - type: microsoft-onedrive
    roots: [Risk, Operations]
```

Supported source types are `google-drive` and `microsoft-onedrive`.

The server checks this file at startup and refuses a malformed one, but nothing reads the sources
yet. The connector that used them indexed a whole Drive with one service account, so every answer
came back as the deployment rather than as the person asking, and it was removed. There is no
OneDrive connector. What the Knowledge Bot can read is whatever its grants reach: Google Drive or
Notion, connected by each person under Connections.

### `skills.yaml` (optional)

```yaml
skills:
  - slug: find-a-document
    title: Find a document
    summary: Search the connected document sources for a file and read what it says.
    instructions: >-
      Search first, then read the file you found rather than answering from its title.
    tools:
      - google-drive/search_files
      - google-drive/read_file_content
```

Each skill becomes a deployment skill on boot: everybody sees it in the `/` menu, and which Bots carry it is decided in Admin like any other.

`tools` is why this file matters beyond the instructions. A Bot holding more than twelve tools is offered, per run, only the tools of the skills that match the message, so the matching needs skills to match against. Shipping the declaration with the skill is what makes connecting a connector the only step; without it a deployment has no skills, nothing matches, and the narrowing never switches on.

Refs are `serverId/toolName`, the same form a grant is written in. A package may name tools for a connector nobody has added — the ref sits inert until that connector exists, because what a Bot is offered is always intersected with what it was granted. **Naming a tool here grants nothing.**

One slug is load-bearing. A Bot granted `skill-creator` is offered the four tools that let a conversation end in a saved skill, so a package shipping that skill should also grant it to a Bot in `agents.yaml` — shipping it and granting it to nobody boots a deployment where writing a skill in the composer quietly does nothing. It declares no `tools`, and should not: those four are the app's own rather than a connector's, so they are not `serverId/toolName` refs. See [architecture.md](architecture.md#writing-a-skill-in-a-conversation).

Slugs are 2 to 40 lowercase letters, digits and hyphens, starting and ending with a letter or digit, the same rule the skills API and the app's form apply. A slug declared twice in `skills.yaml` stops the server. If a package ships a slug somebody in the deployment already wrote a skill under, theirs keeps the name, the package loses that skill, and startup continues.

Omit the file entirely for a package with no skills.

## Change workflow

1. Edit the relevant `.env` value or tenant YAML file.
2. Check cross-file references, especially `channels[].permitted_agents`.
3. Keep credential values and service-account JSON out of YAML.
4. Restart the API server; invalid configuration stops startup.
5. Run:

   ```sh
   bun run format:check
   bun run lint
   bun run typecheck
   bun run test
   ```
