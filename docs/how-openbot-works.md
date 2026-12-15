# How OpenBot works

OpenBot gives you Bots. A Bot is an AI teammate with a job, a memory and a computer. You talk to it,
it does the work, and it asks you before anything you would want to be asked about.

Everything else in OpenBot is one of eight things a Bot has. They come in four pairs, and each one
answers a single question.

| | Primitive | The question it answers |
| --- | --- | --- |
| **Works** | Conversations | How do I give it work? |
| | Routines | When does it work without being asked? |
| **Learns** | Memory | What does it know about me and my work? |
| | Skills | What does it know how to do? |
| **Uses** | Apps | Which of my services can it reach? |
| | Computer | Where does it browse, run commands and keep files? |
| **Answers to you** | Approvals | When does it stop and ask me? |
| | Activity | What did it do? |

If something in OpenBot is not on this list, it is a kind of one of these, or a setting of one.

## One request, start to finish

You write to your Bot:

> Every Monday, send my team last week's numbers from the sales sheet.

### 1. You ask in a conversation

A **conversation** is where you give a Bot work and where it reports back. You can write, talk, or
send a file. A conversation can hold more than one Bot, and each takes the part of the work that is
its job. A conversation can also be shared with other people: then its Bots work for the conversation,
everyone in it reads every reply, and a Bot there uses nobody's own accounts.

### 2. It becomes a routine

You said "every Monday", so the Bot makes a **routine**: work it starts by itself. Every routine has
the same four parts.

| Part | Choices |
| --- | --- |
| **What** | The instruction, in your words. |
| **Starts** | At a time, when something happens (a new email, a pull request), or now, once. A routine can have more than one start. |
| **Does** | Acts, within your approvals. Or only tells you what it found. |
| **Until** | You stop it. Or it is done, when you gave it an outcome to reach. |

This one starts every Monday, acts, and runs until you stop it. A routine with an outcome to reach is
what you would call a goal, and it shows its progress. A routine that only tells you is a proactive check, part of the Bot's Proactivity:
it watches something that keeps changing and raises what needs you.

A Bot's routines are one list, and each reads as a sentence:

- Every Monday at 9. Sends the sales numbers.
- When a pull request opens. Reviews it, until the release ships.
- Every day. Watches the launch brief and tells you.

A routine reports into the conversation you asked in. You make, change and stop routines by asking.
You can also make one on the Routines page, by answering the same four parts.

### 3. It checks its memory

**Memory** is what a Bot knows about you and your work: who is on your team, which sheet is "the
sales sheet", how you like numbers shown. Facts you add are shared with all your Bots. Facts a Bot
picks up while working stay with that Bot.

### 4. It follows a skill

A **skill** is a named way of doing a task, called with `/`. Here it is the report you approved last
month: the columns, the order, the tone of the email. A skill is made in one of three ways: you write
it, you show the Bot the task once and it records the steps, or OpenBot proposes one from your
conversations.

### 5. It reads the sheet through an app

An **app** is a service the Bot uses as you: Google Sheets, Gmail, Notion. You connect an app once,
on the Apps page.
The Bot never sees your sign-in. A service that takes a key gets it from your vault.

### 6. It opens the dashboard on its computer

One number lives on a website that has no app. The Bot has a **computer** with a browser, a command
line and files that stay between tasks. It signs in with a login from your vault, which fills the
page without the Bot reading it. When a page needs you, such as a passkey or a code on your phone, you take
control, do that step, and hand it back. Folders on your own machine that you let a Bot use are part
of its computer too.

### 7. It asks before it sends

**Approvals** decide when a Bot stops and asks. Sending, sharing, posting and deleting ask every
time. Paying is always handed to you. Everything else follows your rules: you can let ordinary
changes happen, or be asked about each one. The Bot shows what it is about to do, and you allow it
or not.

### 8. It is all on the record

**Activity** is the record of what a Bot did: what it read, changed and sent, what it was refused,
and what you approved. Approvals are the check before an action. Activity is the check after.

## The Bot itself

