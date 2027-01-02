<div align="center">

<h1>
  <a href="https://open.bot/#gh-light-mode-only"><img src="docs/assets/readme/openbot-header-light.svg" alt="OpenBot" width="400"></a>
  <a href="https://open.bot/#gh-dark-mode-only"><img src="docs/assets/readme/openbot-header-dark.svg" alt="OpenBot" width="400"></a>
</h1>

### AI coworkers. Ready for the enterprise.

A modular, self-hostable workspace for AI coworkers.<br>
Choose your models. Bring your agents. Own your infrastructure.

<a href="https://trendshift.io/repositories/175080"><img src="https://trendshift.io/api/badge/repositories/175080" alt="GitHub Trending: Repository Of The Day" height="54"></a>
&nbsp;
<a href="https://www.producthunt.com/products/copilotkit?embed=true&amp;utm_source=badge-featured&amp;utm_medium=badge&amp;utm_campaign=badge-openbot-3"><img alt="OpenBot on Product Hunt" height="54" src="https://api.producthunt.com/widgets/embed-image/v1/featured.svg?post_id=1232008&amp;theme=light"></a>

<a href="https://go.open.bot/openbot-cloud#gh-light-mode-only"><img src="docs/assets/readme/platform-web-light.svg" alt="Try OpenBot Cloud" height="48"></a>
<a href="https://go.open.bot/openbot-mac#gh-light-mode-only"><img src="docs/assets/readme/platform-mac-light.svg" alt="Download for Mac (Apple silicon)" height="48"></a>
<a href="https://go.copilotkit.ai/openbot-windows#gh-light-mode-only"><img src="docs/assets/readme/platform-windows-light.svg" alt="Download for Windows" height="48"></a>
<a href="https://go.copilotkit.ai/openbot-iphone#gh-light-mode-only"><img src="docs/assets/readme/platform-iphone-light.svg" alt="Get OpenBot Mobile for iOS on the App Store" height="48"></a>
<a href="https://go.copilotkit.ai/openbot-android#gh-light-mode-only"><img src="docs/assets/readme/platform-android-light.svg" alt="Get OpenBot Mobile for Android on Google Play" height="48"></a>
<a href="https://go.open.bot/openbot-cloud#gh-dark-mode-only"><img src="docs/assets/readme/platform-web-dark.svg" alt="Try OpenBot Cloud" height="48"></a>
<a href="https://go.open.bot/openbot-mac#gh-dark-mode-only"><img src="docs/assets/readme/platform-mac-dark.svg" alt="Download for Mac (Apple silicon)" height="48"></a>
<a href="https://go.copilotkit.ai/openbot-windows#gh-dark-mode-only"><img src="docs/assets/readme/platform-windows-dark.svg" alt="Download for Windows" height="48"></a>
<a href="https://go.copilotkit.ai/openbot-iphone#gh-dark-mode-only"><img src="docs/assets/readme/platform-iphone-dark.svg" alt="Get OpenBot Mobile for iOS on the App Store" height="48"></a>
<a href="https://go.copilotkit.ai/openbot-android#gh-dark-mode-only"><img src="docs/assets/readme/platform-android-dark.svg" alt="Get OpenBot Mobile for Android on Google Play" height="48"></a>

