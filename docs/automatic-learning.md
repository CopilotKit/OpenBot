# Automatic learning

Open **Admin → Automatic learning** to choose which Bots contribute completed conversations to a CopilotKit Intelligence Learning container and receive its published skills. Learning is there only where the deployment's license includes it and, where the deployment names the organizations that have it (`OPENBOT_LEARNING_ORGANIZATION_IDS`), only for those. In the self-hosted bundle automatic learning is off by default; a saved off setting is preserved. Collection and delivery require an existing, assigned container. OpenBot still starts and chats without one.

Out of the box, OpenBot assigns that container itself: when nothing is saved in Admin and no container is named in the environment, the server makes its Intelligence project's `openbot` container the default as soon as that container exists. See [Automatic assignment](#automatic-assignment).

OpenBot Desktop runs a local Intelligence of its own and names no container in `.env`, so the server creates and assigns that Intelligence's `openbot` container itself (see [Automatic assignment](#automatic-assignment)). An installation an earlier Desktop set up against managed or self-hosted Intelligence is not reopened against it. The local Learning agent thinks with the person's own model: their OpenAI or Anthropic key, or, for a Claude or ChatGPT plan, the OpenBot server's Learning endpoint, which answers each call on that plan and accepts only a secret Desktop mints once per installation. With any other model sign-in Learning has no model, and Teach a Bot says so once a recording is saved. Learning never gets a model through CopilotKit.

For a fresh managed clone, copy `.env.example` to `.env`, then run from the OpenBot root:

```sh
bun install
npx --yes copilotkit@latest login
npx --yes copilotkit@latest project select
bun --no-env-file scripts/setup-learning.ts
```

The helper provisions a key for the selected project, creates or reuses its `openbot` container, and verifies the response before writing `INTELLIGENCE_API_KEY` and `CPK_INTELLIGENCE_LEARNING_CONTAINER_ID`. It preserves custom targets and never replaces an existing OpenBot runtime key: with one already set, it only makes sure `openbot` exists in that key's project (see below).

On macOS, use the non-interactive startup check or perform interactive setup on a supported operator machine.

For fresh self-hosted setup, set `INTELLIGENCE_API_URL` to the deployment's HTTPS API origin and run `bun --no-env-file scripts/setup-learning.ts` after `bun install`; skip the managed CLI commands. Install Google Chrome or Microsoft Edge first. The helper opens an isolated browser for your deployment's sign-in, lists your accessible projects, and creates or reuses `openbot` before minting a key for the chosen project. It keeps sign-in cookies only in that temporary browser and closes it on completion, cancellation, or timeout. HTTP is supported only for loopback development. Run this operator setup on a computer whose browser can reach Intelligence, including when preparing a remote web or Helm deployment; transfer the generated runtime key using your normal secret management and set the container ID to `openbot`.

A current Intelligence lets a runtime key create a container in its own project (`POST /api/v1/learning/containers`), and OpenBot does that first, for `openbot` and for each person's own space; the Intelligence the `openbot-bundle` Helm chart installs also creates `openbot` at install. Intelligence 0.15.1 and earlier serve container creation only to a person's session or CopilotKit CLI login. For a deployment on one of those that already has a key, `bun --no-env-file scripts/setup-learning.ts` asks that key whether its project has `openbot`. If it does not, the helper creates it with your credential: on managed Intelligence through the CLI, but only after confirming, before anything is created, that the CLI login's organization and project are the key's (the organization by name, since the CLI reports no slug, and the project by slug and name, and the selected one when one is selected); on self-hosted Intelligence through the same browser sign-in as fresh setup, without minting a new key. Either way the key itself must then see the container, or nothing counts. The helper writes nothing to `.env`; the server assigns the container on its own. `scripts/start.sh` runs the same check with `--non-interactive` on every start, so a checkout with a CLI login gets the container without anybody running the helper. That mode never opens a browser, prompts, or provisions a key, and it never stops OpenBot starting.