A Bot has a name and instructions that say what its job is. That is its **Setup**. You start with one
Bot, the Personal Assistant, which can do a bit of everything. Make another Bot when a job has its own
sources, its own schedule or its own rules. A Bot with one job builds memory and skills for that job,
so you explain it once.

### Moving a conversation to another Bot

A conversation with one Bot can go on with another. Right-click the conversation in the
list, or open the Bot's panel beside it and find **This conversation**, then choose **Move to…** and
pick the Bot. It moves at once.

You can also ask any Bot, built in or connected over AG-UI, for this conversation or for one you
name: "move this conversation to the Sales Bot", or "move my CEO talks conversation to the Sales
Bot". It shows a card with the conversation (when it isn't this one) and the Bot it found, and the
conversation moves only when you press **Move to** on it. The Bot never moves it by itself. If more
than one conversation matches the words you used, the Bot asks which one you mean.

The Bot you move it to gets everything said so far, and answers from then on with its own
instructions, apps and memory. This is how ChatGPT's **Move to project** and Claude's **Move chat**
work: the chat keeps its history and takes on the project's instructions and files.

- **Who can move it.** The person whose conversation it is: the first person in it. A conversation other people are in
  is a group conversation, which keeps its Bots (below).
- **Which Bots.** Any Bot you can use, your own or one shared with you or your team. A Bot you can't
  use isn't listed, and the server refuses it. A Bot connected over AG-UI is moved to exactly as a
  built-in one is.
- **Routines go with it.** A routine that posts into the conversation moves with it and runs as the
  Bot it moved to from then on, as a scheduled task in ChatGPT belongs to its chat. The card says how many
  go.
- **Proactive checks and goals stay.** They are the first Bot's own work, done with its apps. They
  stay with that Bot and report into your conversation with it from then on (OpenBot makes one if
  you have none).
- **Memory stays with each Bot.** The first Bot keeps what it knows, and the Bot it moved to answers with its
  own memory. It has everything said in the conversation as its history.
- **What stays put.** A group conversation keeps the Bots it began with, even one that has
  only one Bot left, and a task's conversation stays with the Bot doing the task. To talk to
  another Bot about it, begin a fresh one with that Bot.
- **A Bot still working.** A Bot still replying, or a routine still running there, must finish
  first: the server refuses the move until then. The menu and the card wait for it. Stop it to move
  the conversation now.
- **Files and the computer.** Files sent in the conversation go with it. What the first Bot made on
  its computer stays there: Bots that share your computer see it, and a Bot with its own computer
  keeps its files to itself.
- **On the record.** Every move is on the audit trail (`conversation.bot_changed`), with the
  routines that went with it and the proactive checks and goals that now report to the first Bot.

## Working with other people

A shared conversation holds people from your organization and the Bots they bring. Its Bots work for
the conversation, not for any one person in it, so they can't use anyone's own accounts, memory or
saved sign-ins. Ask one for something that is only yours ("check my inbox") and it says so and
suggests a conversation of your own. Shared conversations are offered to some people only, as the
person who runs your OpenBot chooses. An admin can turn them off for the whole organization in
**Admin → People → Working together → Shared conversations**.

- **Starting one.** In **New conversation**, add people to **To:** as well as Bots. From a group, open
  its **People** and choose **Start a shared conversation**. From a conversation with one Bot, choose
  **Add people** in its header. Either way a new conversation starts with everyone there plus the
  people you add, and the one you started from stays as it was. Nothing said before is copied in.
- **Asking a Bot.** Start your message with @ and the Bot's name. A Bot answers only when you name
  it, as in Slack and Microsoft Teams, so people can talk to each other without a Bot butting in. You
  can name several Bots in one message.
- **Mentioning a person.** The same @ list has the people in the conversation. Naming someone tells
  them about the message.
- **Watching.** Everyone sees a Bot's answer arrive as it is written, with the tools it uses. The
  header shows who has the conversation open, and a line above the box says who is typing.