[Website](https://go.open.bot/openbot-website) · [Docs](docs/README.md) · [**OpenBot for Business →**](https://go.open.bot/openbot-business) · [**Self-hosting guide →**](https://open.bot/resources/enterprise-agent-guide) · [Kubernetes](#deploy-on-kubernetes) · [Run from source](#run-from-source)

<a href="https://github.com/CopilotKit/OpenBot/releases/latest"><img src="https://img.shields.io/github/v/release/CopilotKit/OpenBot?style=flat-square&amp;label=latest&amp;labelColor=18181B&amp;color=3F3F46" alt="Latest release"></a>

From [CopilotKit](https://www.copilotkit.ai), creators of [AG-UI](https://github.com/ag-ui-protocol/ag-ui).

</div>

https://github.com/user-attachments/assets/6a82c300-4be5-4866-99d1-4671ca165231


<p align="center"><sub>Watch a Bot use its browser and tools, answer with interactive results, and wait for your approval before it sends. Take over when it needs you, and connect the agents you already run.</sub></p>

## Getting started

### On your laptop

The easiest way to get started is with the fully self-contained app that runs on your laptop, combining the OpenBot frontend and Docker-based backend in one application.

[Mac / Apple silicon](https://downloads.copilotkit.ai/latest/OpenBot-mac-arm64.dmg) · [Mac / Intel](https://downloads.copilotkit.ai/latest/OpenBot-mac-x64.dmg) · [Windows](https://downloads.copilotkit.ai/latest/OpenBot-windows-x64-setup.exe)

[Run from source](#run-from-source)

### For your team

**OpenBot for Business** brings your agents into one workspace with company sign-in, tool permissions, approvals, and audit. Deploy on your infrastructure or work with our engineers on hosting and customization.

**Hosting it yourself?** Start with the [**self-hosted install guide →**](https://open.bot/resources/enterprise-agent-guide). Give it to your coding agent, and the agent installs OpenBot on Kubernetes in your own AWS, Google Cloud, or Azure account, with your company's single sign-on. You need a CopilotKit license, and the guide shows how to get one.

[**Get early access to OpenBot for Business →**](https://dashboard.operations.copilotkit.ai/early-access/openbot?platform=business&ref=github&utm_source=github&utm_medium=readme&utm_campaign=openbot-early-access) · [**Talk to an engineer**](https://open.bot/business) · [**Kubernetes setup**](#deploy-on-kubernetes)

<a id="early-access-platforms"></a>

### Web, mobile, and chat

[Web](https://dashboard.operations.copilotkit.ai/early-access/openbot?platform=web&ref=github&utm_source=github&utm_medium=readme&utm_campaign=openbot-early-access) · [iOS](https://go.copilotkit.ai/openbot-iphone) · [Android](https://go.copilotkit.ai/openbot-android) · [Slack](https://dashboard.operations.copilotkit.ai/early-access/openbot?platform=slack&ref=github&utm_source=github&utm_medium=readme&utm_campaign=openbot-early-access) · [Teams](https://dashboard.operations.copilotkit.ai/early-access/openbot?platform=teams&ref=github&utm_source=github&utm_medium=readme&utm_campaign=openbot-early-access)

## Your workspace. Your stack.

<div align="center">
<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/openbot-stack-dark.svg">
  <img src="docs/assets/openbot-stack-light.svg" alt="OpenBot's modular stack: an enterprise workspace over built-in or AG-UI agents, your models, MCP tools, configurable infrastructure, and deployment on your laptop or Kubernetes." width="90%">
</picture>
</div>

- **Choose your models.** Use OpenAI, Claude, Gemini, or open models through an OpenAI-compatible endpoint, hosted by a provider or on your own infrastructure. Keep your provider relationships and change models as your needs change.
- **Bring your agents.** Run built-in Bots in the OpenBot server, or connect your existing agents through AG-UI from any agent execution platform. Agents built with different stacks can work in the same workspace.
- **Make it yours.** Use the MIT-licensed template as-is, white-label it, or customize it deeply. AG-UI connects agents, MCP connects tools, and the frontends and backend can evolve independently.
- **Govern work across your team.** Company sign-in, roles, tool permissions, approvals, and audit apply across the workspace. Your agents use OpenBot's tools and computers under the same policies.
- **Get help deploying it.** CopilotKit's engineers can work with your team to deploy OpenBot, connect your systems, and automate parts of specific jobs.

[Connect your agent](#bring-your-own-agent) · [Configure models and tools](docs/configuration.md) · [Explore OpenBot for Business](https://open.bot/business)

## Built on CopilotKit and AG-UI

OpenBot is built on [CopilotKit](https://www.copilotkit.ai), which is [used in production by a majority of Fortune 500 companies](https://www.copilotkit.ai/blog/series-a).

**Your agent stack.** [AG-UI](https://docs.ag-ui.com/introduction#supported-integrations) has first-class integrations across the major agent frameworks and harnesses, including Anthropic's Claude Agent SDK, Microsoft Agent Framework and Agent Harness, Google ADK, AWS Strands, Oracle Agent Spec, LangChain, Mastra, Pydantic AI, Agno, and CrewAI. Many ship first-party support; [Amazon Bedrock AgentCore supports AG-UI directly](https://docs.aws.amazon.com/bedrock-agentcore/latest/devguide/runtime-agui.html).

**Your execution platform.** Keep your agents on Amazon Bedrock AgentCore, Claude Managed Agents, [Google's Agent Platform](https://docs.cloud.google.com/gemini-enterprise-agent-platform), LangChain's Managed Deep Agents, [Microsoft Foundry Agent Service](https://learn.microsoft.com/en-us/azure/foundry/agents/concepts/hosted-agents), or your own infrastructure. Connect them to OpenBot through an AG-UI endpoint, using an adapter where needed. Your choice of agent platform stays independent of your workspace.

## Architecture

OpenBot has three parts. On your laptop, setup runs the backend and Intelligence for you. For a team, the Helm charts deploy both on Kubernetes in your own infrastructure: `openbot-bundle` installs the two together, and `openbot` installs OpenBot beside an Intelligence that already runs.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/assets/architecture-overview-dark.svg">
  <img src="docs/assets/architecture-overview-light.svg" alt="Open-source frontends (web, Mac, Windows, iOS, Android, Slack, Teams, or your own) reach the OpenBot backend through the OpenBot API. Its core includes CopilotKit Intelligence for memory, learning, and governance. Lanes run from the core, each with a built-in option inside the backend and your own outside it: agents (Built-in Bots or your own custom agents, or any agent such as ADK, LangChain, or Claude Agent SDK, hosted on AgentCore, LangSmith, Gemini Agent Runtime, or elsewhere), computers (a virtual machine for every user and bot, or your own sandbox such as Daytona, E2B, or Modal), tools (thousands of built-in connectors, or any MCP server or hub), and vaults (the built-in vault, or 1Password, HashiCorp Vault, or AWS Secrets Manager). More lanes follow the same pattern." width="100%">
</picture>

| Part | What it does |
| --- | --- |
| **OpenBot frontends** | Mac, Windows, web, iOS, Android, Slack, and Teams connect people to the same workspace. Conversations, interactive results, computer view, and approvals adapt to each surface. Fully open source and configurable, or build your own on the [OpenBot API](#api). [Choose a frontend](#getting-started). |
| **OpenBot backend** | Runs the workspace API and built-in Bots, connects external agents and tools, manages Bot computers, and enforces identity, permissions, action policies, and audit. Published as signed images and Helm charts, and reached through [one API](#api). Deploys on Kubernetes with PostgreSQL and persistent storage. |
| **CopilotKit Intelligence** | Durable conversations, memory, Automatic Learning, and enterprise governance services, running with the OpenBot backend. Included with OpenBot for Business, and free for local use and evaluation. [Licensing](#open-source-local-operation-and-licensing). |

OpenBot works out of the box, and every major part of it is modular. For each one, use what's built in, bring your own, or mix both.

| Lane | Built in | Or bring your own |
| --- | --- | --- |
| **Agents** | Built-in Bots, or your own custom agents, in the OpenBot backend. | Any agent, like ADK, LangChain, Claude Agent SDK, and more, connected through AG-UI. Hosted on AgentCore, LangSmith, Gemini Agent Runtime, or elsewhere. |
| **Computers** | A secure, persistent virtual machine for every user, and for every bot. | Your own sandbox, like Daytona, E2B, or Modal. |
| **Tools** | Thousands of connectors out of the box, with granular subtools. | Any MCP server or hub. |
| **Vaults** | The built-in vault. | Your own, like 1Password, HashiCorp Vault, or AWS Secrets Manager. |

More lanes follow the same pattern.

OpenBot enforces sign-in, tool permissions, action policies, and audit at its API, alongside Intelligence's platform services. Built-in Bots and your own agents both use AG-UI and can share the same workspace.

[Architecture details](docs/architecture.md) · [Services and ports](#services-and-ports) · [Kubernetes deployment](#deploy-on-kubernetes)

## Open source, local operation, and licensing

**The OpenBot application template is open source under the [MIT license](LICENSE).** You can fork, modify, and white-label it. It uses **CopilotKit Intelligence**, which is separately licensed and can run entirely on your own machine or infrastructure.

| Where you run it | CopilotKit Intelligence license |
| --- | --- |
| **Your laptop, for personal use and experimentation** | Requires a free local Intelligence license. Desktop setup handles this for you. |
| **Kubernetes evaluation** | Requires a free Intelligence trial license, which lasts 30 days. [Get a trial key](https://open.bot/resources/enterprise-agent-guide) by following the install guide. |
| **Kubernetes / production** | Requires a production Intelligence license beyond evaluation. OpenBot for Business includes Intelligence for use with OpenBot. [Plans and pricing](https://open.bot/pricing). |

**Fully local is an option.** Run OpenBot, Intelligence, and a compatible model locally. A cloud model or connected online app still sends requests to that service. Initial downloads, account sign-in, and local license renewal need internet access.

---

## Deploy on Kubernetes

Deploy OpenBot on **AWS EKS, Azure AKS, Google GKE, or your own Kubernetes cluster**. Each release publishes two Helm charts, versioned with the release (`openbot-bundle-1.2.13.tgz` and `openbot-1.2.13.tgz` in v1.2.13):

| Chart | What it installs |
| --- | --- |
| **`openbot-bundle`** | OpenBot and CopilotKit Intelligence together, on one PostgreSQL server. Nobody signs in to Intelligence: the chart makes OpenBot's organization, project and key in it. The quickest way to try OpenBot on a cluster, and the evaluation below. |
| **`openbot`** | OpenBot alone, pointed at an Intelligence that already runs, managed or self-hosted: its two addresses in `config.intelligence.apiUrl` and `config.intelligence.gatewayWsUrl`, and a project key. |

For a first evaluation, you need a cluster with a **default StorageClass**, `kubectl`, Helm, a **trial or production license** (the [install guide](https://open.bot/resources/enterprise-agent-guide), Step 3, gets you a 30-day trial key on the spot), and a model key. The install requests about 3.15 vCPU while it runs, plus about 0.4 vCPU while its install Jobs run; on EKS that is three t3.large nodes, not two. The commands below use an OpenAI key. For Anthropic, a model router, your own database, or OpenBot against an Intelligence you already run, use the Helm guide that comes with each chart (`helm show readme` on the chart).

> **Setting up with an AI assistant?** Give it the [**self-hosted install guide**](https://open.bot/resources/enterprise-agent-guide) first. It has your assistant ask you what it needs to know, then install OpenBot with sign-in and HTTPS. For more detail, add this README and the Helm guide (`helm show readme` on the chart below). The Helm guide covers cloud-specific values, storage, secrets, sign-in, networking, upgrades, and troubleshooting. Use the evaluation below only through a local port-forward; configure sign-in and TLS before sharing a deployment.

1. **Create `openbot-values.yaml` locally.** Replace the placeholders with your license and model key. Keep this file out of source control.

   ```yaml
   openbot:
     config:
       singleUser: true
     secrets:
       licenseToken: "<your CopilotKit trial or production license>"
       modelApiKey: "<your OpenAI API key>"
   ```

2. **Install** the `openbot-bundle` chart published with the release.

   This evaluation runs **shared computers**: every Bot runs on one computer, and a command one Bot runs can read another person's files. That suits a proof of concept only, and `openbot.computers.sharedModeAcknowledged=true` says you know it. For people, use sandbox mode instead, which gives each person a computer of their own and is more secure: install the agent-sandbox controller in the cluster and set `openbot.computers.mode=sandbox` (the Helm guide has the command).

   ```sh
   helm install openbot https://github.com/CopilotKit/OpenBot/releases/download/v1.2.13/openbot-bundle-1.2.13.tgz \
     --namespace openbot --create-namespace \
     --values openbot-values.yaml \
     --set openbot.computers.sharedModeAcknowledged=true \
     --timeout 15m
   ```

   On arm64 nodes, add `--set intelligence.embeddings.enabled=false`. The OpenBot image runs on amd64 and arm64, but the embeddings server Intelligence runs for Memory is amd64 only. Without it, Memory recalls by keyword.

   From the release after v1.1.2, the chart also installs CopilotKit's management agent into `openbot-system`, which connects a team-licensed install to CopilotKit by default (see [CopilotKit management](#copilotkit-management-on-by-default)). On a trial license and on the monthly plan it stays on. With an annual license, add `--set openbot.management.enabled=false` to leave it out.

3. **Open your evaluation.**

   ```sh
   kubectl -n openbot get pods,jobs
   kubectl -n openbot port-forward svc/openbot-server 3001:3001
   ```

   Open <http://127.0.0.1:3001>. This configuration is single-user: anyone who can reach it is an administrator. Keep the port-forward local.

The chart generates every password, key and token both products need, creates both databases, and sets up Intelligence's organization, OpenBot's project and the Learning container. OpenBot's server migrates its own database as it starts and does the scheduled work itself, so there is no migration Job and no CronJob. Automatic Learning uses your model key too.

For OpenBot against managed Intelligence, or an Intelligence you already run, install the `openbot` chart instead (`https://github.com/CopilotKit/OpenBot/releases/download/v1.2.13/openbot-1.2.13.tgz`) with `config.intelligence.apiUrl`, `config.intelligence.gatewayWsUrl` and `secrets.intelligenceApiKey`; its guide has the commands. A release of the 0.2 chart that still runs the Intelligence it installed is refused at upgrade to any later chart: keep it on 0.2, or install `openbot-bundle` as a new release in a namespace of its own.

For a team deployment, follow the Helm guide (`helm show readme` on the chart) to configure authentication, TLS, your database, secrets, persistent storage, and network policies. For a single-container alternative, see [Deploy it](#deploy-it).

### CopilotKit management, on by default

From the release after v1.1.2, both charts install a management agent into the namespace `openbot-system` (`management.enabled`). With a team license, the OpenBot server asks to connect the install to CopilotKit's management service by itself. On a server that asks for approval, an admin of the license's organization approves it once at CopilotKit's approval page (Admin → Managed updates shows the code); nobody has to on a trial license, and 1.2.16 and earlier connect with the license alone. It never connects on OpenBot Desktop, on the personal edition, on OpenBot Cloud, or without a team license.

- **What every connected install sends.** The license key itself (it names the organization and a contact email) and the install's host name and address, to connect. Then a check-in every minute: versions, which parts are running and healthy, and upgrade state. And the results of commands CopilotKit sends. Never conversations, files, prompts or secrets, and nobody's name or email address, apart from that contact email and an admin's own when they ask for more time.
- **What a trial also sends.** Health metrics, and usage as counts only: people (total, new, active, coming back, invites accepted and those routines ran for), organizations, Bots, runs (what started them, from which app and how they ended), and tokens per organization id, provider and model. An annual license sends these only if you also install the separate agent for managed upgrades.
- **Bug reports and requests for more time are separate.** They go only when a person sends one, on a trial and on a paid license. A bug report holds what they wrote, any files they chose to attach, the page they were on, their browser, the app and server versions, and the ids, models, times and outcomes of their Bot runs and failed requests just before it. It has ids for the install, the organization and the person, and OpenBot adds no name, email address or message. A request for more time holds the admin's name, their email address and the message they added.
- **What it does.** It can restart a workload and write a support bundle to a volume in your cluster, on commands CopilotKit signs. It upgrades nothing until you set managed upgrades up, and then only in a maintenance window, after a verified backup.
- **How to turn it off.** On a trial license you can't: a trial always shares all of the above. The monthly plan stays connected too. With an annual license, set `management.enabled=false` (`openbot.management.enabled=false` on `openbot-bundle`), or have an admin press Disconnect on Admin → Managed updates. Connect there turns it back on.
- **CopilotKit's runtime sends events of its own.** On a trial and on a paid license, the library that runs your Bots tells CopilotKit that OpenBot started, and that a run was asked for, started, ended or failed. The events go to `https://telemetry.copilotkit.ai` and carry an id from your license key, and nothing anybody wrote. Neither `management.enabled=false` nor Disconnect stops them. On either license, `COPILOTKIT_TELEMETRY_DISABLED` set to `"1"` in `config.extraEnv` (`openbot.config.extraEnv` on `openbot-bundle`) does.

[CopilotKit management on Kubernetes](docs/managed-upgrades.md) says more, and how to set up managed upgrades.

## Run from source

Use the template to customize the workspace, branding, Bots, and skills. The source setup below uses [an Intelligence on your own machine](#intelligence-on-your-own-machine) by default; managed Intelligence is the alternative.

```sh
git clone https://github.com/CopilotKit/OpenBot.git
cd OpenBot
```

### Requirements

To run the open-source template locally, you’ll need the following.

- Docker, for PostgreSQL, the API server and the shipped Bots. The server and
  the Bots' computers run from the published OpenBot images, which `scripts/start.sh` pulls at the
  tag in `backend-images.env`: `main` in a checkout of `main`, the images built from main, and the
  release's own version in a release (`v1.0.3` in the v1.0.3 tag). Nothing else is built or needed
  for them.
- [Bun](https://bun.sh) 1.4+, for the app, the setup helpers and the tests (some tests fail on 1.3).
- A CopilotKit account, for CopilotKit Intelligence. The free plan covers an Intelligence on your own machine and a managed project.
- A model key. The example configuration uses OpenAI; Anthropic and Google work too, with `BOT_PROVIDER` set.

### Quick start

The example configuration sets `OPENBOT_SINGLE_USER=true`, so you can try the app as a local administrator. Configure [sign-in](#sign-in) before giving anyone else access.

> **Setting up with an AI assistant?** Paste [`prompt.txt`](prompt.txt) into it first. It carries the
> same steps as below plus the things that are easy to get wrong: which of the blank keys in
> `.env.example` are actually yours to fill (the CopilotKit key and a model key), which the start
> script fills for you, and what each start-up refusal means. Every claim in it is checked against
> this repository.

1. Create `.env`:

   ```sh
   cp .env.example .env
   bun install
   ```

2. Connect Intelligence. `.env.example` leaves its two addresses and its key empty, for one of
   these to fill.

   **On this machine**, the default (a preview for macOS with Docker Desktop; see
   [Intelligence on your own machine](#intelligence-on-your-own-machine)):

   ```sh
   npx --yes copilotkit@latest login
   npx --yes copilotkit@latest local setup
   npx --yes copilotkit@latest local connect --approve-connection
   ```

   `local setup` installs Intelligence in a local cluster of its own, and `local connect` writes
   its two addresses and its project key to `.env`. Each installation has its own ports, which is
   why the example file has no address to ship.

   **A managed project instead**, where the local Intelligence does not run or to keep
   conversations in the managed service. Set the two addresses in `.env` first:

   ```sh
   INTELLIGENCE_API_URL=https://api.intelligence.copilotkit.ai
   INTELLIGENCE_GATEWAY_WS_URL=wss://realtime.intelligence.copilotkit.ai
   ```

   then:

   ```sh
   npx --yes copilotkit@latest login
   npx --yes copilotkit@latest project select
   bun scripts/setup-learning.ts
   ```

   `login` opens a browser on this machine. On a machine with no browser, such as over SSH,
   `npx --yes copilotkit@latest login --device` signs in with a code from a browser anywhere.
   `project select` asks which project in the terminal; where there is no terminal to ask in,
   name it: `npx --yes copilotkit@latest project select --project <slug or id> --json`.

   The helper provisions the selected project's runtime key, creates or reuses its
   `openbot` Learning container, then writes both settings to `.env`. It preserves
   custom container assignments and never replaces an existing OpenBot key; with one
   set, it only creates `openbot` in that key's project if it is missing.
   For fresh self-hosted setup, set `INTELLIGENCE_API_URL` to that deployment's
   HTTPS API origin (or `http://localhost` for a local one) and run the helper
   without the two `npx` commands. It opens an isolated Chrome or Edge window for
   your usual sign-in and project choice; install either browser first. For CLI-managed
   local evaluation installs, it discovers the matching dashboard with the newest installed or
   cached CopilotKit CLI and uses that dashboard for login and session requests. Discovery
   runs offline with Bun, without downloading the CLI or requiring `npx` on your PATH.
   If no CLI is available, manually hosted deployments use their API origin for sign-in. Complete the local auth
   approval shown in the browser when prompted. The runtime API URL stays unchanged. It writes
   the API URL, the key and the container, not `INTELLIGENCE_GATEWAY_WS_URL`, so
   set that one to the same deployment yourself. Once `openbot` exists, the server assigns it
   as the default by itself unless [Admin → Automatic Learning](docs/automatic-learning.md)
   has a saved setting.
   Managed Intelligence needs no separate license token.

   The same CopilotKit CLI sign-in provisions Composio automatically when you run
   `bash scripts/start.sh`. If that cannot complete, OpenBot still starts, with apps
   unavailable. You can run `bun run setup:composio` first to prepare it separately, or
   later to retry; it does not need a Learning container. The helper creates or reuses one
   isolated Composio project for this installation and saves its project key to `.env`.
   Existing Composio keys and Arcade configurations are preserved. Keep the private
   `.env.openbot-installation-id` file across restarts and interrupted setup attempts;
   do not copy it into a new installation. This needs a published CopilotKit CLI with
   `integrations composio provision` and the hosted provisioning service enabled.
   See [Composio setup](docs/plugins/composio.md#automatic-project-setup) for deployment preparation.

3. Fill the remaining required values:

   - `OPENAI_API_KEY`, or for Anthropic both `ANTHROPIC_API_KEY` and `BOT_PROVIDER=anthropic`

   The example `KEY_ENCRYPTION_KEY` is public and fine locally; generate your own with:

   ```sh
   openssl rand -base64 32
   ```

4. Run:

   ```sh
   bash scripts/start.sh
   ```

5. Open <http://localhost:3010>.

`scripts/start.sh` pulls the OpenBot images at the tag in `backend-images.env`, starts Docker services, starts the API server on port 3001 from the OpenBot server image (it applies its own migrations as it starts and fires routines itself), starts the app from this checkout on port 3010, and checks that the services answer their own health routes before printing next steps. It pulls on every start, so a checkout of `main` runs the images built from main now; offline, it uses the copies already on the machine. The server's log is `docker compose logs server`.

`scripts/stop.sh` takes the same things down, including each Bot's computer, which compose does not own; `--keep-computers` leaves the computers running. Nothing is deleted: the database, the Bots' files and their browser profiles are volumes.

Each checkout runs a stack of its own, so several can run side by side. The ports above are your main checkout's. Each `git worktree` gets a block of its own (printed when it starts) and a Compose project named after it, and `scripts/start.sh` and `scripts/stop.sh` only reuse or stop what runs from their own checkout: another worktree's stack, a stack another repository started and OpenBot Desktop are left running. `scripts/stack-own.sh` says how.

### On Windows

Run the clone inside WSL 2 with Ubuntu, and run every step above from an Ubuntu terminal.
[Windows (WSL 2)](docs/development.md#windows-wsl-2) lists what to install in Ubuntu first. Keep an
Ubuntu terminal open while you use OpenBot, and open the app from your Windows browser at
<http://127.0.0.1:3010>. These steps were checked there with a managed project in step 2.

### Intelligence on your own machine

The example configuration expects Intelligence on this machine, installed by the CopilotKit CLI as
[Evaluate Intelligence locally](https://docs.copilotkit.ai/intelligence/self-hosting-local) describes. The free
[Developer plan](https://www.copilotkit.ai/pricing) qualifies. The local license lasts 30 days and
`npx copilotkit@latest local renew` renews it as often as you need, while your account is in good
standing. It is a preview for macOS with Docker Desktop,
not a production installation. Run its
`npx copilotkit@latest local connect` from the OpenBot root, where `.env` is.

That command writes `INTELLIGENCE_API_URL`, `INTELLIGENCE_GATEWAY_WS_URL` and
`CPK_INTELLIGENCE_API_KEY` to `.env`. OpenBot reads those settings directly; no key
copying or renaming is needed. `INTELLIGENCE_API_KEY` remains supported for older
configurations. When both are set, the non-empty CLI key takes precedence so
reconnecting uses the new project's key.

To give the Bots a Learning container on that stack, see
[Automatic Learning](docs/automatic-learning.md).

## Deploy it

One image carries the app, the API, the browser the Bots drive, and optionally PostgreSQL. Same
`.env`, no Kubernetes.

```sh
# The published image. Nothing to clone and nothing to build.
docker run -p 3001:3001 --env-file .env \
  -e EMBEDDED_POSTGRES=on -v openbot-data:/var/lib/postgresql \
  ghcr.io/copilotkit/openbot:latest
```

Everything is on 3001 here, the app included, rather than the 3010 the clone uses. `latest` is the
most recent release and a version tag such as `:v1.0.1` pins one.

Leave `EMBEDDED_POSTGRES` off and set `DATABASE_URL` to point at a database you already run.
[docs/deployment.md](docs/deployment.md) has the minimum sizes, the platform notes, and how it behaves behind more than one replica.

## Try it

Pick a task you know well enough to review. For example, ask a Bot to check a hotel receipt against a travel policy in Drive. Have it show the room rate and tax separately so you can decide whether the claim meets the nightly limit. Use **Teach a Bot** to record the steps you want it to follow on the next claim.

- Open `/bot` and ask: `Open news.ycombinator.com and tell me the top story.`
- Ask the Bot to fill out <https://httpbin.org/forms/post>, then inspect `/admin/audit`.
- Open `/admin/boundaries`, add a deny rule or preset, and retry the same browser action.
- Create a Bot from `/bots`, give it a standing role, and start a channel with it.

## What it is

In Personal Edition, you start with one assistant on your computer. With the source template, Docker Compose starts the supporting services, PostgreSQL stores the workspace configuration, and you choose the model. OpenBot encrypts stored model credentials and keeps them out of logs.

The team template comes with two Bots. **General Assistant** helps with everyday work. **Knowledge** answers questions from the company documents you connect and cites its sources.

To add a Bot, open `/bots` or start from one of the [YAML examples](examples/fintech/catalog/). For example, [Meeting Follow-ups](examples/fintech/catalog/meeting-follow-ups.yaml) reads meeting notes and lists who agreed to do what. Copy its file into `examples/fintech/agents/` and restart OpenBot to try it. You grant tool access separately, so you can let a Bot read a document without giving it permission to edit it.

More at [open.bot](https://open.bot).

## Built on AG-UI

A Bot is any endpoint speaking [AG-UI](https://github.com/ag-ui-protocol/ag-ui), the open protocol for agent-to-user interaction, so OpenBot is not tied to a framework and neither are you. Agents built with LangGraph, Mastra, CrewAI, Pydantic AI, Google ADK or written by hand all arrive the same way, and the governance rides the protocol rather than the framework.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="assets/architecture-dark.svg">
  <img src="assets/architecture-light.svg" alt="You talk to the server, which sends the turn to a Bot over AG-UI. Every tool call the Bot makes comes back through the gateway, which resolves the target, decides it against your policy, records an audit row, and only then acts, or refuses and names the rule. Allowed browser and file actions reach that Bot's own computer, one container each with its own Chromium, logins and workspace, built by the supervisor. Decisions land in PostgreSQL and threads in CopilotKit Intelligence.">
</picture>

## Main surfaces

A Bot has eight things, always listed in this order: Conversations, Routines, Memory, Skills, Connectors,
Computer, Approvals and Activity. [How OpenBot works](docs/how-openbot-works.md) explains each one.
Each is set in at most three places: for one Bot on its page, for every Bot in the main menu
(Routines, Memory, Skills, Connectors) or Settings (the rest), and, in the team edition, for
everyone in Admin.

| | One Bot | Every Bot | Everyone (Admin) |
| --- | --- | --- | --- |
| Conversations | `/channel/:id`, `/bot?agent=<id>` | `/`, `/channel/new` | |
| Routines | `/bots/:id/routines` | `/routines` | `/admin/proactive` (Proactivity) |
| Memory | `/bots/:id/memory` | `/memory` | |
| Skills | `/bots/:id/skills` | `/skills` | `/admin/skills`, `/admin/learning` |
| Connectors | `/bots/:id/apps` | `/connections` | `/admin/plugins` |
| Computer | `/bots/:id/computer` | `/settings/computer` | `/admin/computers` |
| Approvals | `/bots/:id/approvals` | `/settings/approvals` | `/admin/approvals`, `/admin/boundaries`, `/admin/what-if` |
| Activity | `/bots/:id/activity` | `/settings/activity` (personal edition) | `/admin/audit` |

Beside the eight:

| Route | Purpose |
| --- | --- |
| `/bots` | Every Bot you can reach; create one, and open its page to change it. |
| `/bots/:id` | One Bot: what it waits on you for, what it is doing, and its rows in the order above. |
| `/bots/:id/setup` | The Bot's name, instructions and who it hands work to. |
| `/bots/:id/reach`, `/bots/:id/sharing` | Team edition: reach the Bot in Slack, Microsoft Teams or by text, and share it. |
| `/artifacts` | What your Bots made in conversations. |
| `/settings` | Your account and preferences. |
| `/settings/notifications` | Where updates go, your devices, and recent deliveries. |
| `/settings/vault` | Your saved logins and, in the personal edition, your keys. No Bot sees what is in it. |
| `/settings/setup` | What OpenBot has and still needs. |
| `/admin/credentials` | Admin → Vault: write-only encrypted credentials for the deployment. |
| `/admin/components` | Admin → UI components: the components Bots can display; write one at `/admin/components/new`. |
| `/admin/people`, `/admin/permissions`, `/admin/identity-providers`, `/admin/providers` | Admin → Team: who can sign in, what they may do, and which models Bots use. |

Old addresses redirect to the pages above:

| Old address | Opens |
| --- | --- |
| `/capabilities`, `/capabilities/skills`, `/settings/skills`, `/settings/learning` | `/skills` |
| `/settings/skills/new`, `/settings/skills/:slug` (personal edition) | `/skills/new`, `/skills/:slug` |
| `/capabilities/memory`, `/settings/memory` | `/memory`, which opens `/bots` in the personal edition |
| `/responsibilities` | `/routines` |
| `/agents`, `/team-bots` | `/bots` |
| `/approvals` | `/settings/approvals` |
| `/reachability` | `/settings/notifications` |
| `/group/new` | `/channel/new` |
| `/bots/:id/responsibilities` | `/bots/:id/routines` |
| `/bots/:id/access` | `/bots/:id/apps` |
| `/settings/passwords`, `/settings/credentials` | `/settings/vault` |
| `/settings/credentials/new` | `/settings/vault/new` in the personal edition, `/settings/vault` in the team edition |
| `/settings/this-computer` | `/settings/computer#this-computer` |
| `/settings/browsers` | `/settings/computer#browsers` |

## Features

- **A computer per person**: the supervisor gives each person their own container, with a folder and browser profile for each of their Bots. Tick Isolated on a Bot to give it a container of its own. Set `COMPUTER_RUNTIME=runsc` to run them under gVisor where the host supports it.
- **A shell, not just a browser**: a Bot can run a command in its workspace, install what it needs, and process a file it saved. Through the same gate as everything else, so a rule can refuse a shell outright or refuse particular commands, and the command is on the record either way. The command inherits PATH, locale, terminal and proxy variables, not the rest of the deployment's environment.
- **The gateway is the only way in**: it resolves the target from a server-held snapshot, evaluates the policy, writes the audit row, and only then calls the computer. There is no path that acts without the record existing first.
- **Cedar policy, fail closed**: rules are [Cedar](https://docs.cedarpolicy.com/) policies, checked against OpenBot's schema when they are saved, and can inspect `tool.name`, `intent`, `bot.id`, `actor.id`, `page.url`, `page.host`, `element.*`, `key`, `command`, `file.*`, `mcp.*`, `app.*`, `window.*`, `delivery`, `run.*` and `initiator.*` (what started the run, so a rule can refuse a scheduled routine what it would allow a person). Forbid is evaluated before permit, a missing policy permits nothing, and a rule that can't be evaluated refuses rather than opens. Rules written in CEL keep working, and move to Cedar once a Cedar rule decides the same.
- **Watch what it is doing**: the screen shows what a Bot is looking at, and the Activity list under it shows what it ran, read and saved in this conversation, with the output. A command line in the transcript opens to the same thing. A saved file shows its path and size, never its contents.
- **Take the wheel**: a Bot that hits a login wall or a 2FA prompt asks for help. Control is handed over in the same panel and recorded as `computer.help_requested`, `computer.control_taken` and `computer.control_released`. While a person is driving, Bot actions are refused rather than queued.
- **Secrets never enter the transcript**: the trail records that a secret was requested and how long it was, not what it said.
- **Bring your own agent**: any AG-UI endpoint is a Bot, on a framework or hand-written. Endpoints are validated with the same target checks used for browser navigation, and an auth header is stored write-only.
- **Components instead of prose**: compiled React components live in `app/src/components/gallery/`, sandboxed ones are authored in `/admin/components/new` and published with no deployment. Every call asks the server whether the component exists, is published, and is not withheld from that Bot. Data functions are granted per component.
- **Governed MCP**: Google Drive, Notion and the [public-web research providers](docs/web-research.md) Parallel, Exa and Firecrawl ship in the catalogue, and Composio brokers a few hundred more apps behind one account (Arcade can be the broker instead), each reached as the person asking. The catalogue carries only vendors this deployment stands behind, so adding one is a review of that vendor. Custom servers must pass URL checks; unknown tools and custom-server tools are treated as writes, and a catalogue tool the server advertises but does not name as a write classifies as a read. A Bot is told which connectors exist here and which it holds, so it says it has not been granted one rather than browsing to the vendor's website.
- **Skills are instructions, not capabilities**: personal skills attach only to Bots their author owns, deployment skills are admin-owned, and both are invoked with `/` in the composer. Any Bot can write one, or make you a new Bot, when you ask in a conversation, and saves it only when you approve the card; a Bot granted the shipped `skill-creator` skill also interviews you about it first.
- **Sign in with what your company already has**: Google, Microsoft, Okta or Apple from the environment, or a company's own SAML or OpenID Connect provider registered while the deployment runs and routed by email domain. Any one turns sign-in on; several may be configured at once.
- **Decide who gets in**: `/admin/people` lists everybody who has signed in, promotes and demotes them, and removes access, which ends the session they are using and stops the next sign-in. Every change is on the audit trail.
- **An audit trail you can read**: `/admin/audit` lists what was permitted, what was refused and what failed, and every refusal carries the rule that caused it.
- **Credentials encrypted at rest**: stored through `/admin/credentials`, never returned by an API, and redacted from audit events.
- **Loopback by default**: computers bind to `127.0.0.1` and require a per-container token, so nothing reaches a logged-in browser by knowing its port. The supervisor binds there too, because it holds the Docker socket and its token is a shared secret rather than a network boundary.
- **Durable threads and memory**: conversations survive restarts through CopilotKit Intelligence, and each deployment stamps the threads it owns.
- **Routines**: ask a Bot to do something on a schedule and it does, running as you, in the channel you asked in. A 15-minute floor and a cap of 20 enabled routines keep a sentence from scheduling more than a person meant, and ten failures in a row switch a routine off rather than burn model spend forever. The server fires them itself, so there is nothing else to run; see [docs/routines.md](docs/routines.md).

## Bring your own agent

Any AG-UI endpoint can be a Bot.

From `/bots`, create a Bot with:

- name and instructions, which become its role description;
- private or public visibility;
- optional AG-UI endpoint, with the framework the agent is built on when it is one New Bot lists;
- optional write-only authorization header.

The server validates agent endpoints with the same target checks used for browser navigation, at registration and again on every redirect the endpoint answers with. If no custom endpoint is set, a new Bot runs on its instructions on OpenBot's LangGraph (TypeScript) engine (`agent-langgraph-ts`). With `OPENBOT_DEFAULT_BOT_ENGINE=built-in`, it uses `MANAGED_AGENT_AG_UI_URL` when that is configured, and otherwise runs in the OpenBot server.

A private address is refused unless it is listed in `AGENT_ENDPOINT_ALLOWED_HOSTS`:

```sh
AGENT_ENDPOINT_ALLOWED_HOSTS=agents.internal,10.0.0.42:9000
```

A host on its own covers any port on that host; a host with a port pins that port. Matching is exact: no wildcards, no suffixes. An entry written as a URL, or containing `*`, stops startup and names that entry.

The list covers agent endpoints only. Browsing is unaffected, the addresses holding a deployment's own cloud credentials are refused whatever is listed, and listing an address permits registering an agent there rather than granting that agent anything.

Tenant package agents are declared in the package's own `agents.yaml`, in the directory `TENANT_PACKAGE_DIR` names (`examples/fintech` by default), or each in a file of its own under that package's `agents/` directory, as one of:

- `built-in`, with a system prompt;
- `remote-ag-ui`, with an endpoint; or
- `remote-mastra`, with a Mastra server's address.

See [docs/configuration.md](docs/configuration.md) and [docs/coworkers.md](docs/coworkers.md).

## Configuration

`.env.example` is the source template. The API server refuses to start without:

- `DATABASE_URL`
- `KEY_ENCRYPTION_KEY`
- `INTELLIGENCE_API_URL`
- `INTELLIGENCE_GATEWAY_WS_URL`
- `CPK_INTELLIGENCE_API_KEY` (or the older `INTELLIGENCE_API_KEY`)

`COPILOTKIT_LICENSE_TOKEN` is optional. With none, the server starts on the
Intelligence project key, once the Intelligence at `INTELLIGENCE_API_URL` accepts
it; managed Intelligence issues no license. With one set, it must be a valid
CopilotKit license: one that is invalid or expired stops startup with a sentence
naming the variable, and the key is not tried instead. It is also forwarded to the
runtime. The server also checks at start that Intelligence has every operation it
calls, and names the oldest Intelligence version that does when one is missing. A self-hosted Intelligence
also needs the license on its own deployment, or it refuses memory; OpenBot logs
`intelligence-entitlement-not-ready` at boot when that is missing.

Settings worth knowing:

| Variable                             | Use                                                                       |
| ------------------------------------ | ------------------------------------------------------------------------- |
| `OPENBOT_SINGLE_USER`                | Admits every request as one administrator. Required when no identity provider is configured; `.env.example` ships it on. |
| `OPENAI_BASE_URL`                    | Answers the OpenAI-shaped calls from somewhere else: a gateway, a proxy.  |
| `COPILOTKIT_OPENAI_API`              | `responses` or `chat`: the OpenAI API the built-in Bots call behind that `OPENAI_BASE_URL`. Unset, models that take tools only through the Responses API (`gpt-5.6` and later) get `responses` and the rest get `chat`. |
| `ANTHROPIC_BASE_URL`, `GOOGLE_GENERATIVE_AI_BASE_URL` | The same, for those two APIs.            |
| `COMPUTER_TOKEN`                     | Secret every Bot computer request must present. `start.sh` generates one and writes it to `.env`; there is no default. |
| `SUPERVISOR_TOKEN`                   | Secret the supervisor requires. `start.sh` generates one and writes it to `.env`; there is no default. |
| `AGENT_TOOL_TOKEN`                   | Secret a Bot presents to call a granted tool back. `start.sh` sets one. Without it no Bot may call tools. |
| `COMPUTER_SUPERVISOR_URL`            | Gives each person a computer of their own instead of one shared computer. |
| `COMPUTER_RUNTIME`                   | Set to `runsc` to run computers under gVisor, where the host has it.      |
| `COMPUTER_SANDBOX`                   | Set to `on` for Chromium's own sandbox, where the host permits it.        |
| `EMBEDDED_POSTGRES`                  | Set to `on` for a database inside the deployment container.               |
| `AGENT_COMPUTER_POLICY`              | JSON action policy. Malformed JSON stops server startup.                  |
| `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` | Lets a Bot reach this machine's own services. Local only, and refused under `NODE_ENV=production`. |
| `AGENT_ENDPOINT_ALLOWED_HOSTS`       | Private addresses an agent may be registered at, comma separated. A host, optionally with a port. |
| `TENANT_PACKAGE_DIR`                 | Directory containing tenant YAML. Defaults to `../examples/fintech`.      |
| `DEPLOYMENT_ID`                      | Names this deployment when two share one Intelligence project.            |
| `OPENBOT_SELF_HOST_BANNER`           | Set `false` to hide the bar offering CopilotKit's help self-hosting OpenBot. It never shows on an OpenBot with its own license or on a paid Intelligence plan. |
| `OPENBOT_BUG_REPORTS`                | From 1.2.14, Report a bug sends the report to CopilotKit, not to your admins. With a paid license, set `off` to turn bug reporting off for the whole install; on a trial it stays on. |
| `OPENBOT_UPDATE_CHECK`               | A released OpenBot your company runs checks GitHub once a day for a newer release, sending nothing about the install, and Admin tells its admins. Set `off` to stop it, as on an install with no internet. |

Full reference: [docs/configuration.md](docs/configuration.md).

## Services and ports

| Service                  | Port                       | Purpose                                                                                          |
| ------------------------ | -------------------------- | ------------------------------------------------------------------------------------------------ |
| `app`                    | 3010                       | React/Vite UI.                                                                                   |
| `server`                 | 3001                       | Hono API, CopilotKit runtime, auth, policy, audit, plugins, components, coworkers, and channels. |
| `agent-computer`         | 4100                       | Chromium plus `/workspace` and browser profile.                                                  |
| `agent-langgraph-agui`   | 4201 host / 4206 container | The managed Bot: the LangGraph harness the team edition's Risk Analyst runs on.                  |
| `agent-langgraph-ts`     | 4215                       | The TypeScript LangGraph engine new Bots run on. Compose runs it in every edition.               |
| `agent-harness`          | 4202 to 4217, per framework | The agent framework picked in OpenBot Desktop setup, behind the `harness` Compose profile.       |
| `supervisor`             | 4500 host / 4300 container | Creates and manages one computer per person, and one per Isolated Bot.                           |
| PostgreSQL               | none on the host           | Product data, policy, audit, credentials, grants, channels, and component metadata.              |
| `object-storage`         | none on the host           | S3-compatible store with versioning, where artifacts and their versions are kept.                |
| CopilotKit Intelligence  | external                   | Durable threads and memory.                                                                      |

The server gateway is the product/API path for Bot browser and file tool calls.
It resolves the target, evaluates policy, writes an audit row, and then calls
`agent-computer`. The computer also exposes lower-level token-protected service
endpoints; keep them private and do not use them to bypass the gateway.

More detail: [docs/architecture.md](docs/architecture.md).

## API

Every OpenBot client uses one API, and its spec is in this repository under [`api/`](api/README.md):

- **REST**, in OpenAPI 3.1: [`api/openapi.yaml`](api/openapi.yaml), bundled from one file per area in `api/openapi/`. Every resource is under `/api/v2/organizations/{organizationId}/`, where `organizationId` is an organization's id or its slug, except the few that are the signed-in person's own, under `/api/v2/people/me/`. `default` is the first organization, the one that holds everything from before organizations, so its Bots are at `/api/v2/organizations/default/bots`. An OpenBot holds more than one when `OPENBOT_ORGANIZATION_AUTHORITY` is `intelligence-platform` or `ops`, and a caller who isn't a member of the organization an address names gets the same not found as one that doesn't exist.
- **Live channels**, on WebSockets, in AsyncAPI 3.1: [`api/asyncapi.yaml`](api/asyncapi.yaml). A Bot's run as it streams, what changed in your conversations, a Bot's screen and its terminal.

The conventions are the same everywhere. An error is a problem detail (`application/problem+json`, RFC 9457). A list pages with `cursor` and `limit`. Every write takes an `Idempotency-Key` header, and repeating a request with the same key within 24 hours does it once. The web app signs in with its session cookie; anything else sends `Authorization: Bearer` with an API key, which acts as the person who made it, or with an access token from OAuth 2.1 with PKCE. Both work on `/api/v2` only.

A client is given one address, OpenBot's. An Intelligence that runs beside OpenBot is reached there too: on a laptop OpenBot's server carries the Intelligence gateway's socket on its own port, and on a cluster the Ingress or HTTPRoute sends that socket's path straight to Intelligence and everything else to OpenBot. Run from a source checkout, the app keeps the gateway's own port unless `OPENBOT_PUBLIC_URL` is set. [Configuration](docs/configuration.md#required-api-server-variables) has the settings.

The web app's client is generated from the spec (`bun run api:generate`, into `app/src/lib/api/generated`), and CI fails a pull request whose spec breaks an existing client. Every client is on the API now. The earlier `/api/...` addresses are retired, except those that stay outside it for a named reason, such as sign-in, the CopilotKit runtime, machine callbacks, webhooks and health checks, which [`api/client-boundary.allow.ts`](api/client-boundary.allow.ts) lists in `STAYS`. A script should call only `/api/v2`.

## Sign in

`.env.example` ships `OPENBOT_SINGLE_USER=true`, which is one administrator and no sign-in: how a
fresh clone reaches the product without registering an OAuth client first. Delete that line and
configure **any one** of Google, Microsoft, Okta or Apple before anybody else can reach the deployment.
With neither, it refuses to start rather than admitting everybody as an administrator. Configure
more than one provider and the sign-in screen offers each of them.

These four are needed whichever you pick:

```sh
BETTER_AUTH_URL=http://localhost:3001        # where OAuth callbacks come back to
BETTER_AUTH_SECRET=                          # openssl rand -base64 32
TRUSTED_ORIGINS=http://localhost:3010        # where the app is served from
INITIAL_ADMIN_EMAILS=you@example.com         # comma separated
```

Then the provider. Register the redirect URI shown beside it.

```sh
# Google — http://localhost:3001/api/auth/callback/google
GOOGLE_OAUTH_CLIENT_ID=
GOOGLE_OAUTH_CLIENT_SECRET=

# Microsoft — http://localhost:3001/api/auth/callback/microsoft
MICROSOFT_OAUTH_CLIENT_ID=
MICROSOFT_OAUTH_CLIENT_SECRET=
MICROSOFT_OAUTH_TENANT_ID=common             # your directory GUID for staff only

# Okta — http://localhost:3001/api/auth/callback/okta
OKTA_OAUTH_CLIENT_ID=
OKTA_OAUTH_CLIENT_SECRET=
OKTA_OAUTH_ISSUER=https://example.okta.com/oauth2/default

# Apple: https://<your domain>/api/auth/callback/apple (HTTPS on a real domain only)
APPLE_OAUTH_CLIENT_ID=                       # your Services ID
APPLE_OAUTH_TEAM_ID=
APPLE_OAUTH_KEY_ID=
APPLE_OAUTH_PRIVATE_KEY=                     # the .p8 key's contents
```

Restart. Accounts, sessions and roles are stored in the same PostgreSQL database as everything else.

A company's own SAML or OpenID Connect provider is registered while the deployment runs, under
Admin → Identity providers, and routed by email domain. An OIDC registration needs every host in the
provider's discovery document listed in `TRUSTED_ORIGINS`, not only the issuer.

- `INITIAL_ADMIN_EMAILS` is required, because it is what grants the first administrator. After that
  `/admin/people` can promote others, but an address named here stays an administrator and cannot be
  demoted or removed from that screen. It is re-read on every sign-in, so editing it takes effect
  the next time that person signs in.
- `MICROSOFT_OAUTH_TENANT_ID` defaults to `common`, which admits personal Microsoft accounts as well
  as work ones. On a multi-tenant app registration Entra may send no `email` claim at all, so
  OpenBot falls back to `upn` and then `preferred_username`. If none of the three arrives the
  sign-in is refused and the reason is logged: add `email` as an optional claim, or use your
  directory GUID here.
- **Apple** accepts only HTTPS on a real domain, never `localhost`, and has no client secret to
  copy: the server makes it from the `.p8` key. Register the address OpenBot's mail comes from with
  Apple, or mail to people who hid their address bounces. [Sign in with
  Apple](docs/configuration.md#sign-in-with-apple) has the steps.
- A half-configured provider is refused at start-up rather than at somebody's first attempt to sign
  in: a client id with no secret, a `BETTER_AUTH_SECRET` shorter than 32 characters, or an Okta issuer with no
  credentials behind it.
- **SAML and OIDC** are registered while the deployment runs rather than configured here. Sign in as
  an administrator and go to Admin → Identity providers with the metadata your identity team gave
  you. People then sign in by typing their email address, and the domain decides which provider
  they are sent to.
- **Put TLS in front of any deployment.** A page served over plain `http://` on anything but
  localhost is not a secure context, and sign-in cookies want `Secure`.

### Organization sign-in through another OpenBot

A team deployment can leave sign-in to another OpenBot, the authority, configured with the Google,
Microsoft or Okta settings above (your Kubernetes OpenBot can serve this role). Set
`OPENBOT_ORGANIZATION_AUTH_URL=https://openbot.company.example` to the authority's origin. Use an
HTTPS origin; HTTP is accepted only on loopback for local tests. Provider client secrets stay on
that authority. The authority verifies the person and their current role; organization mode never
substitutes `dev@openbot.local`, and it decides sign-in ahead of `OPENBOT_SINGLE_USER`.

This optional URL is separate from `INTELLIGENCE_API_URL`, `INTELLIGENCE_GATEWAY_WS_URL` and
`CPK_INTELLIGENCE_API_KEY`. Each deployment keeps its own Intelligence project credential.

OpenBot Desktop does not offer organization sign-in. It installs the personal edition, which
refuses `OPENBOT_ORGANIZATION_AUTH_URL`, and removes that setting from its `.env` on every Start.

## Keeping it to your machine

- `agent-computer` drives a browser holding real logins. `docker-compose.yml` binds it to loopback; leave it there.
- Store credentials through `/admin/credentials`, which encrypts them. Do not put credential values in tenant YAML or in committed files.
- `AGENT_COMPUTER_ALLOW_PRIVATE_HOSTS` lets a Bot reach services on this machine. It ships commented out in `.env.example`, is for a laptop only, and a deployment running with `NODE_ENV=production` refuses to start while it is set.
- To reach an agent on your own network from a deployment, list its address in `AGENT_ENDPOINT_ALLOWED_HOSTS` instead. That permits the one address, where the switch above permits the network.

## Development

```sh
bun run format:check
bun run lint
bun run typecheck
bun run test
bun run build
```

After changing the API spec under `api/openapi/`, bundle it and regenerate the app's client, and commit both ([api/README.md](api/README.md)):

```sh
bun run api:generate
```

Use `bash scripts/start.sh` for the whole stack and `bash scripts/stop.sh` to take it down. Use `bun run dev` only when you want the app on its own, against a server that is already running. The database schema and its migrations come with the server image, which applies them as it starts.

## Project status

[![CI](https://github.com/CopilotKit/openbot/actions/workflows/ci.yml/badge.svg)](https://github.com/CopilotKit/openbot/actions/workflows/ci.yml)
[![security](https://github.com/CopilotKit/openbot/actions/workflows/security_zizmor.yml/badge.svg)](https://github.com/CopilotKit/openbot/actions/workflows/security_zizmor.yml)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](./LICENSE)
[![Latest OpenBot release](https://img.shields.io/github/v/release/CopilotKit/OpenBot?label=release&color=blue)](https://github.com/CopilotKit/OpenBot/releases/latest)

## Documentation

- [open.bot](https://open.bot)
- [docs/how-openbot-works.md](docs/how-openbot-works.md): a Bot's eight things, and where you set each one
- [docs/README.md](docs/README.md)
- [docs/architecture.md](docs/architecture.md)
- [docs/configuration.md](docs/configuration.md)
- [docs/personal-edition.md](docs/personal-edition.md): OpenBot for one person, with no sign-in and no Admin
- [docs/development.md](docs/development.md)
- [api/README.md](api/README.md): the API's spec, and how to change it
- [docs/coworkers.md](docs/coworkers.md)
- [docs/routines.md](docs/routines.md)
- [docs/automatic-learning.md](docs/automatic-learning.md)
- [docs/deployment.md](docs/deployment.md)
- The Helm charts, `openbot` and `openbot-bundle`, published with each release: `helm show readme` on either is its Helm guide
- [docs/managed-upgrades.md](docs/managed-upgrades.md): CopilotKit management on Kubernetes, what it sends, how to turn it off, and managed upgrades
- [docs/TELEMETRY.md](docs/TELEMETRY.md): what OpenBot sends, and how to turn it off
- [docs/releasing.md](docs/releasing.md)
- [docs/web-research.md](docs/web-research.md): public-web search and extraction through Parallel, Exa or Firecrawl

## Contributing

- Open an issue or coordinate before starting substantial work.
- Keep changes focused and update docs when setup, configuration, architecture, or user behavior changes.
- Keep secrets, service-account JSON, customer data, and local transcripts out of the repository.
- Run the checks in [Development](#development) before opening a pull request.

## License

The OpenBot application source is [MIT-licensed](./LICENSE) © CopilotKit. CopilotKit Intelligence is separately licensed. OpenBot for Business includes Intelligence for use with OpenBot. See [plans and pricing](https://open.bot/pricing).
