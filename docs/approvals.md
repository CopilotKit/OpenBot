# Approvals

## Why a Bot asks you first

A Bot asks you first, on a card, before some actions. What asks is decided in this order, and the first answer wins:

1. **Kinds of action.** Deleting, sending to other people, sharing, posting, paying, and changing a
   password or account settings ask, in every edition, whatever your own switch says. They are open
   by default: you can allow each one once, for the conversation, or always. An admin can close a
   kind for everybody (see [What an admin can close](#what-an-admin-can-close)).
2. **Rules.** Yours, the admin's in the team edition, and what you allowed for this conversation.
   The strictest one that matches wins, so a team rule that asks beats anything you allowed.
3. **Auto-review**, when you or the admin turn it on.
4. **Ask before**, your own setting in Settings → Approvals: **Risky changes** unless you choose
   **Every change**, in both editions. Onboarding's preferences offer the same **Ask before** row,
   with the same two choices. Ask before chooses what would ask, not who answers: in Manual you
   do, and in Auto OpenBot's safety check answers the routine edits Every change adds.

When a Bot turns down one of your safety settings for you (Ask before to Risky changes,
Auto-review off, Commands on your computer to Always allow, Approval mode to Auto), it asks you on
a card every time, showing before and after, and it never does so in a routine. Turning a setting
up follows your settings like any other change.

A task started from something proactivity found asks before every change, whatever the above says.

Around these sit two settings of your own: your [approval mode](#approval-mode-manual-or-auto),
which decides who gives the go-ahead for what would ask, and [what you set for one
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

Auto is on by default for one person and for teams. On an enterprise plan it is off until an admin
turns it on, as in Claude Cowork. In the team edition, **Admin → Approvals** sets the **Default mode
for members**, and **Let members use Auto mode** turns Auto off for everybody. While
it is off, everybody's Bots ask on a card, your own Approval mode row is greyed out and says an
admin turned Auto off, and choosing Auto is refused.

A Bot can read and change these for you: `update_my_settings` (`approvals.mode`) for your own mode,
and, for an admin, `manage_approval_rules` with `settings` (`defaultMode`, `autoModeAvailable`).

## One action at a time

On an app's page (**Apps**, then the app), each action in **Tools** has a select of its own. It
holds for every one of your Bots, as Claude Cowork's tool permissions do:

| Setting | What it does |
| --- | --- |
| **Always allow** | Your Bots use it without asking, and without Auto's safety check. It never lifts deleting, sharing, paying, sign-in details or security settings: those still ask. |
| **Needs approval** (the default) | Follows your approval mode, as above. |
| **Always ask** | Asks on a card every time, in every mode, with Allow once and Deny only. |
| **Blocked** | Your Bots never use it. A Bot that tries is told you blocked it. |

While an admin has **Let members set personal rules** off, the selects are greyed out: an action
you set to Always ask or Blocked still holds, and one set to Always allow doesn't apply until
personal rules are back on.

In the team edition an admin can set an action for everybody, on the app's page in **Admin → Apps**,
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
mode**, **Always allowed for this action**, **Blocked for this action**, or **Asked a person first:
set to always ask**.

## Answering a card

The card says what the Bot is about to do and where it goes: for an app's action, the recipients,
channel or page it goes to, its subject or title, and the words it writes, read from the names of
the action's arguments, so an app OpenBot has never seen reads the same way. Nothing is shown as
JSON. The first answer is picked to start with; only a click, a number key or the arrow keys pick
another, never the pointer passing over one, and a click lands on the answer it was aimed at even
when a screen reader or find in page has just moved the conversation to show the card.

A command shows the command itself, whole, and the heading says whose computer it runs on: "Run a
command on Scout's computer" is the Bot's own computer, never yours. A command in a folder on your
own computer names the folder.

Under the heading, one sentence says why the card asks, in plain words: which kind of action it is,
which rule asks, or that Auto-review checked it against your request and your rules and wants you
to confirm it. Auto-review's own reasoning is written for a model, so it isn't on the card. OpenBot
keeps it with its record of the decision. Auto-review reads your message as you wrote it: your words, with
each file you attached named. It never gets a file's contents, so a picture you attached can't
stop it from reading your question.

Once you answer, the conversation goes on in front of you: the Bot's steps, its words and the next
card show as they happen, with no reload, for any Bot.

| Answer | What it does |
| --- | --- |
| **Allow once** | The Bot does it this time. The next one asks again. |
| **Allow for this conversation** | The Bot does it now, and does the same action again in this conversation without asking: the same Bot, the same tool, the same place and the same account. It doesn't reach another conversation, another Bot or another tool. It ends when you turn it off (the line above the message box says what is allowed, with **Turn off**) or delete the conversation. |
| **Always allow for this Bot** | The Bot does it now, and does the same action again in any conversation from now on without asking: the same Bot, the same tool (in your own browser, the same site) and the same account. Another Bot still asks. It is saved as one of your rules in Settings → Approvals, which names the Bot, and you can remove it there. The answered card says **Always allowed for** and the Bot's name. |
| **Deny** | The Bot doesn't do it, and is told you said no. |

Every action run under one of these answers is still on the audit trail. A conversation answer's
row says **Allowed for this conversation**.

**A link the Bot found itself** asks before the Bot opens it, with **Allow once**, **Allow all for
this website** and **Deny**, as Claude Cowork asks about a website. Allow all for this website lets
the Bot open links to that website (the same host name: `docs.example.com`, not
`www.example.com`) for the rest of the conversation without asking. A link to any other website
still asks, and nothing is saved past the conversation. The line above the message box says
**Opening links on** and the website, with **Turn off**. Where the tool is set to Always ask, or an
admin closed it, the card offers Allow once and Deny only.

A Bot can tell you what you allowed in a conversation, and turn one off for you, with
`manage_approval_rules` (`list_conversation_allows`, `remove_conversation_allow`): the same lines and
the same **Turn off** as above the message box. Turning one off only makes the Bot ask again, so it
follows your own approval settings rather than asking every time. No Bot can allow an action in a
conversation: only your answer on a card does that.

An allow reaches a kind of action only when it was given on that kind's card. "Always allow for this Bot" on
an ordinary click on a site does not let the Bot press that site's Send or Place your order button,
and a rule you type in Settings, or a team rule, doesn't open a kind either. A rule that asks or hands
off always applies.

## What asks

| What the Bot is about to do | How it is recognized |
| --- | --- |
| Pay, buy or move money: a payment, a checkout, a refund, a transfer or payout, placing an order, paying an invoice, running payroll, a paid plan | Payment words in what the action is and the names of the fields it fills, and on its page, never in what it writes. A transfer, payout, withdrawal, charge, order, purchase, paid invoice or order, payroll run, plan upgrade or change, or app subscription in an app's tool name. A button labelled Transfer, Withdraw, Pay, Buy, Place your order, Complete purchase, Upgrade, Downgrade, Change plan, or Send with an amount, and Subscribe when its label or page is about a paid plan. |
| Change a password, two-factor setting or other credential, or security and sharing settings | Credential and security-setting words in an app tool's name or in the names of the fields it fills (`UPDATE_USER_PASSWORD`, `CREATE_API_KEY`, a `new_password` field), never in what it writes: an email draft, a page or a post that mentions passwords or API keys is an ordinary change, or a send if it sends. In the browser, the field typed into, the button pressed and the page. For credentials the page is read by its address up to the path: a query string or fragment that carries a signature or a token (`X-Amz-Credential=`, `access_token=`) doesn't make an ordinary form a credentials page, while a password field, a Change password button or a `/security/2fa` page still does. |
| Delete something | Delete, trash, destroy, erase, purge, wipe or discard in an app's tool name, or remove or archive as its action (removing a collaborator asks as sharing). Any app tool its app marks destructive, whatever it is called. A button labelled Delete, Move to trash, Empty trash, Discard, Erase or Destroy, or exactly Remove, Yes, remove or Remove permanently. |
| Send something to other people | Send, reply, forward, respond, notify, broadcast, invite, comment, a new message or a scheduled send in an app's tool name, or an app call addressed to someone's email address (a calendar event with attendees, for example). A button labelled Send, or exactly Comment or Reply. Cmd+Enter or Ctrl+Enter in the browser, and Enter in a box for writing a message, a reply or a comment. |
| Share something with other people | Share, sharing, a shared link, permissions, collaborators or granting access in an app's tool name. A button labelled Share, Invite or Add people. |
| Post or publish something | Publish, tweet, repost or a release in an app's tool name, posting something (a comment, a photo, a thread) or creating a post. A button labelled Post, Publish, Tweet, Repost or Go live. |

Each asks with Allow once, Allow for this conversation, Always allow for this Bot and Deny.

**One exception: changing a password or other credential on a website.** The Bot would type it into
a form, and only you have it, so no answer of yours can stand in for it. It is handed to you: the
card says it is yours to do, and offers **I did it myself** and **Don't do it**. A credential an app's own
tool changes (rotating an API key, say) asks like everything else.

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
its app marks destructive can be called anything, so its description, as the Bot is offered it, also
says that OpenBot asks before it runs on anything that was already there, and not on what the Bot
made in this conversation (`DESTRUCTIVE_TOOL_NOTE`). A remote Bot is told the same for
the apps and tools OpenBot gives it, and told to ask you itself before one of its own tools does
something that cannot be undone, because its own tools don't go through this policy
(`BROUGHT_BOT_ASKING_GUIDANCE`).

They are recognized by what the action is called, never by what it carries. A document that says
"delete the old draft", a note about a purchase, or an email draft addressed to someone is an
ordinary change. In an app's tool name the action is its first verb, so a word that only names what
it acts on doesn't count: marking a comment as spam, bookmarking or liking a post, editing a
comment, cancelling a scheduled send, listing archived mail or reading archive settings, or a
request sent with the web's POST method (`STRIPE_POST_V1_PLANS_OVERVIEW`). A button counts when its
label starts with the action ("Delete", "Yes, delete"), so opening a folder called Sent, a tab called
Posts or a list called Shared with me is browsing.

Archive asks as deleting because some apps call their delete that: HubSpot deletes a contact with
`HUBSPOT_ARCHIVE_CONTACT`, and Gmail's archive takes mail out of the inbox. Unarchive is not archiving.

An app can also say a tool destroys something, whatever it is named: an MCP server with the tool's
`destructiveHint` annotation, Composio with the same tag, and Arcade with its `destructive` flag.
OpenBot records that when it lists the app's tools (`destructive` on `mcp_tools`), and such a tool
asks as deleting does. Composio tags `HUBSPOT_ARCHIVE_CONTACT` this way. An action a broker says
nothing about (no flag from Arcade, no label from Composio) is not destructive: it is an ordinary
change, which asks only when Ask before is at Every change or a rule says so.

## What doesn't ask

With Ask before at Risky changes, a Bot reads and makes ordinary changes without asking: drafting
an email, editing your documents, creating a calendar event for yourself, labelling mail, saving a
page, writing a file on its own computer.

**What a Bot made in this conversation is its own new work.** When a Bot makes a page, a document, a
sheet, a file, an event, a draft, a record or a folder in one of your apps, then changes or deletes
it later in the same conversation (fixing a heading, fitting a document on two pages, colouring a
sheet's rows, removing a draft it no longer needs), that doesn't ask: nothing you had is changed.
It holds for every app and every Bot, connected Bots included, in a conversation you are watching and
in a routine or task nobody is watching, whether the Bot names the thing by its id or by its address.
What the Bot made is known from what the app answered when it made it, never from what the Bot says.
The thing it was made in (a folder, a parent page, a calendar) stays yours.

It stops being the Bot's own once it reaches other people: sending, sharing or posting it asks as
always, and after that, deleting it asks too. A change that also names something of yours asks. In
another conversation it asks as before. Paying and account settings ask whatever the thing is. A
kind an admin closed, a rule that asks, Auto-review and Ask before at Every change still apply to
it. This is how Claude Code treats what it made in a session: its auto mode deletes "the exact jobs
Claude created earlier in the same session" and blocks destroying files "that existed before the
session" ([permission modes](https://code.claude.com/docs/en/permission-modes)).

A Bot's own computer is its scratch space. Writing, reading and deleting files there, and the
commands it runs there, are not account actions and don't ask unless Ask before is at Every
change, or Auto-review or a rule says so. A folder on your own computer is different: the OpenBot desktop app
asks before every edit or command in it, and **Commands on your computer** in Settings → Approvals
can refuse commands there altogether. Settings → Approvals says this above its switches.

## When a Bot asks by itself

A Bot you connect can stop its own run to ask you something, as an agent harness's own approval
gate does: before it uses one of its tools, to confirm a step, or to ask you to fill something in.
OpenBot turns each of these into an approval, so it is asked on the same card as any other, saved,
and listed under **Needs you** until you answer, even after you close the conversation or when a
routine asked it.

- **Before one of its tools.** The card sits at that step of the conversation, with the tool and what
  the Bot would give it, and offers the answers that tool's approval rules allow: **Allow once**,
  **Allow for this conversation**, **Always allow** for this Bot's tool, and **Deny**. An admin's
  rule still wins.
- **A yes or no.** The card sits where the Bot stopped, with its question, and offers **Allow once**
  and **Deny**.
- **Something to fill in.** The card holds a short form built from what the Bot asked for: text,
  numbers, a choice, a yes or no you switch on or off. A field marked with a star must be filled in. **Send answer** checks
  each field first and says which one doesn't fit; **Don't answer** tells the Bot you didn't answer.
  When the Bot asks for something the card can't show as a form, it says so, and offers only
  **Don't answer**.

The Bot writes its own title, description and field names, so the card reads in its words. When the
Bot gave the question a time limit and it has passed, the card says the Bot stopped taking an answer,
and offers only **Deny**.

Under **Needs you**, a yes or no is answered on its row with the same buttons. A question to fill in
shows **Answer**, which opens the conversation at its card.

## What isn't recognized

- **A button with no label**, such as an icon with no accessible name. There is nothing to read.
- **Other keyboard sends**, such as Enter in a box whose label doesn't say it is for a message,
  or a mail app's own shortcut like Alt+S. Ctrl+Enter that only inserts a page break asks too.
- **A button labelled with another word**, such as Confirm or Done on its own, or Remove with more
  after it. Editors and filters use that for ordinary changes ("Remove filter", "Remove formatting").
- **An app tool that names none of the words above and that its app doesn't mark destructive**, such
  as one that trashes mail by changing its labels (`GMAIL_BATCH_MODIFY_MESSAGES` with the `TRASH`
  label). Turn on Auto-review, set Ask before to Every change, or add a rule, to cover it.
