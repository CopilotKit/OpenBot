# Personal edition

`OPENBOT_EDITION=personal` runs OpenBot for one person on their own machine: nobody signs in, there
is one computer, and the deployment starts with a single Bot, the Personal Assistant. Unset, or
`team`, is OpenBot as an organization runs it, unchanged.

## Set it up

```sh
bash scripts/use-personal-edition.sh
```

That writes the settings in `.env.personal.example` into `.env` (starting from `.env.example` when
there is no `.env`), replacing any line for the same key. Then fill in `OPENAI_API_KEY` (or the key
for your `BOT_PROVIDER`) and the Platform settings, and start it:

```sh
bash scripts/start.sh
```

`start.sh` reads the edition from `.env`: it starts the one shared computer and the TypeScript
LangGraph engine new Bots run on, but not the LangGraph Bot container the team edition starts,
because the Personal Assistant runs inside the server on the model in
[`examples/personal/model.yaml`](../examples/personal/model.yaml).

Your own browser, the one **Teach a Bot** records in, runs on that one computer and shows in the
page, as in OpenBot Desktop (see [OpenBot Desktop](#openbot-desktop)). The server
and the computer run from the published OpenBot images; the app runs from the checkout.

## OpenBot Desktop

OpenBot Desktop installs the personal edition: it writes `OPENBOT_EDITION=personal` and the settings
below into its deployment's `.env` on every Start (`desktop/src-tauri/src/env.rs`). It runs
PostgreSQL, the one computer and the server, and no supervisor and no bundled Bot
containers.

The server's container is given the supervisor by name in `docker-compose.yml` unless
`COMPUTER_SUPERVISOR_CONTAINER_URL` is set, so the desktop sets it empty as well as
`COMPUTER_SUPERVISOR_URL`.

A new installation starts with one Bot, the Personal Assistant. When a Bot was picked during setup,
the Personal Assistant runs on what was picked: it takes the `picked-harness` row's id and
connection, and the Personal Assistant's instructions, skills and conversation, and its subtitle
says what runs it ("Everyday life. Powered by LangChain.", which its profile shows as "Everyday life
agent. (powered by a LangChain agent; you can bring your own agent from any stack.)"). With nothing
picked, as
`start.sh` leaves it, `PICKED_HARNESS_URL` is empty, the `picked-harness` row in
[`examples/personal/agents.yaml`](../examples/personal/agents.yaml) is dropped, and the Personal
Assistant runs inside the server ("Everyday life. Powered by OpenBot."). Either way it is an
ordinary Bot: its name, subtitle and instructions can be changed on its Setup page. On OpenBot
Desktop, after a change of AI provider, Start moves it to the new framework, renamed or not, and
rewrites the "Powered by" part of its subtitle, keeping any words around it. A connection the person
set on the Setup page is left alone.

The starter is seeded once, into a new installation only. An existing installation keeps the Bots it has: where the Personal
Assistant and the picked Bot are two Bots, they stay two, and neither is rewritten from the package
on Start. Only the picked Bot's connection still follows the installer.

**Teach a Bot** shows your browser inside the OpenBot window, as hosted OpenBot does: its tabs, its
address bar and the live page, with the Recorder already in it and Record and Stop in OpenBot. It
runs on the one computer, beside your Bots (see [Teach a Bot](#teach-a-bot) below); no separate
Chrome window opens. Narration comes from the OpenBot window, as on hosted OpenBot. The window's web
view has no speech recognition that stays on your computer, so the desktop app does it instead: Apple's
Speech framework with on-device recognition required on macOS, the in-process SAPI recognizer on
Windows. Your voice never leaves the machine; where neither can recognize your language, narration is
off. macOS asks once for speech recognition and the microphone. The desktop runs
no browser of its own on your machine, and writes no `OPENBOT_BROWSER_URL`; Start takes out one an
earlier version wrote.

The Recorder reaches OpenBot only at an https address or at this machine's loopback, so the browser
in the computer's container is handed `http://127.0.0.1:<port>`, which in there is the container.
The desktop writes `COMPUTER_LOOPBACK_RELAYS` (`<port>=<host>:<port>`, comma-separated): the app's
and the server's ports to the server's container, and a local Platform gateway's port to
`host.docker.internal`. The computer listens on those ports at its own loopback and passes each
connection on. Unset, it relays nothing.

A Bot's computer can reach services on your computer that listen locally without a password. It
reaches your computer as `host.docker.internal`, in the Self-Contained setup as with Docker or
Podman. Through that name, Self-Contained refuses every port OpenBot itself listens on (its server,
the engine, the Platform, the database, the computers' own ports, and any of these left running by
an earlier start), except the app's port, which the computer's browser opens as in the other setups.
A service of yours that runs under another account of the computer (for example a database with a
user of its own) is not reachable that way.

An installation from an earlier OpenBot Desktop, which ran the team edition, becomes the personal
edition on its next Start. Its Bots and conversations stay in the database. The team edition's
settings stored there are not read (see [What is fixed](#what-is-fixed)). The package keeps the
`openbot` tenant id so the picked Bot retains its package ownership across that switch. It was
`personal` up to v0.3.1, and lists that as a former id, so a personal edition set up with
`start.sh` then keeps its Bots, conversations and deployment name. Stop still stops each
computer the supervisor made for a Bot.

Its Bots' files and browser logins come along. The supervisor gave the person a computer of their
own, whose volumes keep each Bot's files in `computers/<bot>` and its browser profile in `<bot>`; the
one computer keeps them in `computers/<person>~<bot>` and `<person>~<bot>`. Start copies each Bot's
files and profile from the old volumes into the new places, with their owners and modes, once
(recorded in `.openbot-carried-over/` in each new volume), in a short-lived container from the
computer's own image (`stack::carry_over_person_computers`). Nothing already there is replaced: a
Bot's files are merged into its folder, and a profile the one computer already has for that Bot is
kept whole, as the supervisor's own carry-over does. The old volumes are left as they were.

## What the server requires

The server refuses to start in the personal edition unless all of these hold, and says which
variable to change:

| Requirement | Why |
| --- | --- |
| `OPENBOT_SINGLE_USER=true` | Nobody signs in. Single-user mode is still refused on a public address. |
| No `GOOGLE_OAUTH_*`, `MICROSOFT_OAUTH_*`, `OKTA_OAUTH_*`, `APPLE_OAUTH_*` or `OPENBOT_ORGANIZATION_AUTH_URL` | There is no sign-in to configure. |
| No `OPENBOT_PERSONAL_AI` | There is one person, whose AI is already their own. |
| `AGENT_COMPUTER_URL` set, and no `COMPUTER_SUPERVISOR_URL` or `COMPUTER_SANDBOX_NAMESPACE` | One computer, shared by every Bot. |

## What is fixed

Settings an admin changes in the team edition are fixed here. Admin shows each one where the team
edition sets it, and says it applies when OpenBot runs for a team (see [Admin](#admin)). Values left
in the database by a team deployment are not read: capability switches, enterprise settings, network policies, team approval
settings and team rules, and a paused Automatic Learning. Every Bot takes part in Automatic
Learning: a Bot those settings left out is taken back in at the next start, or its first run.

| | Personal edition |
| --- | --- |
| Use Bots, cloud browser, network and computer, local computer access (folders, in OpenBot Desktop), custom rules, password manager, connectors a Bot uses as you, proactivity | On |
| Slack and Teams, Team Bots, Isolated Bots | Off |
| Ask before | Risky changes for anybody who has not chosen Every change. Paying, and deleting, sending, sharing or posting in your connectors and on websites, ask anyway, as does every edit or command in a folder on this computer. A Bot's own computer is its scratch space. See [Approvals](approvals.md) |
| Stop idle computers | Never: there is one |
| Looks per person per day | 24 for each Bot that looks, and 24 more for Run now, as in the team edition. A Chief of Staff's round counts once. |
| SSO, action recording, model and MCP allowlists, skill sharing | Off |

The password manager uses a saved login only after the person picks it in the private sign-in
form, and taking over the browser is always offered.

### Folders on this computer

In OpenBot Desktop, Settings → Computer → **Folders on this computer** lets a Bot use folders on
your own machine. Every safeguard the team edition has applies here too:

- You pick each folder in the desktop's own folder picker (**Choose folder** on the Bot's row). A
  Bot sees only the folders picked for it.
- A folder is read-only. Before a Bot changes a file or runs a command in it, the desktop app asks
  you in a dialog of its own. Set **Commands on your computer** in Settings → Approvals to Never to
  refuse every command.
- Every folder chosen, every file read or changed and every command is in Activity.
- Access ends when OpenBot stops, when the desktop app goes offline, or when you press **Revoke** or
  **Stop folder access**. Nothing is remembered across a restart.
- A Bot can't give itself a folder, on purpose, so asked to, it says so and points you at **Choose
  folder**. It can take one back or stop folder access when you ask, after you allow it on a card.
  An OpenBot that runs on a server (OpenBot Cloud, or your company's) can't reach folders on your
  computer at all, even from OpenBot Desktop, and a Bot there says that too.

Only the desktop can open a folder. It hands the server a token minted on every Start
(`OPENBOT_DESKTOP_HOST_TOKEN`), and its folder worker answers the server with it. A personal edition
started with `scripts/start.sh` has no such token, so the section says it needs OpenBot Desktop and
offers no picker, and the server refuses a folder request at once (`409`) rather than waiting for a
desktop that will never answer. See `desktop/src-tauri/src/desktop_host_access.rs`.

### Teach a Bot

You can also teach a Bot a task in its own browser: take control of it and press **Record** at the end of its address bar. The recording goes to your
own Learning space. The team edition refuses Record on a computer its Bots share, because another
Bot's shell could read the Recorder's connection there. Here every Bot on the one computer is yours,
so `scripts/start.sh` and the desktop start it as yours (`COMPUTER_PERSON_ID`) and the server allows
Record.

For the same reason your own browser (**Teach a Bot**) may run on that computer here, where the team
edition refuses it: the one computer is told the edition (`OPENBOT_EDITION`, beside
`COMPUTER_PERSON_ID`), and the server and the computer both allow it only in the personal edition. Its
profile sits beside your Bots' profiles, which already hold the sites you signed in to for them.
Where `OPENBOT_BROWSER_URL` is set, which neither `scripts/start.sh` nor the desktop does, your
browser runs there instead.

## What the app shows

The main menu is **Bots**, **Routines**, **Skills**, **Artifacts** and **Connectors**. Under your name are
**OpenBot for Business** and **Settings**, and Admin is reached from Settings, by the **Admin** side
of the switch at the top of its sidebar. Each of the eight things a Bot has is set in two
places, for one Bot on its page and for every Bot in the main menu or Settings. See
[How OpenBot works](how-openbot-works.md).

**Connectors** (`/connections`) is every way a Bot signs in to something, because adding a connector and
connecting your account are the same decision when one person makes both:

- In **Plugins → Connectors**, the search filters the current view. **Your connectors** lists every connector you
  added, connected or not (**Not connected** with **Connect** until you sign in), and your GitHub account. **Browse connectors**
  lists the connectors you haven't added: **Connect** adds the connector and goes straight
  to signing in (a connector with no account is just turned on), and **Set up** opens the page of a connector
  that needs a key or an OAuth client typed first. In the **Add connector** menu, **Add custom MCP connector** adds a
  server by its address. It is under **Your connectors** from then on, whatever its state: **Connect** until you sign in to
  it, **Needs attention** if it couldn't be reached ([MCP servers added by URL](plugins/mcp-by-url.md#where-it-shows-up)).
  It asks nothing about who the server is for, since you are the only person. Its page has a
  **Delete** button in place of an on and off switch, which asks first; to use the server again
  after deleting it, add it again ([Deleting it](plugins/mcp-by-url.md#deleting-it)).
  Routines is not listed: it is on for every Bot and has its own page in the main menu.
- Connecting a connector gives **every Bot every tool** it lists, including the ones that change things.
  Ordinary changes just happen. Deleting, sending, sharing, posting and paying ask first in the
  conversation, where you can allow each once, for the conversation, or always. Turn on **Ask before
  making changes** in Settings → Approvals to be asked about every change. See
  [Approvals](approvals.md). A connector can't be taken from one Bot; turning it off takes it from all of
  them.
- A connected tile opens `/connections/<connector>`: its tools, your account, and turning it off.
- **Vault**, below the grid, opens Settings → Vault, where your saved website logins and API keys
  are.
- **Routines is always on**, here as in the team edition: every Bot has all of its tools, and it
  can't be turned off. See [Routines](routines.md).
- **Web search is on from the start**, and runs in the background, out of the list. See
  [Web search is on from the start](#web-search-is-on-from-the-start).

**In a conversation**, when a Bot needs a connector that isn't connected, it shows a card. For a connector
you sign in to, **Connect** turns the connector on and opens its sign-in in a new tab, and the
conversation carries on once it is connected. A connector with nothing to sign in to, or whose sign-in
isn't known until it is on, shows **Turn on**, and one that takes a key shows **Set up**, which
opens its page under Connectors. The Bot is told which button the card shows, so it names that one.

**Bots** lists your Bots and, under **What your Bots learn**, a link to Skills. A Bot's own page
shows what it is working on and what waits for you, with its Activity beside them, then its settings
in this order: **Routines** (its routines, goals and proactive checks in one list), **Skills**, **Connectors**,
**Computer** (its folders and its browser), **Approvals** and **Setup** (its name, instructions and
who it hands work to). There is no Memory row, because the personal edition does not offer memory
yet.

The main menu has **Bots**, **Routines**, **Skills**, **Artifacts** and **Connectors**. **Teach a Bot**
opens from the Skills page. **Settings** is in three
groups: **You** (General, Notifications, Vault, Usage where the server counts tokens, and API keys),
**Every Bot** (AI providers, Computer, Approvals and Activity) and **OpenBot** (Setup and the
Components gallery).
Settings → Computer is the computer your Bots share with its Reset, the folders on this computer
they may read, what OpenBot runs here (inside OpenBot Desktop), and the browsers signed in to the
Recorder. Activity is the trail of everything your Bots did. Beside Settings, **OpenBot for Business**
opens a list of what the team edition adds. An old `/settings/plugins/...`, `/capabilities/...`,
`/settings/skills/...` or `/settings/learning` address opens the same page where it is now. There is no Sharing, Visibility, Isolated, or Reaching you, which are
all about other people, other computers or Slack and Teams.

**Skills** lists **Your skills**: the skills you wrote and the skills learned from your
recordings and conversations, each marked with where it came from, and a row opens one. The skills
OpenBot learns wait for your review under **Proposed skills**, where you approve or reject
them yourself, and **Learn from saved recordings** and **Learn from finished conversations** start
a run on demand. A skill from your recordings reaches every Bot. A skill from
conversations reaches the Bots that share its Learning container, which is every Bot unless one
has a container of its own. There is no one to share with, so **Ask to share** is not offered here.

**Approve new skills automatically** is on from the start, so you don't have to review each one. It
approves what OpenBot proposes from your recordings and conversations. It runs when Skills opens,
every 15 minutes, and when you switch it on. Turn it off on Skills to review each skill
yourself. Turning it off keeps the skills already published: remove one under **Your skills**. The
switch shows the change only once it is saved, and says so when it couldn't be. On OpenBot
Desktop, the Platform approves and publishes by your choice itself, and turning the switch back on
doesn't approve what was learned while it was off. **Your recordings** on Teach a Bot lists what you have recorded, which needs the Platform
0.16 with recordings switched on. Recordings can't be deleted from OpenBot.

### Admin

Admin is in every edition. Here you are its admin: single-user mode signs you in as one. Every Admin
page opens at its own address. Skills, Connectors, and the Vault, Computer and Activity pages under
Settings stay where they are, so some pages can be reached both ways.

A page or section that sets something only a team has keeps its place, and says "This applies when
OpenBot runs for a team." with a button that opens OpenBot for Business. It offers no control,
because the server reads no value saved for it here:

| Admin page | In the personal edition |
| --- | --- |
| Proactivity | How proactivity went shows. The admin's proactivity switch and daily limit are for a team. Your own proactivity switch is in your Chief of Staff's settings and works here. |
| Automatic learning | For a team. You review what OpenBot learns on **Skills**. |
| Connectors | Works. The MCP server allowlist is for a team. |
| Computers | Works. Idle computers and Network are for a team. |
| Approvals, with Describe team rules and Guidance for auto-review | For a team. Your own approvals are in Settings → Approvals. |
| Activity | Works. Recording and export is for a team. |
| People, Permissions (with Describe who can do what) and Identity providers | For a team. |
| Overview, Skills, UI components, Playground, Boundaries, What would happen, Vault, AI providers | Work as in the team edition. |

The server answers `404` for the API behind the team-only screens: people, identity providers,
enterprise controls (except a person's own permissions, which any page may ask), the admin learning
and proactivity settings, and SCIM and SSO registration. Admin reads two of them to show your own
Bots: which models they ran on (`GET /api/v2/organizations/{organizationId}/model-usage`) and how
their proactivity went (`GET /api/v2/organizations/{organizationId}/check-in-usage`).

## Web search is on from the start

The first time the server starts, it turns on the free web search that needs no key, **Parallel
Search**, **Exa Search** and **Firecrawl**, so every Bot can search the web and read pages with
nothing set up. Every Bot gets their search and fetch tools, including Bots made later. Here they
run in the background: they are kept out of Connectors, a Bot's connectors and every other list, and still
work. The team edition turns on the same three, and lists them in Admin → Connectors.

What a Bot searches for goes to the provider it uses: the search queries and the addresses of the
pages it asks to read, and, for Parallel, a session identifier for the conversation. Full
conversations are not sent. See [Public-web research](web-research.md#choice-and-controls).

Each is turned on once: the server writes down that it turned it on (`personal_default_apps` in
`enterprise_settings`) and never does it again, so one removed stays off. Starting offline doesn't
stop the server. A connector is turned on without its tools, and the server asks for them again in the
background, and on every start, until the provider answers, so nobody has to press Refresh.