Custom container assignments, and deployments that cannot run the helper, use authenticated Intelligence administration and these manual steps:

1. In the same Intelligence project used by OpenBot, create a Learning container. Its stable ID contains 1–64 lowercase letters, digits, and single hyphens (for example, `support-learning`).
2. In OpenBot, enter the default container ID and re-enable Learning if previously paused. Leave the default empty to opt in only particular Bots. Each Bot can inherit the default, use another container, or be excluded. Save the settings.
3. Start **new threads** and complete relevant workflows. Chat, channels, scheduled routines, and handoffs use the same server-side settings. An existing thread keeps the first container assignment (including an unassigned first run); changing a Bot mapping does not move or backfill its earlier evidence.
4. Intelligence collects evidence, runs analysis, and proposes skills. Review them under **Proposed skills** on the Learning page: each one shows its SKILL.md, why it was proposed, and the conversations and recordings it was learned from, with **Approve and publish** and **Reject**. **Learn now** starts an analysis at any time. Where Intelligence has a dashboard, **Manage Learning in the backend dashboard** and **Review skill candidates** open it as well. In the team edition, neither a scheduled analysis nor enabling Learning approves a skill by itself; the personal edition's **Approve new skills automatically** does (see Reviewing learned skills).
5. Enable skill delivery for that container in Intelligence and start another Bot invocation. Published guidance is loaded into the Bot's governed run. An exact revision pin keeps a specific published revision; leaving it empty follows new publications after the refresh window. A loaded snapshot alone does not prove the model used a skill: inspect its skill tool calls too.

For live voice calls with a Learning-enabled Bot, substantive answers, explanations, recommendations, research, and actions are delegated through the existing `ask_agent` channel run. That selected Bot's AG-UI run and Rich Threads provide the Learning evidence and published guidance. Brief spoken acknowledgments, clarification, and reading or summarizing its returned answer remain audio and are not evidence. The voice session reads participation when it starts: restart the call after changing Learning settings. Neither the skill snapshot nor the Intelligence project key is sent to the realtime voice provider.

Pausing OpenBot Learning preserves its mappings and thread assignments. It stops new OpenBot assignments and delivery. Previously bound threads remain in their Intelligence containers; pause analysis in Intelligence to stop learning from those containers. Delivery uses the current per-Bot policy on fresh invocations. Intelligence's existing evidence, scheduled analysis, publication, and separate delivery controls remain managed there.

## Automatic assignment

With no container assigned, the server asks Intelligence, using its runtime key, whether the project has a container with ID `openbot`. If it does, the server saves it as the default, exactly as an administrator saving it in Admin would, and records a `configuration.changed` audit row initiated by the deployment. It asks at start, every ten minutes, and when a turn or the Admin page reads Learning settings, at most once a minute. A container created later is picked up without a restart.

