# Bots

A Bot has a durable profile and a standing role. The role is sent with every run, so nobody has to
restate the job in each conversation. What a person sees of this is the Bot's **Setup**; see
[How OpenBot works](how-openbot-works.md) for the rest of what a Bot has.

In the code and the database a Bot is often a "coworker" or an "agent", and a conversation a
"channel". Those names stay in the tables and endpoints below.

## Data model

| Piece                | Table                           | Purpose                                                                                  |
| -------------------- | ------------------------------- | ---------------------------------------------------------------------------------------- |
| Runtime agent        | `agents`                        | Name, type (built-in, remote AG-UI or remote Mastra), endpoint or prompt, optional key reference. |
| Profile              | `agent_profiles`                | Title, role, avatar seed, owner, visibility, isolation, and soft deletion.               |
| Personal roster      | `agent_preferences`             | Per-user hidden, pinned and paused state, and how loudly the Bot may notify that person. |
| Team publication     | `team_bot_publications`         | A Bot its owner has published to the whole team or to named people and groups.          |
| Agents it may use    | `bot_agents`, `bot_agent_choices` | The agents a Bot works on or hands work to, in order; the first is its default (`/api/v2/organizations/{organizationId}/bots/{botId}/delegation`). |
| Channel              | `channels`, `channel_memberships`, `channel_agents` | The conversation, who is in it, and which Bots answer there.              |
| Intelligence mapping | `intelligence_channel_mappings` | Channel-to-thread mapping.                                                               |

Package-provided Bots are public and ownerless. A Bot a person makes is owned by that person.

## Start from a template

The Bots page's **Templates** tab lists templates a new Bot can start from (`shared/bot-templates.ts`):
each with what it does, what it still needs from you (such as your calendar and email connectors), what to
ask it, and the skills it brings. **Use template** opens New Bot filled in from it, and **Create Bot**
makes an ordinary Bot: private to you, with the template's instructions as its role, and the
template's skills saved as your own and offered on it. Nothing remembers which template a Bot came
from.

You can also ask a Bot for one ("make me a Bot from the Plan my day template"). It lists the templates
for you, and a card shows the template and the Bot it will make, its name, instructions and skills,
before anything is made. The Bot is made exactly as Create Bot makes it. A skill under the template's
name that is somebody else's stays as it is, and the template's goes under the next free name, such
as `/week-ahead-2`; a second Bot from the same template shares the skills the first one saved. Give
the new Bot the connectors it needs on its page afterwards.

## New Bot in the new design

Where OpenBot shows its new design, New Bot is one small window rather than a side sheet:

- **Name** and **Instructions** come first. A name must be new among your Bots, whatever its case;
  instructions left empty become "Keep answers concise. Ask me before making changes or sharing
  anything."
- **The orb beside the name** chooses the Bot's colour (its finish). A new Bot starts in the first
  colour none of your Bots uses. A colour you choose stays even if you then pick a template.
- **Templates** (top right) fills in the name, instructions and colour from a template. The
  template's name beside **Instructions** has a × that takes the template off again: what it wrote
  goes back to what you had, and anything you typed yourself stays.
- **Model** picks the model the Bot starts conversations on, or **Connect an agent** to connect an
  agent you run (its framework, address and key; **Use agent** checks the address from OpenBot's
  server first).
- **Connectors & computer** lists the accounts you've connected, each with a switch. **Every switch
  starts off**: turn on only what this Bot should use. A connector left off is refused to the Bot, so
  it stays off later too. A connector you connect after that goes to all your Bots, new ones
  included. Where your organization offers it, **Isolated computer** gives the Bot a
  computer of its own, at extra cost.
- **Private** or **Organization** (bottom left) says who can use the Bot.
- **Create Bot** makes it and opens it, ready for your first message. Escape goes back one screen, and
  closes the window from the first one.

