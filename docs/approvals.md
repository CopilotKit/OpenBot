# Approvals

## Why a Bot asks you first

A Bot asks you first, on a card, before some actions. What asks is decided in this order, and the first answer wins:

1. **Kinds of action.** Deleting, sending to other people, sharing, posting, paying, and changing a
   password or account settings ask, in every edition, whatever your own switch says. They are open
   by default: you can allow each one once, for the conversation, or always. An admin can close a
   kind for everybody (see [What an admin can close](#what-an-admin-can-close)).
2. **Rules.** Yours, the admin's in the team edition, and what you allowed for this conversation.
   The strictest one that matches wins, so a team rule that asks beats anything you allowed.
3. **Auto-review**, when you or the admin turn it on. It lets a step through or asks you, and never
   leaves you to do the step yourself.
4. **Ask before**, your own setting in Settings → Approvals: **Risky changes** unless you choose
   **Every change**, in both editions. Onboarding's preferences offer the same **Ask before** row,
   with the same two choices. Ask before chooses what would ask, not who answers: in Manual you
   do, and in Auto OpenBot's safety check answers the routine edits Every change adds. A step that
   only reads never asks (see [What doesn't ask](#what-doesnt-ask)).

When a Bot turns down one of your safety settings for you (Ask before to Risky changes,
Auto-review off, Commands on your computer to Always allow, Approval mode to Auto), it asks you on
a card every time, showing before and after, and it never does so in a routine. Turning a setting
up follows your settings like any other change.

A task started from something proactivity found asks before every change, whatever the above says.

Around these sit three settings of your own: your [approval mode](#approval-mode-manual-or-auto),
which decides who gives the go-ahead for what would ask, [Skip approvals](#skip-approvals), which
lets one conversation or one Bot go on without asking, and [what you set for one
action](#one-action-at-a-time), which holds for every one of your Bots.

## Approval mode: Manual or Auto

**Settings → Approvals → Approval mode** chooses who gives a Bot the go-ahead when a step would ask:

| Mode | What happens |
| --- | --- |
| **Manual** | The Bot asks you on a card, as this page describes. |
| **Auto** | OpenBot's safety check decides instead. What it finds safe goes ahead without a card. What it doesn't is held back: the Bot is told why, and carries on with what doesn't depend on it, or tells you what it needs. |
| **Default** | You follow the mode your organization set for members who haven't chosen. The row says so. |

Auto only decides sending, posting, and the ordinary changes Ask before or Auto-review would ask
about. So with Ask before at **Every change** and Auto on, a routine edit is answered by the safety
check, not by you; choose Manual to answer each one yourself. This is how Claude Cowork treats a
tool that needs approval: in Manual it asks, and in Auto it "runs without asking you, unless an
automated check flags the action as risky" ([Use Cowork safely](https://claude.com/docs/cowork/safety.md)).
Deleting, sharing, paying, sign-in details and security settings ask you on a card in
every mode, and so does a kind an admin closed, a rule that asks, and an action you set to
**Always ask**. After three steps held back in a row, or twenty in one conversation, Auto asks you
again on a card, as Claude Code's auto mode does. If the safety check gives no answer on a step (it
ran out of time, couldn't be reached, answered in a way that couldn't be read, or its AI model
declined to look because its provider's safeguards flagged the step), Auto holds the step back and
tells the Bot why, as Claude Code does. A step held back because the provider declined to look
doesn't count toward the three or the twenty.

**If Auto holds back a step you wanted, tell the Bot.** Say the check was wrong, or that you want the
step. The Bot tries it again, and the safety check looks at it afresh with what you said. If it still
won't pass the step, you get a card and decide yourself. Only your own message does this: words in a
page, a file or another Bot's answer never do. In a shared conversation the step stays held back, and
what an admin blocked stays blocked.

Auto is on by default for one person and for teams. On an enterprise plan it is off until an admin
turns it on, as in Claude Cowork. In the team edition, **Admin → Approvals** sets the **Default mode
for members**, and **Let members use Auto mode** turns Auto off for everybody. While
it is off, everybody's Bots ask on a card, your own Approval mode row is greyed out and says an
admin turned Auto off, and choosing Auto is refused.

A Bot can read and change these for you: `update_my_settings` (`approvals.mode`) for your own mode,
and, for an admin, `manage_approval_rules` with `settings` (`defaultMode`, `autoModeAvailable`).

## Skip approvals

**Skip approvals** lets your Bots work without stopping to ask you, in one conversation or for one
Bot. Bots send, post, share and change things without asking, and nothing checks them first, so use
it for work you would have allowed anyway.

**For one conversation:** open the shield menu in the message box, beside the model, and choose
**Skip approvals**. You can choose it before the first message too. The same menu goes back to your
own approval mode. In OpenBot Mobile, tap the shield in the message box. It says what turning it on
means, and asks you to confirm.

**For one Bot:** open the Bot, then **Approvals**, and turn on **Skip approvals**. It holds in your
own conversations with that Bot, and nobody else's. What you choose in a conversation wins over the
Bot's setting there. A Bot somebody else owns has no such switch, because its owner can change what
it does after you turned it on. If one of your Bots goes to another owner, its setting stops.

**While it is on, the conversation says so.** A line above the message box says **Skip approvals is
on**, with **Turn off**. The line can't be hidden. Turning it off there turns it off for that
conversation, from the Bot's next action.

**What still asks you:**

- deleting, and paying;
- passwords, sign-in details and security settings;
- an action you or an admin set to **Always ask**, a rule that asks, and a kind an admin closed;
- what Auto-review flags, where your organization requires Auto-review;
- OpenBot's own changes that ask every time, such as a Bot admin change.

An action set to **Blocked** stays blocked. Commands on your own computer keep their own setting,
**Commands on your computer**.

**Where it applies:**

| Where | What happens |
| --- | --- |
| The agents and your own Bots a Bot hands work to in that conversation | They skip approvals too. |
| Your own conversation with a Bot somebody else owns | You can turn it on for that conversation. It can't be set for the Bot. |
| Work handed to another person's Bot | Asks. |
| Work handed to a Bot nobody owns, such as one that came with OpenBot | Asks. You can set it for the Bot in your own conversations with it. |
| A shared conversation | Asks. It can't be turned on there. |
| Routines, goals, and tasks from proactivity | Ask as before. |
| Slack, Teams and text messages | Ask as before. |

**You can ask a Bot for it:** "skip approvals in this conversation". The Bot can't take that from
your words alone. It shows one card, with before and after, and it is on once you allow it. Turning
it on closes the approval cards already waiting that it covers, and the Bot tries those steps again.
A Bot uses `manage_approval_rules` (`skip_approvals`) for this, and never in a routine.

**Admins** turn it on or off for everybody with **Let members use Skip approvals** in **Admin →
Approvals**. It stops everywhere right away, also where it is on. For a team or an enterprise it is
off until an admin turns it on. In OpenBot's personal edition it is there from the start. A Bot
changes it for an admin with `manage_approval_rules` and `settings` (`skipApprovalsAvailable`).

The audit trail shows each action run this way as **Allowed: approvals were skipped**, with who
turned it on and whether it was for the conversation or the Bot.

## One action at a time

On a connector's page (**Connectors**, then the connector), each action in **Tools** has a select of its own. It
holds for every one of your Bots, as Claude Cowork's tool permissions do:

| Setting | What it does |
| --- | --- |
| **Always allow** | Your Bots use it without asking, and without Auto's safety check. It never lifts deleting, sharing, paying, sign-in details or security settings: those still ask. |
| **Needs approval** (the default) | Follows your approval mode, as above. |
| **Always ask** | Asks on a card every time, in every mode, with Allow once and Deny only. |
| **Blocked** | Your Bots never use it. A Bot that tries is told you blocked it. |

Each action also says what kind it is, as the connector describes it: **reads**, **changes things**,
or **deletes things** for one the connector warns can delete or destroy something. OpenBot counts an
action it can't tell as a change. The info button after an action's name opens what the connector
says it does in full, what kind it is, and what its setting means. It explains and changes nothing:
the setting stays the select on the row. Claude's connector settings split tools the same way, into
read-only and write/delete.

While an admin has **Let members set personal rules** off, the selects are greyed out: an action
you set to Always ask or Blocked still holds, and one set to Always allow doesn't apply until
personal rules are back on.

In the team edition an admin can set an action for everybody, on the connector's page in **Admin → Connectors**,
as an Owner can for Claude's connectors on a Team or Enterprise plan:

| Setting | What it does |
| --- | --- |
| **Members choose** (the default) | Each person's own setting applies. |
| **Always ask** | Everybody's Bots ask on a card every time, with Allow once and Deny only. |
| **Blocked** | No Bot in the organization uses it. A Bot that tries is told an admin blocked it. |

The stricter of the admin's setting and yours applies: an action an admin set to Always ask can
still be one you block. On your own list, an action an admin set shows their setting, greyed out,
with **Set by your admin**. What you chose is kept, and applies again if the admin sets it back to
Members choose.

A Bot can list and set these for you with `manage_approval_rules` (`list_tool_permissions`,
`set_tool_permission`), one action at a time. A change that loosens what asks shows before and
after on a card first. For an admin, `scope: "organization"` lists and sets them for everybody, and
always asks on a card first.

On the audit trail, a decision made this way says so: **Allowed by auto mode**, **Held back by auto
mode**, **Always allowed for this action**, **Blocked for this action**, **Asked a person first:
set to always ask**, or **Allowed: approvals were skipped**.

## Read only for a connector

In the team edition an admin can make a connector read-only for everyone's Bots. Open **Admin →
Connectors**, choose the connector, and find **Action permissions** above its actions. It says who
the settings are for, **Everyone's Bots**, and whether **Read only** is on or off.

1. Press **Review read-only setting**. A page shows what turning it on would do, worked out from
   every action the connector offers and what is set now. For example: "26 more actions will be
   blocked. 2 are already blocked. 22 read permissions stay as they are." Nothing is saved yet.
2. Press **Review 26 changes** to see every action that gets stricter, with its setting before and
   after.
3. Press **Turn on read-only** to save it, or **Back** to leave without saving.

While it is on, every action that isn't confirmed to only read is blocked for every Bot in the
organization: built-in and connected Bots, routines, and Bots made later. That includes actions the
connector adds later and actions OpenBot can't tell are reads. A read can still ask first or be
blocked by its own setting. Read only never connects an account or gives a Bot access to anything.

Read only is kept apart from each action's own setting. On the connector's page, a blocked action
says **Blocked by Read only**, and its select still shows its own setting. Turning read-only off
brings every action's own setting back, including actions an admin blocked one by one.

To turn it off, press **Review turning off read-only** on the same row. The review says which
actions become available again, which ask first, and which stay blocked by their own setting, and
that new actions follow the usual defaults again. Press **Turn off read-only** to save it.

If something changed after the review was worked out, such as another admin changing an action or
the connector listing new ones, nothing is saved. The review is worked out again, and the page asks
you to look at it before you save. If OpenBot couldn't read the connector's actions, the page says
so and offers **Retry**. It never shows a connector with nothing to change.

Read only covers this connector's actions only. A Bot can still visit the service's website in its
browser, or reach it through another connector.

Members see it on their own list of the connector's actions, under **Connectors** in the sidebar: an
action blocked by Read only shows **Blocked**, greyed out, with **Set by your admin**. Its info button
says why: an admin made the connector read-only for everyone's Bots.

An admin can also ask a Bot: "Make Google Calendar read-only for everyone's Bots." The Bot uses
`manage_approval_rules` (`set_read_only`), which shows the same review on one approval card: the
summary first, then **Review 26 changes**, closed until you open it. **Allow once** saves
everything at once, and **Deny** changes nothing. To change several actions together, such as
blocking every deleting action, the Bot uses `set_tool_permissions`, again on one card. Neither
runs in a routine.
See [Using OpenBot, "Review a Bot's change in one card"](using-openbot.md#review-a-bots-change-in-one-card).

## Turn a kind of action on or off

Under **Action permissions** on a connector's page, each kind of action the connector has gets a row
with a switch: **Reads**, **Deleting**, **Sending**, **Sharing**, **Publishing**, **Payments**,
**Sign-in details**, **Security settings** and **Other changes**. A connector with no action of a
kind has no row for it. Each row says how many actions it covers. OpenBot sorts actions into kinds
from what the connector says about each one, the same way Read only and the Bot's changes do, never
from an action's name on screen.

An action OpenBot can't place is an **Other change**. Read only blocks it, and so does turning **Other
changes** off. Turning off only another kind, such as **Deleting**, doesn't block it, because OpenBot
can't tell that it deletes. To be sure nothing changes, use Read only.

On **Admin → Connectors**, for everyone's Bots, the switch is a setting of the kind itself:

- **Off** turns the kind off for everyone's Bots. Every action of that kind is blocked, and so is any
  action of that kind the connector adds later. Each row says so: **Covers actions added later**.
- **On** turns the kind back on. Each action of that kind follows its own setting under **Tools**
  again, as it was set before.

A kind that is off also stops a call that does that kind of thing, whatever kind its action is listed
under. Creating a calendar event is an Other change, but with guests it sends them invitations. With
**Sending** off, a Bot can still create an event for you alone, and can't create one that invites
people. OpenBot checks each call as it is made, so a change that was already waiting for approval when
the kind was turned off isn't made either, even if someone allows it afterwards.

Turning a kind off doesn't change any action's own setting, as Read only doesn't. Under **Tools**,
each action it blocks says **Blocked: Deleting is off** (or whichever kind), beside its own setting,
which applies again once the kind is back on. Read only and a kind turned off hold together: an action
either one blocks stays blocked.

On **Connectors** in the sidebar, for your own Bots, the switch sets each action instead:

- **Off** blocks every action of that kind for your Bots.
- **On** puts every one back to **Needs approval**, or **Always ask** where an admin set that.

Where only some of a kind are blocked, the row says **Some blocked** with how many, and the switch
stays on. Press it once to block them all, and again to put them all back. Your setting covers the
actions the connector has now.

The switch saves at once, through the same review as a Bot's change, without a card: you are making
the change yourself. Under the rows, a line says what changed, such as "Deleting is off for
everyone's Bots, including actions added later." If something changed between the review and the
save, OpenBot works the review out again once and saves that. Each action's own select stays for
anything finer.

| Where | Applies to | Off | On |
| --- | --- | --- | --- |
| **Admin → Connectors**, then the connector | Everyone's Bots | The kind is off: blocked for everybody, actions added later too | Each action's own setting |
| **Connectors** in the sidebar, then the connector | Your Bots | Blocked for your Bots | **Needs approval**, or **Always ask** where an admin set that |

On your own page, a row can't be switched, and says why, when something above it holds every one of
its actions: an admin who turned the kind off for everybody (**Turned off by your admin**), Read only
(**Blocked by Read only**), an admin who blocked them for everybody (**Set by your admin**), or an
admin who turned off personal rules. Where only some are held, the row says how many, and the switch
changes the rest. On Admin's page, Reads always stay switchable under Read only.

A Bot can do the same for you: "Turn off sharing for Google Calendar for everyone", or "Turn deleting
back on for everyone's Bots". It uses `manage_approval_rules` (`set_tool_permissions` with a
`group`), and asks on one card first. For everyone's Bots, a kind set to blocked or back to
**Members choose** is the kind's own setting, and the card says it covers actions the connector adds
later too.

## The move rule

Some Bots carry a rule marked as the move rule. Its row says: "This Bot asks before every change and
can't reach the web or apps until its move is confirmed or you remove this rule." Its behaviour is
shown greyed out and can't be changed. Someone who may change the Bot sees **Remove** beside it, in
the Bot's **Approvals** on the web and in **Custom rules** on the phone. This holds whether the
organization's custom rules are on or off.

## Answering a card

The card says what the Bot is about to do and where it goes: for a connector's action, the recipients,
channel or page it goes to, its subject or title, and the words it writes, read from the names of
the action's arguments, so a connector OpenBot has never seen reads the same way. Nothing is shown as
JSON. The first answer is picked to start with; only a click, a number key or the arrow keys pick
another, never the pointer passing over one, and a click lands on the answer it was aimed at even
when a screen reader or find in page has just moved the conversation to show the card.

A command shows the command itself, whole, and the heading says whose computer it runs on: "Run a
command on Scout's computer" is the Bot's own computer, never yours. A command in a folder on your
own computer names the folder.

A card that asks to share something private names who it goes to in its heading. Work given to
another person's Bot reads "Share your private information with Sam Rivera's Bot “Pipeline”". Under
it, a sentence says that Bot would do part of the work for you, and that Sam Rivera can read the
instructions it gets. The instructions are written for that Bot, so they show only when you press
**Show the instructions**. A post to a channel or a group conversation is named by where it goes, and
shows the text those people would read. The card reads the same in the web app, OpenBot Desktop and
OpenBot Mobile.

Under the heading, one sentence says why the card asks, in plain words: which kind of action it is,
which rule asks, or that Auto-review checked it against your request and your rules and wants you
to confirm it. Auto-review's own reasoning is written for a model, so it isn't on the card. OpenBot
keeps it with its record of the decision. Auto-review reads your message as you wrote it: your words, with
each file you attached named. It never gets a file's contents, so a picture you attached can't
stop it from reading your question.

Once you answer, the conversation goes on in front of you: the Bot's steps, its words and the next
card show as they happen, with no reload, for any Bot.

If the Bot is busy with something else in the conversation when you answer, it carries on from the step
once that is finished, and the conversation shows it working until then. **Stop** ends both: what is
already done stays done, and what isn't is left undone.

| Answer | What it does |
| --- | --- |
| **Allow once** | The Bot does it this time. The next one asks again. |
| **Allow for this conversation** | The Bot does it now, and does the same action again in this conversation without asking: the same Bot, the same tool, the same place and the same account. It covers the subagents the Bot starts for this conversation too, whichever of them asked. It doesn't reach another conversation, another Bot or another tool. It ends when you turn it off (the line above the message box says what is allowed, with **Turn off**) or delete the conversation. |
| **Always allow for this Bot** | The Bot does it now, and does the same action again in any conversation from now on without asking: the same Bot, the same tool (in your own browser, the same site) and the same account. Another Bot still asks. It is saved as one of your rules in Settings → Approvals, which names the Bot, and you can remove it there. The answered card says **Always allowed for** and the Bot's name. |
| **Deny** | The Bot doesn't do it, and is told you said no. |

A card offers only the answers OpenBot will take from you on that action, in the web app, OpenBot
Desktop, OpenBot Mobile and an approval card in Slack or Teams alike. Where an answer isn't there,
it's because you can't give it on that card:

- a link the Bot found (below), or something that asks every time;
- **Always allow for this Bot** when your admin switched **Custom rules** off for you;
- **Allow for this conversation** and **Always allow for this Bot** when your admin switched custom
  rules off for the whole organization, or in a shared conversation, where an approval covers one
  action;
- **Allow once** in a shared conversation you can read but not post in: you can stop the action
  there, not allow it.

A routine's or a check-in's subagents, and a Bot somebody else owns that yours hands work to, don't
share the conversation's answers: they still ask.

In a shared conversation only the person who asked the Bot gets the card; everyone else sees which
Bot is waiting on whom, with nothing to press.

Every action run under one of these answers is still on the audit trail. A conversation answer's
row says **Allowed for this conversation**.

**A link the Bot found itself** asks before the Bot opens it, with **Allow once**, **Allow all for
this website** and **Deny**, as Claude Cowork asks about a website. Allow all for this website lets
the Bot open links to that website (the same host name: `docs.example.com`, not
`www.example.com`) for the rest of the conversation without asking. A link to any other website
still asks, and nothing is saved past the conversation. A file a connector handed back as a download
link isn't a link the Bot found: opening it doesn't ask. The line above the message box says
**Opening links on** and the website, with **Turn off**. Where the tool is set to Always ask, or an
admin closed it, the card offers Allow once and Deny only.

A Bot can tell you what you allowed in a conversation, and turn one off for you, with
`manage_approval_rules` (`list_conversation_allows`, `remove_conversation_allow`): the same lines and
the same **Turn off** as above the message box. Turning one off only makes the Bot ask again, so it
follows your own approval settings rather than asking every time. No Bot can allow an action in a
conversation: only your answer on a card does that.

For Bot admin's changes, an allow reaches the same change in the same place only. Allowing a new
folder in **My bots** doesn't allow renaming one, or making one in the **Org library**, which asks
every time. Settings → Approvals names what each rule covers, such as "(create folder, My bots)".

Some changes ask every time and offer only **Allow once** and **Deny**: what an admin closed (below),
and OpenBot's own, such as a Bot admin change, a change that widens who can use something, or a
delete. An allow that stays is refused for them, and the refusal says who set it: "Your admin set
this" for an admin's, or the card's own reason for OpenBot's.

An allow reaches a kind of action only when it was given on that kind's card. "Always allow for this Bot" on
an ordinary click on a site does not let the Bot press that site's Send or Place your order button,
and a rule you type in Settings, or a team rule, doesn't open a kind either. A rule that asks or hands
off always applies.

## What asks

| What the Bot is about to do | How it is recognized |
| --- | --- |
| Pay, buy or move money: a payment, a checkout, a refund, a transfer or payout, placing an order, paying an invoice, running payroll, a paid plan | Payment words in what the action is and the names of the fields it fills, and on its page, never in what it writes. A transfer, payout, withdrawal, charge, order, purchase, paid invoice or order, payroll run, plan upgrade or change, or app subscription in a connector's tool name. A button labelled Transfer, Withdraw, Pay, Buy, Place your order, Complete purchase, Upgrade, Downgrade, Change plan, or Send with an amount, and Subscribe when its label or page is about a paid plan. |
| Change a password, two-factor setting or other credential, or security and sharing settings | Credential and security-setting words in a connector tool's name or in the names of the fields it fills (`UPDATE_USER_PASSWORD`, `CREATE_API_KEY`, a `new_password` field), never in what it writes: an email draft, a page or a post that mentions passwords or API keys is an ordinary change, or a send if it sends. In the browser, the field typed into, the button pressed and the page. For credentials the page is read by its address up to the path: a query string or fragment that carries a signature or a token (`X-Amz-Credential=`, `access_token=`) doesn't make an ordinary form a credentials page, while a password field, a Change password button or a `/security/2fa` page still does. |
| Delete something | Delete, trash, destroy, erase, purge, wipe or discard in a connector's tool name, or remove or archive as its action (removing a collaborator asks as sharing). Any connector tool its connector marks destructive, whatever it is called. A button labelled Delete, Move to trash, Empty trash, Discard, Erase or Destroy, or exactly Remove, Yes, remove or Remove permanently. |
| Send something to other people | Send, reply, forward, respond, notify, broadcast, invite, comment, a new message or a scheduled send in a connector's tool name, or a connector call addressed to someone's email address (a calendar event with attendees, for example). A button labelled Send, or exactly Comment or Reply. Cmd+Enter or Ctrl+Enter in the browser, and Enter in a box for writing a message, a reply or a comment. |
| Share something with other people | Share, sharing, a shared link, permissions, collaborators or granting access in a connector's tool name. A button labelled Share, Invite or Add people. |
| Post or publish something | Publish, tweet, repost or a release in a connector's tool name, posting something (a comment, a photo, a thread) or creating a post. A button labelled Post, Publish, Tweet, Repost or Go live. |

Each asks with Allow once, Allow for this conversation, Always allow for this Bot and Deny.

**One exception: changing a password or other credential on a website.** The Bot would type it into
a form, and only you have it, so no answer of yours can stand in for it. It is handed to you: the
card says it is yours to do, and offers **I did it myself** and **Don't do it**. A credential a connector's own
tool changes (rotating an API key, say) asks like everything else.

Apart from that, a step is yours to do only when somebody said so: a rule that hands it off, or an
admin who set its kind to **Members do it themselves**. OpenBot's own checks, Auto-review included,
never take **Allow once** off a card.

This reverses [#998](https://github.com/CopilotKit/OpenBot/pull/998), which made deleting, sending,
sharing and posting ask every time with Allow once and Deny only, and handed payments and account
changes to you. OpenBot opens these by default; closing them is the organization's call.

## What an admin can close

In the team edition, **Admin → Approvals → Actions that ask first** sets each kind for everybody:

| Setting | What members see |
| --- | --- |
| **Members choose** (the default) | Allow once, Allow for this conversation, Always allow for this Bot, Deny. |
| **Ask every time** | Allow once and Deny only. What members allowed before for that kind stops applying. |
| **Members do it themselves** | The card says it is theirs to do, with **I did it myself** and **Don't do it**. The Bot never does it. |

A team rule that asks or hands off also beats anything a member allowed, saved or for the
conversation. Turning **Let members set personal rules** off turns off members' conversation answers
too. Each change is on the audit trail.

You are asked once. A Bot OpenBot runs is told that OpenBot asks before these, so it doesn't put
its own approval card in front of OpenBot's (`ASKING_GUIDANCE` in `shared/bot-prompt.ts`). A tool
its connector marks destructive can be called anything, so its description, as the Bot is offered it, also
says that OpenBot asks before it runs on anything that was already there, and not on what the Bot
made in this conversation (`DESTRUCTIVE_TOOL_NOTE`). A remote Bot is told the same for
the connectors and tools OpenBot gives it, and told to ask you itself before one of its own tools does
something that cannot be undone, because its own tools don't go through this policy
(`BROUGHT_BOT_ASKING_GUIDANCE`).

They are recognized by what the action is called, never by what it carries. A document that says
"delete the old draft", a note about a purchase, or an email draft addressed to someone is an
ordinary change. In a connector's tool name the action is its first verb, so a word that only names what
it acts on doesn't count: marking a comment as spam, bookmarking or liking a post, editing a
comment, cancelling a scheduled send, listing archived mail or reading archive settings, or a
request sent with the web's POST method (`STRIPE_POST_V1_PLANS_OVERVIEW`). A button counts when its
label starts with the action ("Delete", "Yes, delete"), so opening a folder called Sent, a tab called
Posts or a list called Shared with me is browsing.

Archive asks as deleting because some connectors call their delete that: HubSpot deletes a contact with
`HUBSPOT_ARCHIVE_CONTACT`, and Gmail's archive takes mail out of the inbox. Unarchive is not archiving.

A connector can also say a tool destroys something, whatever it is named: an MCP server with the tool's
`destructiveHint` annotation, Composio with the same tag, and Arcade with its `destructive` flag.
OpenBot records that when it lists the connector's tools (`destructive` on `mcp_tools`), and such a tool
asks as deleting does. Composio tags `HUBSPOT_ARCHIVE_CONTACT` this way. An action a broker says
nothing about (no flag from Arcade, no label from Composio) is not destructive: it is an ordinary
change, which asks only when Ask before is at Every change or a rule says so.

## What doesn't ask

With Ask before at Risky changes, a Bot reads and makes ordinary changes without asking: drafting
an email, editing your documents, creating a calendar event for yourself, labelling mail, saving a
page, writing a file on its own computer.

**A step that only reads never asks**, at Every change too, in a conversation or a routine, for any
Bot: reading mail, a document or a file through a connector, opening a file a connector handed back, and a
command on the Bot's own computer that only reads. When a connector hands back a file as a download
link, as GitHub's and Google Drive's file reads and Gmail's attachments do through some
connections, OpenBot reads the file for the Bot and gives it the text: a text file, a PDF, or a
Word, Excel or PowerPoint file, up to 8 MB and the first 120,000 characters. A picture is shown to
the Bot as a picture. A file it can't read that way (a zip, a scan) keeps its link, and a Bot that
opens it is reading the connector's own answer, so that doesn't ask either. Commands that only read are
the ones Claude Code runs without asking: `ls`, `cat`, `head`, `tail`, `grep`, `find`, `wc`,
`diff`, `stat`, `du`, `pwd`, `echo`, `which`, `cd`, and `git status`, `log`, `diff` and `show`
([Claude Code permissions](https://code.claude.com/docs/en/permissions)). A command that writes to a
file (`>`), runs another command, or does anything else asks as before.

**What a Bot made in this conversation is its own new work.** When a Bot makes a page, a document, a
sheet, a file, an event, a draft, a record or a folder in one of your connectors, then changes or deletes
it later in the same conversation (fixing a heading, fitting a document on two pages, colouring a
sheet's rows, removing a draft it no longer needs), that doesn't ask: nothing you had is changed.
It holds for every connector and every Bot, connected Bots included, in a conversation you are watching and
in a routine or task nobody is watching, whether the Bot names the thing by its id or by its address.
What the Bot made is known from what the connector answered when it made it, never from what the Bot says.
The thing it was made in (a folder, a parent page, a calendar) stays yours.

It stops being the Bot's own once it reaches other people: sending, sharing or posting it asks as
always, and after that, deleting it asks too. A change that also names something of yours asks. In
another conversation it asks as before. Paying and account settings ask whatever the thing is. A
kind an admin closed, a rule that asks, Auto-review and Ask before at Every change still apply to
it. This is how Claude Code treats what it made in a session: its auto mode deletes "the exact jobs
Claude created earlier in the same session" and blocks destroying files "that existed before the
session" ([permission modes](https://code.claude.com/docs/en/permission-modes)).

A Bot's own computer is its scratch space. Writing and deleting files there, and the commands it
runs there, are not account actions and don't ask unless Ask before is at Every change, or
Auto-review or a rule says so. Reading a file there, or a command that only reads, doesn't ask at
Every change either. A folder on your own computer is different: the OpenBot desktop app
asks before every edit or command in it, and **Commands on your computer** in Settings → Approvals
can refuse commands there altogether. Settings → Approvals says this above its switches.

## When a Bot asks by itself

A Bot you connect can stop its own run to ask you to allow a tool before it uses it, as an agent
harness's own approval gate does. It isn't one of OpenBot's cards. The conversation says the Bot
**asks before it goes on**, with the tool it wants to use and what it would give it:

- **Allow** lets it go on.
- **Don't allow** tells it no.

Your answer goes to the Bot as the run's resume, the way AG-UI carries one. It isn't saved as a rule,
and nothing else is allowed by it. When the Bot gave the question a time limit and it has passed, the
card says it waited too long, and **Continue without it** lets it go on without the answer.

## What isn't recognized

- **A button with no label**, such as an icon with no accessible name. There is nothing to read.
- **Other keyboard sends**, such as Enter in a box whose label doesn't say it is for a message,
  or a mail app's own shortcut like Alt+S. Ctrl+Enter that only inserts a page break asks too.
- **A button labelled with another word**, such as Confirm or Done on its own, or Remove with more
  after it. Editors and filters use that for ordinary changes ("Remove filter", "Remove formatting").
- **A connector tool that names none of the words above and that its connector doesn't mark destructive**, such
  as one that trashes mail by changing its labels (`GMAIL_BATCH_MODIFY_MESSAGES` with the `TRASH`
  label). Turn on Auto-review, set Ask before to Every change, or add a rule, to cover it.

## A Bot's connectors (Bot admin)

Where your organization has Bot admin, each Bot has a **Connectors** tab: every connector the Bot uses,
one row each. A row shows the connector, what it is, and how many of its actions are on and how many ask
first ("4 of 5 actions on, 1 ask first").

Open a row to see the connector's actions, grouped **Read** and **Write**. Each action has one level:

- **Allowed**: runs without asking.
- **Ask first**: asks the person to confirm each time, with Allow once or Deny.
- **Off**: the Bot can't do this. If it tries, it's told no and carries on without it.

Press an action's level and pick another. There is nothing to save. The Bot's owner, a Bot admin or
an admin can change levels; everyone else who can use the Bot sees them.

**Defaults.** A connector added to a Bot starts with reads and ordinary changes Allowed; sending,
sharing, posting, paying, and changing sign-in or security settings Ask first; and deleting Off.

**Bots you already had keep what they did.** On a Bot from before Bot admin, nothing changes until
somebody sets a level: an action the Bot was given stays Allowed, and one it wasn't stays Off. Such
an action is marked **As before**. Where that differs from the default, its level menu offers
**Reset to default**, which sets the level a newly added connector gets.

**The organization's setting wins.** Where an admin set an action to Ask first or Off for every Bot,
that level holds on this Bot too. The action shows it with a lock and "Set by your admin for every
Bot". Allowed never loosens your own approval settings either: a Bot still asks where your rules or
the kinds of action above say it must.

**When a change holds.** From the Bot's very next action, in conversations already open too. The Bot
keeps the same list of actions for the whole conversation: an action turned Off stays on the list
and is refused when the Bot calls it.

**Add connector** lists the connectors your organization added that the Bot doesn't use yet. Press Add,
and the connector joins the Bot at its default levels, opened on the Connectors tab.

**Computer.** The same tab has one switch, **Private computer for this Bot**: each person gets their
own computer with a browser, used only by this Bot, and files and sign-ins stay between
conversations. It is the Bot's Isolated switch under another name.

You can also ask a Bot to do any of this: "set Gmail's Send email to Ask first on Deal Desk", or
"add HubSpot to Deal Desk". It shows the change on a card, before and after, and asks you first.

## Connector requests (Bot admin)

When a Bot doesn't have a connector a person needs, they ask for it from chat with **Request access** on
the Bot's card, and can say what they need it for.

**Who sees them.** The Bot's owner, its Bot admins and your organization's admins see the requests
in a **Requests** section on the Bot's **Connectors** tab, under its connectors, and on the Bot
admin home for every Bot they look after. Requests are grouped by connector: one row per connector on a Bot, with
what the first person said, who asked ("Omar Haddad and 2 others"), when, and whether anybody
marked it urgent. Under the rows, a line for each decision of the last 30 days says what was
decided, such as "Salesforce approved and added" or "Notion declined, Dev was told", with the note
they were given.

**Approve.** Only an organization admin can approve, because it reaches everyone in the
organization. Approving turns the connector on for the organization, adds it to the Bot, and sets every
action that changes something to **Ask first** on that Bot. Each person signs in to the connector with
their own account. For anybody else, Approve stays greyed out, with a sentence saying why and who
to ask.

**Decline.** The Bot's owner, a Bot admin or an admin can decline. Press **Decline**, add a note if
you want (up to 500 characters), and press **Decline** under the note. Nothing about the connector or the Bot
changes, and anybody can ask again later.

**Everybody who asked is told.** Approved or declined, each person who asked gets the outcome, with
the note if there was one, through push, email, or Slack or Teams, as their notification settings
say.

**Without a request.** A Bot admin can add a connector your organization already turned on from **Add
connector** on the same tab, without anyone asking first.

**From chat.** You can ask a Bot to do this too: "what connector requests are waiting for Deal Desk?",
"approve the Salesforce request for Deal Desk", or "decline Notion for Deal Desk and tell them to
use Confluence". Approving or declining shows a card first and asks you, with Allow once or Deny.
If you can't approve, the Bot says so and shows no card.