- It never overrides a choice. Any saved Admin setting, including off or an empty default, means there is nothing to do, and so does `CPK_INTELLIGENCE_LEARNING_CONTAINER_ID`, once Intelligence confirms it has that container. One it does not have (a name left over from a setup against another Intelligence, say) is logged once as `configured_absent`, with the variable and its value, and ignored: the server assigns `openbot` as though nothing was named, rather than fail every new thread. A saved default container it does not have (one saved against hosted Intelligence before OpenBot Desktop switched to its own, say) is logged once as `saved_absent`, naming it, and ignored on this Intelligence the same way: the server uses `openbot` in its place, and Admin shows `openbot`. The saved choice is kept rather than cleared, so pointing the server back at the Intelligence it was chosen on uses it again. Saving another container in Admin replaces it.
- It creates the container with the runtime key where Intelligence allows it, and otherwise only with a credential that can. See [Creating the container](#creating-the-container).
- It is safe on many replicas. The save only succeeds where nothing was ever saved, so one replica wins and writes the audit row.
- It never blocks startup or a turn. A missing container, a plan without Learning, or an unreachable Intelligence is logged once as a `learning-auto-assign` line and tried again later. The Admin page says which one applies.
- `OPENBOT_LEARNING_AUTO_ASSIGN=false` (Helm: `config.learning.autoAssign: false`) turns it off.

## Creating the container

A current Intelligence lets a project's runtime key create a container in its own project (`POST /api/v1/learning/containers`), and OpenBot tries that first. Intelligence 0.15.1 and earlier create Learning containers (`POST /api/learning/projects/:projectId/containers`) for three callers only: a person's browser session, a CopilotKit CLI login, and a service token, which counts only on a CopilotKit local evaluation install; a runtime key is none of them. So OpenBot creates `openbot` with the runtime key where that works, otherwise wherever it holds one of those credentials, proves the result with the runtime key (a container the key cannot see is in another project and is reported, never assigned), and otherwise says exactly what to run:

| Where | Credential | What happens |
| --- | --- | --- |
| `bash scripts/start.sh` | Your CLI login (`npx --yes copilotkit@latest login`) | Every start runs `scripts/setup-learning.ts --non-interactive`. With no project selected in the checkout, it lists the projects your login can see and uses the runtime key's, from a scratch directory, so nothing in the checkout is selected or rewritten. With no login on the machine it does not download the CLI. |
| `bun --no-env-file scripts/setup-learning.ts` | CLI login (managed) or browser sign-in (self-hosted) | As above, interactively; self-hosted opens a browser. |
| Server, at start and from Admin | The runtime key on a current Intelligence; otherwise `INTELLIGENCE_SERVICE_TOKEN` + `INTELLIGENCE_PROJECT_ID` (local evaluation installs), or a CLI login on the same machine | Creates it once at start if it is missing. **Admin → Automatic learning** shows **Create the openbot container** when one of these is present, to try again. |
| Helm | `config.learning.setup.cliLoginSecret` or `serviceTokenSecret` + `projectId` | A Job per release revision runs the server image's `openbot learning-setup` command and exits; the server assigns the container on its next check. The CLI login is used by that Job only. |
| Desktop app | The local Intelligence's runtime key | The server creates `openbot` at start, as on any current Intelligence (above). |

With none of them, and a runtime key that cannot create it (Intelligence 0.15.1 and earlier), the `learning-auto-assign` log line and the Admin page name the exact steps for your Intelligence: for managed, sign in with the CLI and run the helper (or give the chart a CLI login); for self-hosted, run the helper and sign in, or set a service token on a local evaluation install. Creating a container with ID `openbot` in Intelligence by hand works everywhere.

## Each person's own Learning space

Recordings made with the OpenBot Recorder do not belong to a Bot. Every recording a person makes joins their own Learning container, `user-` and the first 32 hex digits of the SHA-256 of their OpenBot user id, whichever Bot they later use. The id is derived, so every replica names the same container for the same person without looking anything up, and two people never share one.

- **Made on first need.** When a person connects a browser, OpenBot makes their container in the background the same way it makes `openbot`: with the runtime key where Intelligence allows it, otherwise with a service token on a local evaluation install, or a CopilotKit CLI login against managed Intelligence (see the table above). A capture pass that finds it still missing makes it on the spot when the credential is a service token, which answers well inside the pass's deadline; the CLI is slower, which is why connecting starts it first. Intelligence's container id is unique per project, so replicas racing to make the same container all end up with it. On Intelligence 0.15.1 and earlier with no such credential, a missing container cannot be made, and the Recorder's popup says Learning will not see the recording (it still goes to Intelligence). Creating a container with that id in Intelligence by hand works too.
- **Every Bot the person uses draws on it.** A run gets the Bot's own published Skills (its Learning target, as above), then the person's own, then any Skills another person opened. On a name clash the Bot's own wins, then the person's own; when two people opened Skills with the same name, both are kept, each named `<their container>/<name>`. A person's container that is missing, refusing or slow never fails a run: the run goes on with the Skills it has, and runs leave a refusing container alone for a minute. Learning switched off here, or a Bot excluded here, still means no learned Skills at all for that Bot.
- **Who else may use them.** On **Skills** each person chooses: only their own Bots (the default), every Bot in the deployment, or the Skills they open one by one. Runs read what is open from an index held in memory, read again at once on the replica that saved a change and within 30 seconds everywhere else, so no run asks each person's container who shares what. Each change writes a `learning.sharing_changed`, `learning.skill_opened` or `learning.skill_closed` audit row.
- **Not deleted from here.** Intelligence has no API a server credential can call to delete a recording, or a container that still holds one, so recordings cannot be deleted from OpenBot yet, and a person's recordings stay in their container after they are removed from OpenBot (see [Authentication](configuration.md#authentication)).

Thread assignment is unchanged: a conversation's evidence still goes to its Bot's container.

## Reviewing learned skills

Skills learned from a person's recordings are reviewed in OpenBot, so nobody has to open the Intelligence dashboard for it.

- **Who approves.** On **Admin → Automatic learning**, **Who approves skills learned from people's recordings** is either **Admins** or **Each person, for their own Bots**. With admins, a skill from a recording shows under **Proposed skills** on the person's Skills page, to read only, and waits under **From people's recordings** for an admin. With each person, it waits under **Proposed skills** on their own Skills page, to approve or reject.
- **Reaching other Bots.** A skill a person approves for themselves reaches only their own Bots. To share it, the person picks **Everyone's Bots** or **The skills I choose** under **Who else's Bots use your skills**, which an admin has to allow first, then presses **Ask to share** beside the skill under **Your skills**. It then reads **Asked to share**, and an admin decides under **Sharing requests** on the Automatic learning page.
- **Your recordings.** **Teach a Bot** lists each person's recordings under **Your recordings**, and the Recorder's popup links to it after a recording is sent (**See it on Teach a Bot**). The list needs Intelligence 0.16 with recordings (trajectories) switched on. Recordings cannot be deleted from OpenBot.
- **Reading a skill.** Opening a waiting skill shows its SKILL.md, why it was proposed, and the conversations and recordings it came from. Read it before approving or rejecting it.
- **Learn now.** Where people approve their own skills, and in the personal edition, **Learn from saved recordings** and **Learn from finished conversations** on Skills start an analysis at once, as **Learn now** on Teach a Bot does after a recording. A person can also ask any of their Bots for it ("look for skills in my finished chats now"). It runs once they approve its card, asks every time, never runs from a routine, a goal or another Bot, and what it finds still waits for review. In the personal edition, **Approve new skills automatically** is on by default. It approves what is waiting when Skills opens, every 15 minutes, and when it is switched on.
- **Analysis runs and published skills.** **Analysis runs** and **Published skills** on the Automatic learning page show what Intelligence has analysed and what Bots can now use.
- **Still in the dashboard.** Schedules and insights stay in the Intelligence dashboard.

## A Bot's learned/ folder

Where Bot admin is on, a Bot's **Instructions & skills** tab shows what the Bot has learned as a folder of its own, **learned/**, beside the instructions and skills people wrote for it. What is in it runs right away: there is no approval step here.

- **learned/global/** holds the skills the Bot learned for everyone who uses it, one folder per skill. Anyone who may change the Bot sees it; anyone else sees no global/ folder at all.
- **learned/per-user/** holds one folder: yours, with the skills the Bot learned only for you. Nobody sees another person's, admins included.
- **Where a file came from.** Opening a file shows its scope (**Learned · shared with everyone** or **Learned · only for this person**), its revision, who approved it and when, and who last edited it and when.
- **Edit** changes one file's text and saves it at once. The Bot uses the new text from its next conversation. SKILL.md can't be saved empty: forget the skill instead.
- **Forget** removes the whole skill, all its files, after you confirm in place. The Bot stops using it from its next conversation. It can't be undone.
- **Move to determined/** (on a global skill) turns what the Bot learned into a skill people own: it leaves learned/ and appears under determined/, where it is edited like any other written skill.
- **Ask your Bot.** "Edit the learned skill Score deal risk so it says above 50", "forget my learned Preferences skill" or "move Score deal risk to determined/" works too. The Bot shows the change on an approval card first: each file's text before and after for an edit, and for a move the folder it leaves and the one it goes to. Forgetting, moving and editing a skill the Bot learned for everyone ask every time, with only Allow once and Deny.

## Credentials and permissions

OpenBot reuses its **server-side** `INTELLIGENCE_API_KEY` and `INTELLIGENCE_API_URL`. The server creates containers with the runtime key where Intelligence allows it, and the setup helper with the authenticated account where it does not. Automatic assignment reads with the runtime key whether `openbot` exists in its own project. Never put the project key in browser environment variables. The Admin Learning settings and inspection endpoints require an OpenBot administrator (the review and sharing routes under Skills serve a signed-in person on their own spaces); settings writes also require same-origin JSON requests (or an explicitly trusted app origin).

The project key supports runtime ingestion, skill delivery, the read-only Inspector Learning projection, and, scoped to its own project, Learning's review routes: listing and reading proposed skills, approving or rejecting one, and starting an analysis. OpenBot calls those for an OpenBot administrator, or for a person on their own Learning spaces where each person approves their own skills (and in the personal edition), from same-origin requests. It records every approval and rejection in its own audit log with whoever made it, or as the deployment for **Approve new skills automatically**, since Intelligence records the key as the reviewer. Schedules stay in Intelligence's UI, where you sign in with an account authorized for that project.

The admin page reports evidence and published-skill counts, analysis status, and available delivery diagnostics. An Intelligence with no dashboard serves no Inspector projection, so the page reads the container, its proposals and its runs from the review routes instead and leaves out the counts only Inspector has. When Intelligence has Learning switched off, the page says that rather than that Intelligence could not be reached. An unavailable status is displayed as an error with a retry action, not as an empty container. Server errors and project credentials are not exposed in those messages.

## Managed and self-hosted deployments

For managed Intelligence, keep the existing managed API and gateway configuration. Configure the container in its associated project. For an Enterprise self-hosted Intelligence deployment, use its API and gateway endpoints and the same project's key. Install the Intelligence release and migrations that support Automatic Learning, the Inspector Learning endpoint (`GET /api/inspector/learning`), and published skill delivery before assigning a container in OpenBot. Links come from that server's configured web-app origin, so self-hosted administration opens the correct UI; with no web-app origin there are no links, and review happens in OpenBot.

OpenBot's database migrations add `learning_settings` and `learning_thread_bindings`, and for each person's own space `learning_person_spaces`, `learning_skill_sharing` and `learning_open_skills`; the server applies them as it starts. The settings are read from the database across replicas, and thread assignment is atomic.

Operators may seed an initial default in the API server environment:

```dotenv
CPK_INTELLIGENCE_LEARNING_CONTAINER_ID=support-learning
# Optional opaque published revision ID; omit to follow latest.
CPK_INTELLIGENCE_SKILLS_REVISION=exact-revision-id
```

These are optional defaults, not additional startup requirements. Once an administrator saves settings, those saved settings take precedence, including a saved off state. Helm exposes the defaults as `config.learning.containerId` and `config.learning.revision`. Local development reads them from `.env`; desktop installations can use the Admin page without modifying native configuration. The revision is an opaque ID, not a number to increment or a special `auto` value.

Built-in agents receive published guidance through the CopilotKit runtime. OpenBot's shipped remote agents receive the server-selected, verified skill snapshot for each run; they do not require the Intelligence project key. Bring-your-own remote agents must consume that forwarded context (or configure the framework's supported native adapter) to use delivered guidance; evidence collection alone does not alter a third-party agent's prompt. Keep existing tool grants, boundaries, credentials, and manually authored slash skills in place: learned guidance does not grant tools or replace them.

See the canonical [Automatic Learning guide](https://docs.copilotkit.ai/learning) and [skill delivery guide](https://docs.copilotkit.ai/intelligence/learned-skills) for current deployment requirements and review behavior.