- **Stopping, answering, approving.** The person who asked a Bot can stop its answer, answer its
  question and approve what it asks to do. Everyone else sees that it is waiting, and on whom, as in
  Claude in Slack and Microsoft Teams.
- **People and Bots.** Open **People** in the header to see everyone in it. Anyone in it can add a
  person or one of their own Bots. Adding a Bot first says what it will share. The person who started
  it, or a Bot's owner, can take a Bot out while another remains. A person taken out loses the
  conversation at once. The conversation says who added or took out whom, and who left, in a short
  line between the messages.
- **If you lose access.** When someone takes you out, or the conversation is deleted, it says you no
  longer have access. To get back in, ask someone in it to add you again.
- **Asking a Bot to do it.** Any Bot, built in or connected over AG-UI, can start a shared
  conversation for you, add or remove a person or a Bot, and stop, answer or approve a turn you
  asked for. Each shows a card, and a change waits for you to approve it on the card.

## Your vault

The eight are things a Bot has. The **vault** is yours. It holds your saved logins and your keys, and
a Bot never sees what is in it: OpenBot fills the page or signs the app in, and the secret stays out
of the conversation and out of memory.

Apps and the computer both draw on the vault, and neither keeps secrets of its own. There is one
place to look for a secret, to change it and to remove it.

### Fill a sign-in from 1Password

When a Bot asks you to sign in to a site, the sign-in form can fill your login from 1Password
instead. Only OpenBot Desktop offers this. It uses the 1Password app on your computer, and it starts
on Macs with Apple silicon running macOS 12 or later.

This is off by default. OpenBot Desktop shows **Fill from 1Password** only when the environment
variable `OPENBOT_DESKTOP_ONEPASSWORD` is `1` or `true` for the app. An app you open from Finder or
the Dock does not read your shell's variables. To turn it on for that app, run this command in
Terminal, then quit OpenBot Desktop and open it again:

```sh
launchctl setenv OPENBOT_DESKTOP_ONEPASSWORD 1
```

The setting lasts until you log out or restart your Mac. To turn it off, run
`launchctl unsetenv OPENBOT_DESKTOP_ONEPASSWORD` and open the app again. OpenBot Desktop reads the
variable once, when it starts. While it is off, the sign-in form does not offer 1Password, the
1Password helper never starts, and the menu has no 1Password item. When you run the app from a
terminal, `OPENBOT_DESKTOP_ONEPASSWORD=1` before the command is enough.

Before the first fill, open 1Password and turn on Settings → Developer → Integrate with 1Password
SDKs. Choose **Fill from 1Password** on the sign-in form. Then:

1. OpenBot Desktop opens its own window. It names the site and the OpenBot that asks, and asks
   which 1Password account to use. It asks 1Password nothing until you choose to continue there.
2. OpenBot Desktop asks 1Password for the logins it holds for that site. 1Password asks you to
   approve. If 1Password refuses, the window says so and what to do.
3. You pick one login. Only logins saved for the same site are offered. A website you set to Never
   autofill in 1Password is not offered.
4. OpenBot Desktop asks you to confirm each fill.
5. OpenBot Desktop fills the sign-in itself. The page never sees your password, only whether the
   sign-in worked. If OpenBot Desktop sent the login but couldn't read the answer, the page says so.
   Check the sign-in before you try again.

OpenBot never saves a username or a password from 1Password, even when your Password manager is on.
If you do not finish, nothing is filled.

If several fills end without a fill in a short time, OpenBot Desktop pauses fills from 1Password.
Only fills that you end count: you cancel, do not confirm, or do not answer in time. A fill that
fails because OpenBot Desktop or 1Password could not do its part does not count. To start fills
again, choose **Allow 1Password Fills Again** in the OpenBot Desktop menu. The pause also ends by
itself after an hour.

OpenBot Desktop keeps, on your computer, the name of the 1Password account you last continued
with, so the window can suggest it next time.

When you pick a login, you can choose to remember it for that site. If the sign-in works, OpenBot
Desktop puts that login first next time you use the same 1Password account. It keeps only the
account name and which vault and item you chose, never the password. You still confirm each fill.
It remembers only while your Password manager is on, and **Forget** removes it.