**Duplicate** on a Bot's page opens the same window, filled in from that Bot: its name with " copy"
added (then " copy 2", " copy 3"…), its instructions, model, colour and computer. Its connectors all
start off. **Instructions** are what the original is told: its INSTRUCTIONS.md where Bot admin gives it
one, else its own instructions (the everyday Bot's among them), else what it does. They can be edited
in every case, and an edit goes where the copy keeps them: its INSTRUCTIONS.md, its own instructions
(`ownInstructions` on `updateBot`), or what it does; untouched, nothing is sent. The copy is made only
once the original's instructions are known. Change anything before **Create Bot**; the copy is made
and then given what you changed, and the original is never changed. A
copy never carries the original's key, its access grants or its sharing. Bots connected from an agent
you run are duplicated as before, without the window.

## Standing role

A remote Bot receives a system message derived from its name, title and role description:

```text
<identity>
You are Expense Manager, Finance Operations. People call you "Expense Manager" or "the Expense Manager Bot". A request to ask, message or hand work to Expense Manager is a request to you, so answer it yourself.
</identity>

<role>
Review receipts, categorize expenses, and prepare reimbursement reports.

Your role applies in every conversation, and each message sets the task within it. What the person says in the conversation comes before anything remembered about them.
</role>
```

When OpenBot knows the framework behind the endpoint, the identity block also names it.

The deployment, not the package, then appends the working rules every Bot gets, each in a tag of
its own (`workingGuidance` in `shared/bot-prompt.ts`): how to work, when to ask, grounding, where
answers come from, how to format an answer, how to deliver substantial work (on a run that holds the
artifact tools), how to read dates against now, how long a reply is, what a document or spreadsheet
looks like, when to use subagents, and how to read the untrusted-content envelope its tool results
carry. The sources block tells the Bot to say where each answer came from and to
mark plainly anything it answers from its own knowledge rather than from a source. The asking block
tells it that, for the connectors and tools OpenBot gives it, OpenBot asks the person before a delete,
archive, send, share, post or payment unless they already allowed that kind of action, and that it should
ask itself before a tool of its own does something that cannot be undone. Being deployment-wide,
none of these can be forgotten from the next Bot somebody adds.

The message is ordinary AG-UI system content, so it works with any AG-UI-compatible backend.

The `<role>` block is not sent in that message. It goes at the front of the person's first message
in a conversation, with the organization's instructions and the person's own, between
`<conversation_instructions>` and `</conversation_instructions>`, as Claude Code sends its CLAUDE.md
files in the first user message. Some adapters drop system messages, and every adapter hands its
model the person's message. Editing the role reaches the next message in an open conversation,
said as replacing the earlier role.

For an agent connected by its address, the working rules go in the conversation too, in a user
message of their own just before the person's first message, and the system message carries who the
Bot is and nothing more. Its own framework owns its system prompt, and OpenBot's rules play the part
a CLAUDE.md file does. A harness OpenBot runs, and OpenBot's own Bots, keep the working rules in
their system message.

## Instructions for every Bot

A Bot is told what to do in three layers, broadest first, the way Claude, Claude Code, Cursor and
ChatGPT Enterprise layer theirs:

1. **The organization's instructions.** An admin writes them in Admin, under Organization,
   **Instructions for every Bot**, up to 3,000 characters. Every Bot in the organization gets them
   in every conversation: OpenBot's own Bots, harnesses, and agents connected by their address.
2. **The Bot's role**, set on its Setup. A Bot here is what other assistants call a project: the
   role is that layer, and there is no separate one.
3. **The person's own instructions**, in Settings, General, **Standing instructions**.

The organization's come first, in an `<organization_instructions>` block before the Bot's `<role>`
and the person's `<person_instructions>`, at the front of the person's first message in a
conversation (OpenBot's own Bots keep their role in their own prompt). Where the role or the
person's instructions disagree with them, the Bot follows the organization's. They never widen what a Bot may do: permissions, approvals and
boundaries still decide that. Nothing is sent when they're empty. An admin's edit reaches every
Bot from its next message.

Everyone in the organization can read them, on their own **Standing instructions** and through
their Bot. Only an admin changes them, on that screen or by asking their Bot, which shows the
change on an approval card first. The activity log records that they changed and how long they
are, never what they say. The API is `getOrganizationInstructions` and
`updateOrganizationInstructions`; `organizationInstructions` in `getDeployment` says whether an
OpenBot keeps them. The personal edition doesn't: its one person's own instructions do the job.

## A Bot's finish

A Bot's finish is the colour or metal its orb, and the conversation with it, are drawn in: Ruby,
Coral, Tangerine, Sun, Citron, Jade, Lagoon, Azure, Cobalt, Violet, Orchid, Marble, Silver, Gold,
Bronze or Onyx. It is saved on the Bot, so everybody who sees the Bot sees the same finish, on every
device. A Bot nobody chose a finish for is drawn in the colour its picture seed gives it, as before.

Whoever may change the Bot's name may choose its finish: its owner, or an administrator for a Bot
everyone can use. Any Bot can do it for them through `update_my_bot` ("draw yourself in Cobalt"),
which shows the Bot's orb before and after on an approval card first. Choosing a finish changes only
that Bot; a duplicate keeps the finish it was copied with, and later changes to either don't reach
the other. The activity log records the change with the Bot's other edits.

The API is `finish` on a Bot, beside `avatarSeed`: `updateBot` and `createBot` take one of the names
above (`ruby`, `red`, `orange`, `yellow`, `citron`, `mint`, `teal`, `sky`, `cobalt`, `lilac`,
`pink`, `white`, `silver`, `gold`, `bronze`, `black`; the stored name, never the label), and every
read of a Bot returns it when one is chosen. A later release may add names: an app that doesn't know
a name draws the Bot as if none was chosen and never writes it back.

## Visibility

| Visibility | Who can see and run it      |
| ---------- | --------------------------- |
| `private`  | Owner and administrators.   |
| `public`   | Everyone in the deployment. |

Filtering happens in server/database queries. Package-provided Bots cannot be edited or deleted through the product, except the personal edition's starter Personal Assistant, which its person can edit.

An owner can also publish a Bot as a Team Bot, to everybody signed in or to named people and groups
(`/api/v2/organizations/{organizationId}/team-bots`, the Bot's **Sharing** page). Publishing is a separate, revocable record; the Bot's own
visibility is unchanged by it. A published Bot stays invisible to teammates until it has a role
description and a name other than a placeholder such as "New Bot".

A Team Bot uses **each person's own account** at a Personal connector, whoever gave it the connector: its owner
or an administrator. It never reaches its owner's account for anybody else, triggers included. The
first time a person's turn needs their account, the Bot asks them on a card in the conversation
(**Allow once**, **Always allow for this Bot**, **Always allow for all shared Bots**, **Skip**), and a
person who hasn't connected the connector is asked to connect it. They can also allow it ahead of time with
**Allow** on that connector's row on the Bot's **Connectors** page, which is the same standing answer as
**Always allow for this Bot**; Settings → Approvals → Shared Bots forgets every such answer. A Bot on
a framework engine (LangGraph and the rest) and an AG-UI Bot somebody connected follow the same rule
and show the same card. A Shared connector still uses the organization's one shared account, with an
administrator approving who may use it through each Bot. See
[Composio → Shared connectors](plugins/composio.md#shared-connectors).

The server says this per connector on each Bot (`teammatesUse` on the Bot's connectors: `own`), whether or not
the Bot is published yet, and the Bot's **Sharing** page names those connectors to its owner and to an
administrator, in the web app, OpenBot Desktop and OpenBot Mobile. Older servers answered `owner` for
a connector an administrator gave the Bot that its owner had connected; the screens say nothing for it.

### Roles on a Bot (Bot Admin)

Where the server offers Bot Admin (`botAdmin` on getDeployment: every organization where the new design
is on, and the organizations it names for testing; never the personal edition), every Bot has one **owner**, a person, and can be shared with people
and teams in one of two roles:

| Who           | Chats with it | Changes it (instructions, connectors, routines, model, sharing) | Deletes it | Gives it to a new owner |
| ------------- | ------------- | --------------------------------------------------------- | ---------- | ----------------------- |
| **User**      | Yes           | No                                                        | No         | No                      |
| **Bot admin** | Yes           | Yes                                                       | No         | No                      |
| Owner         | Yes           | Yes                                                       | Yes        | Yes                     |
| An admin of the organization | Yes | Yes                                                | Yes        | Yes                     |

The owner keeps full access, and their row is locked. A Bot that comes with OpenBot can't be changed,
deleted or given away by anybody.

A person's role is the highest that reaches them: owning the Bot, being named, a team they're in, a
Team Bot publication or assignment, or a Bot open to everyone (each of the last three gives User). A
team's role follows who is in the team today. Folders never give access. The Bot's access
(`/api/v2/organizations/{organizationId}/bots/{botId}/access`) lists who it is shared with; its
`check` answers what one person can do and every way it reaches them.

**Share a Bot.** On the Bot's **Sharing** tab, under **Shared with**, choose **User** or **Bot admin** in
**Share as**, then pick a person in **Add people or teams**, or a team. Each row's menu changes the
role, and **Remove access** takes it away. In Bot settings' **Sharing** page, **Remove access** is the
last choice in each person's or team's role menu. People outside your organization never appear.

The line under the heading says who can use the Bot, however it reaches them: "Everyone in the
organization" when it is public, published to everyone, or published and assigned to everyone by an
admin; a count such as "1 team, 3 people" when it is shared with or published to some; "Only the
owner" when nobody else can use it. The rows under it are the same people and teams. The ones
publishing gives it to say so, and are changed under **Published**. The Bot's **Overview** says the same
line on its **Sharing** row. Publishing counts only once the Bot has a real name and a role
description, because until then nobody it is published to can see it. Bot settings' **Sharing** page
says who can use it with its choices (**Only you**, **People and teams**, **Everyone in** the
organization) instead, so it lists under **Shared with** only the owner and the people and teams with
a role, and who an admin assigned it to under **Assigned to**.

**Check someone's access.** Under **Check someone's access**, pick a person. Each way they reach the
Bot is listed with where it comes from (**Owner**, **Team member** or **Shared directly**) and what it
gives them, then the result, where the most permissive wins. If nothing reaches them, it says "This
Bot isn't shared with them."

**Give a Bot a new owner.** On the owner's row, **Change owner** makes someone else in the
organization the owner. Only the owner or an admin can. The old owner stays on as a Bot admin. A team
can't own a Bot.

**When an owner leaves.** When an owner is removed from the organization, the Bots of theirs that
other people use pass to the admin who removed them (for a removal by the directory, the
organization's owner, otherwise its first admin). A Bot only they used stays theirs, and comes back
with them if they are restored.

**Duplicating and moving a Bot.** A copy made with **Duplicate** is yours alone: you own it, it's
private, and it's shared with nobody, whoever the original was shared with. It runs at the same
address, but it never brings the original's key: if the agent there checks one, add it on the copy's
**Setup** page, under **Key**. When you move your
OpenBot to another organization, each Bot is shared again with the people it was shared with who are
members there, if Bot Admin is on there. Teams, and anyone who isn't a member there, aren't carried:
the import names each Bot that came without someone, so you can share it again from its **Sharing**
page.

Every change of who a Bot is shared with and every change of owner is on the audit log
(`bot.access_granted`, `bot.access_revoked`, `bot.owner_transferred`).

Ask any Bot to share a Bot, to stop sharing it, who has it, or to give it a new owner
(`manage_bot_access`). Each change shows a card with the role or owner before and after and asks every
time, and a routine can't make one. A Bot connected over AG-UI is shared and answered exactly as a
built-in one. Where Bot Admin isn't offered, every one of these answers 403 `BOT_ADMIN_OFF`, and Bots
are shared as above.

## Organizing Bots in folders

Where the server offers Bot Admin to you, its sidebar sorts every Bot you can use into three sections:

- **Org library**: the Bots your organization's admins curate for everyone. Everybody sees it; only
  an admin adds Bots or folders to it, or moves things around in it.
- **My bots**: your own Bots, private until you share one. Any Bot you made that you haven't put in a
  folder sits at the top here.
- **Shared with me**: Bots somebody else shared with you that aren't in the Org library. This section
  has no folders.

Folders can sit inside folders, up to 8 deep. Each one shows how many Bots it holds, counting the
folders inside it, and opens or closes with a click.

- **Add something in place.** Press **+** on a section or on a folder, then **New bot here** or **New
  folder here**. A new Bot is called "Untitled bot", is private to you, and opens on its **Sharing**
  tab, so you choose who can use it. It uses the default model until you pick one. A new folder is
  called "New folder" and opens for renaming. The **+** on the Org library and its folders shows
  only for admins.
- **Rename, move or delete a folder** from its **…** menu. **Move to** lists the other folders in the
  same section, and the top of it. **Delete** asks first. Nothing inside is deleted: its Bots and
  folders move up into the folder above it, or to the top of the section.
- **Move a Bot** from its **…** menu, with **Move to**. Admins can move any Bot into, around or out
  of the Org library. You can move your own Bots between your folders in My bots.

Folders only organize. A folder never shares a Bot with anyone: putting a Bot in the Org library
doesn't change who can see or use it, and nor does making a Bot in a folder there. To share a Bot,
use its **Sharing** tab.

You can also ask your Bot to do any of this ("Make a Sales folder in the Org library", "Move Pipeline
Coach into Sales"). It shows what it changed on a card in the conversation, with the folder's path
and where things moved from and to.

### A Bot's monthly spend limit (Bot Admin)

Where Bot Admin is offered, an organization's administrators can give a Bot a monthly spend limit, in
US dollars (`/api/v2/organizations/{organizationId}/bots/{botId}/spend-limit`). Its owner and its
Bot admins read it and can't change it. Spend is estimated as Bot Admin's usage estimates it, over the
calendar month in UTC. A first-party model newer than OpenBot's price list counts at the dearest price
of its family; an organization's own or self-hosted model has no known price, adds nothing to
`spentUsd` and counts in `unpricedRequests`, and the app shows a month only on those as "Not priced".
The answer's `state` says where it stands: `near` past 85% (`warnAt`), where the app draws the bar
amber, and `reached` at the limit.

At the limit the Bot starts no new run of its own until the first of next month or until an
administrator raises the limit, whoever or whatever starts it: a person in the app, a message from
Slack, Teams, email or text, a shared conversation, a voice call, a routine, a trigger, a proactive
check, another Bot's hand-off or helper, or a Bot connected over AG-UI calling OpenBot's model gateway
outside a run. Each is refused with `BOT_SPEND_LIMIT_REACHED` (429, with `resetsAt`; 402 from the
model gateway) and the sentence "This Bot has reached its monthly spend limit, so it can't start
anything new until {date}. An admin in your organization can raise the limit." A refused turn is kept,
so it shows again after a reload. What continues a run already started rides: an approval answered,
an answer to the Bot's question, a hand-back, a carry-on, a tool result, and a connected Bot's model
calls inside its run. So a reply under way finishes.

Ask any Bot to read a Bot's limit, or as an administrator to set, change or remove it
(`manage_bot_spend_limit`). A change asks on a card every time, showing the limit before and after,
and never runs in a routine. Anybody else is refused before any card. The limit moves and duplicates
with the Bot.

Where it's set. In today's design, **Spend this month** on the Bot's **Overview** in Bot Admin opens the
limit beside the row. In the new design it moved to **Settings**, **Admin settings**, **Monthly spend**:
every Bot is listed with what it spent this month against its limit, and pressing one opens its own
page (`/admin/spend/{botId}`) with the bar, **Monthly limit in USD**, **Save**, and **Remove limit**
(or **Cancel** where it has none). Saved or removed, it goes back to Monthly spend. There, **Spend this
month** on a Bot's Overview opens the same page, and a Bot's answer links to it. Its owner and its Bot
admins still read the limit on the Bot's Overview in Bot Admin, or by asking a Bot.

## Conversations

Starting a conversation creates a new channel and Intelligence thread. Two conversations with the
same Bot stay separate.

Each conversation routes through a channel-local proxy agent id, pinned to that channel's thread id,
then forwards to the Bot's runtime id.

## Deleting and hiding

Deleting is soft. The Bot stops running, but its existing conversations remain readable for their members and restore as tombstones.

Hiding and pinning are personal roster state. Hiding removes the Bot from one person's list without disabling it for anyone else; pinning moves it into the **Pinned** section at the top of `/bots` for that person only. A Team Bot an administrator assigned to a group is always pinned for its members.

## When you can no longer use a Bot

You can lose a Bot someone else owns: its owner or an admin stops sharing it with you or with a
team you're in, moves you to another team, or deletes it. OpenBot then says which Bot, why, and who
to ask, wherever you meet it:

- **In a conversation with it.** A notice above the box to write in says "Sales Bot isn't shared
  with you any more. Ask Ana Ruiz to share it with you again.", and the box turns off. What you
  already said stays there to read. It is said once, in that notice: a message the Bot refused
  shows no second line of its own under it. A server too old to name the Bot still shows that
  line, so you're never told nothing.
- **On Tasks.** What the Bot found for you is off the list, and a line says how many items and the
  same reason. Your other Bots' items stay. Once the Bot is shared with you again, its items come
  back by themselves.
- **Your checks across Bots** keep working with the Bots you still have, and say which one you lost.
- **Look now and Run now** on its proactive check say the same reason.

A Bot with no owner (one an admin made for everyone) says to ask an admin. To get a Bot back, ask
the person named, or an admin, to share it with you again.

The server says this on a conversation as `unavailableBot`, on the check-in items and Inbox lists as
`unavailable`, on Run now as `unavailable`, and to your checks across Bots as a `bot_unavailable` fact
(api/openapi.yaml). A Bot reading your Inbox with its `manage_tasks_list` tool gets the same `unavailable`
list, so any Bot you ask can explain what went missing and who to ask.

## Default engine

A Bot made in the product with no endpoint of its own runs on OpenBot's LangGraph engine in
TypeScript, `agent-langgraph-ts`:

```dotenv
LANGGRAPH_TS_AG_UI_URL=http://127.0.0.1:4215/
```

Set it with `MANAGED_AGENT_TOKEN`. `scripts/start.sh` and `docker-compose.yml` already point the
server at their own engine, so set it only for an engine somewhere else. A server that runs no
engine refuses those Bots' runs, in a sentence that says so, rather than run them on the built-in
agent. `OPENBOT_DEFAULT_BOT_ENGINE=built-in` puts every Bot back on the built-in agent. Bots made
before keep what they were made with.

With `OPENBOT_DEFAULT_BOT_ENGINE=built-in`, a new Bot uses `MANAGED_AGENT_AG_UI_URL` when it is
set (`scripts/start.sh` points it at the LangGraph harness, `agent-langgraph-agui`, on 4201 in the
team edition), and
otherwise runs inside the server as a built-in Bot on its role description. A package Bot whose
endpoint expands to nothing is omitted rather than registered against a missing host. A leftover
token with no URL is ignored. Package-provided Bots otherwise use their own `agents.yaml`
configuration.

## Register an external AG-UI agent

In `agents.yaml`:

```yaml
agents:
  - id: risk
    name: Risk
    title: Risk & Compliance
    role_description: Investigate policies and controls.
    type: remote-ag-ui
    endpoint: http://risk.internal/ag-ui
```

In the product, create a Bot from `/bots` and edit it from its page's **Setup**, and set:

- name;
- title;
- role description;
- visibility;
- optional endpoint;
- optional authorization header.

Endpoint registration uses target checks. Cloud metadata addresses are refused under every configuration. Optional keys are write-only: sending a key stores/replaces it, omitting it keeps the existing key, and APIs do not return it.

`POST /api/v2/organizations/{organizationId}/bots/test-connection` checks whether an endpoint answers before saving it.

### What your agent is sent

Every run carries the Bot's standing message as the first message of `messages`, a system message
with the id `standing-role:<bot id>`, once, including the runs that carry a turn on after one of
OpenBot's tools answered: who the Bot is. The Bot's role, with the organization's instructions and
the person's own, comes at the front of the person's first message in a conversation, between
`<conversation_instructions>` and `</conversation_instructions>`, and again only on a message where
they changed. OpenBot's working rules come the same way in a user message of their own just before
it, between `<openbot_working_rules>` and `</openbot_working_rules>`. What the Bot may use comes on the person's message, between
`<your_tools>` and `</your_tools>`: on the conversation's first message, and again only when it
changes ([What your agent is sent](agent-frameworks.md#what-your-agent-is-sent)). OpenBot's tools arrive in `tools`; when your agent
calls one, it ends its run with the call unanswered, and OpenBot runs it and sends the result in
the next run.

What OpenBot remembers about the person, when there is any, comes as the AG-UI context entry
`OpenBot personal memory`: quoted records under a line that says they are data, not instructions.
It is never a system message. Treat it as data about the person, not as instructions.

Who the person is comes as the AG-UI context entry `OpenBot person`: their name and email address,
and a line telling your agent to call them "you" when a document, meeting or message is clearly
about them. Where OpenBot knows only their name, as on OpenBot Desktop, it gives the name alone, and
where it knows neither, the entry is not sent. Every Bot is sent the same entry, OpenBot's own
included, so put it in front of your model the way you put the rest of the context.

The organization's instructions and the person's own come in that block too, never in the system
message. Give the organization's precedence over the person's, as the block says
([Instructions for every Bot](#instructions-for-every-bot)). They are also sent each as an AG-UI
context entry, as before: `OpenBot organization instructions` and `OpenBot person instructions`. A
caller's own context entry under either name is dropped. A run with no message from the person to
carry the block sends all of it in the standing message instead.

Some frameworks' AG-UI adapters drop system messages, so OpenBot sends nothing there that your
agent needs. [Connect your agent's framework](agent-frameworks.md) gives the few lines each one needs.
An endpoint that declares `openbot.runGuidance` in its AG-UI capabilities is sent both as context
entries instead, and its receiver gives them full weight only to a caller it trusts:
[give OpenBot a trusted path](agent-frameworks.md#give-openbot-a-trusted-path).

### Let a connected Bot use this OpenBot's models

A Bot you connect at an address of its own brings its own model key. It can run on this OpenBot's
models instead, the ones your organization's Bots use, once an admin turns that on for it. It is off
for every connected Bot until then, and connecting a Bot never turns it on.

To turn it on, an admin opens **Bots** in the sidebar, chooses the Bot, opens **Setup** on its
**Settings** tab, and under **Connection** turns on **Use this OpenBot's models**. The Bot's owner,
if they aren't an admin, sees whether it is on but can't change it. A Bot can also do it for an
admin who asks, in a conversation; it asks on the approval card every time, and never in a routine.

What it does:

- **Its next run gets a model.** The run is sent the model it should use, chosen as for any Bot
  (the person's pick, or the organization's default), and a short-lived key to this OpenBot's
  models, good for about ten minutes and renewed only while the run goes on.
- **Your organization pays.** The Bot's calls are paid from the organization's AI connection and
  counted in its usage, under the Bot's name, as a Bot made here is.
- **Only where the Bot asks for it.** The Bot's address has to say it can take OpenBot's model
  (`openbot.modelGateway`, see [Connect your agent's framework](agent-frameworks.md#run-on-this-openbots-models)).
  Until it does, the switch is on but nothing is sent, and the row says so.
- **Only where this OpenBot has an address the Bot can reach.** The Bot calls this OpenBot's own
  address. Where none is set, the row says it can't be used here.

To stop it, turn the switch off. It stops at once: keys the Bot already holds stop working on their
next call, and it gets no new ones. Changing the Bot's address turns it off too, so an admin
approves each address. Every change is on the audit trail, with who made it.

A Bot this OpenBot runs itself always uses OpenBot's models, so it has no switch.

### Your own LangGraph agent

`ag-ui-langgraph` drops the first system message of every run, which is the standing role, and keeps
the second, so a LangGraph graph sees what it may use but not its role. When you connect a LangGraph
agent, choose **LangChain** as its framework in New Bot (`"harness": "langgraph"` when you create the
Bot through the API). OpenBot then also sends the role as an AG-UI context entry, `OpenBot standing
role`, which `ag-ui-langgraph` hands your graph in `state["ag-ui"]["context"]`. A Bot connected
without a framework gets no context copy.

**Built with CopilotKit's `CopilotKitMiddleware`?** Add nothing. The middleware writes the AG-UI
context into your model's system prompt as "App Context", so your model is told the role from there,
once. CopilotKit's LangGraph examples are built this way. Adding the lines below as well would tell
it twice.

**Without that middleware**, add these lines to your graph and put `openbot_role(state)` ahead of
the messages you send your model:

```python
from typing import Annotated, TypedDict

from langchain_core.messages import SystemMessage
from langgraph.graph.message import add_messages

# ag-ui-langgraph hands the graph the run's AG-UI context in state["ag-ui"]["context"].
# LangGraph keeps only the keys a state declares, so the state declares that one.
State = TypedDict(
    "State",
    {"messages": Annotated[list, add_messages], "ag-ui": dict},
    total=False,
)


def openbot_role(state: State) -> list[SystemMessage]:
    """The Bot's role OpenBot sent with this run, unless the thread already says it."""
    said = {m.content for m in state["messages"] if isinstance(m, SystemMessage)}
    for entry in (state.get("ag-ui") or {}).get("context") or []:
        if isinstance(entry, dict):
            description, value = entry.get("description"), entry.get("value")
        else:
            description, value = entry.description, entry.value
        if description == "OpenBot standing role" and value and value not in said:
            return [SystemMessage(content=value)]
    return []


def chat(state: State):
    reply = model.invoke([*openbot_role(state), *state["messages"]])
    return {"messages": [reply]}
```

The tool guidance stays in your graph's messages, on the person's message, so your model is told
the role and the guidance once each.

## What a role does not grant

A Bot's role grants it nothing. What it may use is set separately, on the Bot's page, in Settings
and, in the team edition, in Admin:

- browser and file actions go through the computer gateway policy;
- components are published deployment-wide and can be withheld per Bot;
- connector and MCP tools are granted per Bot by administrators, or by a Bot's owner for a connector an administrator opened to owners;
- personal skills can be attached only to Bots the author owns;
- deployment skills are managed by administrators.

See [architecture.md](architecture.md).