## Two scopes, and a third for teams

Each primitive can be set in two places, and nowhere else:

- **Every Bot**: your default. An app you connect, a skill you write, a rule you set. What you make
  and come back to (Routines, Memory, Skills and Apps) is in the main menu beside
  Bots. What you set once (Computer, Approvals, Activity) is in Settings.
- **This Bot**: what one Bot has that the others don't, or what it is kept from. These are on the
  Bot's page.

OpenBot for a team adds one scope above these:

- **Everyone**: what an admin sets for the whole team. The same eight primitives, with the admin
  deciding what people and their Bots may use. Admin groups its pages by them, in the same order,
  then Vault, then the team itself.

There is nothing in the team edition that is a ninth primitive. People, sign-in and policy are how an
admin sets the eight for everyone.

## Where you find each one

The eight keep one order wherever they are listed: on a Bot's page, in Settings, in Admin and in
these docs. The order is not a quota. A list shows a primitive only when there is something to set
there:

- **Conversations** has nothing to configure. It is where the work happens, so it leads the docs and
  is not a settings row.
- **Activity** for one Bot opens from the Bot's page itself, beside what it is working on, and is not
  a settings row either.
- **Memory** is listed only where OpenBot offers it. The personal edition does not yet.

| Primitive | Holds | Every Bot | This Bot | No longer a separate name |
| --- | --- | --- | --- | --- |
| Conversations | One Bot or several, messages, voice, files and results | The sidebar | The Bot's page | channel, group, chat |
| Routines | One list. Each has what, starts, does and until | Routines, in the main menu | Routines | Goals, Check-ins, responsibilities, triggers |
| Memory | Facts about you, facts a Bot learned, which apps it learns from | Memory, in the main menu | Memory | Capabilities |
| Skills | Skills you wrote, skills you taught, skills OpenBot proposed and their review | Skills, in the main menu | Skills | Learning, What it can do, Skills and access |
| Apps | Connected accounts and their tools | Apps, in the main menu | Apps | Plugins, Connections, connected accounts |
| Computer | Browser, files, commands, and folders on your machine where OpenBot Desktop runs OpenBot on it (not on a server, or OpenBot Desktop connected to one) | Settings → Computer | Computer | Browsers, This computer |
| Approvals | What always asks, your rules, auto-review | Settings → Approvals | Approvals | Approval rules, "Ask before making changes" |
| Activity | Everything allowed, refused and failed | Settings → Activity, or Admin → Activity for a team | The Bot's page | Audit |

The names in the last column may stay as labels inside a page, and "goal" and "proactive check" stay as
words a Bot uses in conversation. They stop being places of their own. Teach a Bot stays as the page
where you record a task; the skills it makes are listed under Skills.

The vault sits beside the eight, in your settings. It replaces Saved logins, Passwords, Keys and
Credentials as separate places.

## Rules for adding to OpenBot

1. A new feature is described as a kind of one of the eight. If it can't be, it needs a strong case
   to become a ninth.
2. One question has one answer. Two pages never answer the same question at the same scope.
3. The order is fixed: Conversations, Routines, Memory, Skills, Apps, Computer, Approvals, Activity.
   A list may leave one out. It never reorders them or adds a row with nothing to set.
4. One word per thing, in the app, in the docs and in the copy glossary.

## Open decisions

- **A goal with several starts.** Today a goal can have several triggers and a routine that runs it.
  Here that is one routine with several starts. Check it against goals people have made.
- **Storage for routines.** Routines, goals and proactive checks are three systems today. This page unifies
  what a person sees. Whether the storage merges is a separate decision.
- **One editor for skills.** A skill you wrote, a skill you taught and a skill OpenBot proposed each
  open in their own editor today. They are one list; whether they become one editor is not decided.
- **The vault in the team edition.** An admin's shared credentials are Admin → Vault, apart from
  your own. Whether they become the "everyone" scope of one vault is not decided.
