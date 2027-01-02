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
| **Uses** | Connectors | Which of my services can it reach? |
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

When a Bot asks one written question in the web app or OpenBot Desktop, it appears inside the
message box. Type your reply there and press **Send answer** (on a phone, the arrow). If the Bot
offers choices, select one in the card above the message box or write your own answer there. For
multiple questions, press **Next** to move through them. Press **Dismiss question** to put the
question aside and keep writing a new message.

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
picks up while working stay with that Bot. Ask a Bot what it remembers about you in a conversation of
your own: it [shows your memories only to you](#what-a-bot-shows-only-to-you).

### 4. It follows a skill

A **skill** is a named way of doing a task. Here it is the report you approved last month: the
columns, the order, the tone of the email. A skill is made in one of three ways: you write it, you
show the Bot the task once and it records the steps, or OpenBot proposes one from your conversations.

Every Bot sees the title and one-liner of each skill it can use: yours, the ones on the Bot, the
ones your admin wrote for everyone, and the ones [Automatic Learning](automatic-learning.md)
learned. When two have the same name, yours and the Bot's come before a learned one. When a task
fits one, the Bot reads that skill's instructions and
follows them, without being asked, so a skill's one-liner should say when to use it. To pick a skill
yourself, type `/` and choose it. A Bot you connect from elsewhere gets the same list and the same
way to read a skill.

Your own skills reach the Bots you own, new skills and new Bots included, and your own conversations
with any of your Bots offer them. To keep a skill off one Bot, switch it off under
**Your skills** on that Bot's **Skills** page: it stays off, in your own conversations with that Bot
too, until you switch it on again. Your skills reach by themselves only the Bots nobody else uses.
On a Bot you share, publish or give your team, the people who use it get a skill of yours only once
you switch it on there, and a Bot that starts being shared stops giving them the skills it got by
itself. What each skill was on each Bot before this came in is kept.

To see which Bots use a skill of yours, open it on **Skills** (under **Plugins** in the sidebar):
each of your Bots has a switch there. The list says how many Bots use each skill ("All Bots",
"2 of 5 Bots"). The skills your admin wrote for everyone are the admin's to assign.

### 5. It reads the sheet through a connector

A **connector** is a service the Bot uses as you: Google Sheets, Gmail, Notion. You connect it once,
on the Connectors page.
The Bot never sees your sign-in. A service that gives you an API key gets it with its connector, on the
Connectors page: see [Where keys go](using-openbot.md#where-keys-go).

### 6. It opens the dashboard on its computer

One number lives on a website that has no connector. The Bot has a **computer** with a browser, a command
line and files that stay between tasks. It signs in with a login from your vault, which fills the
page without the Bot reading it. When a page needs you, such as a passkey or a code on your phone, you take
control, do that step, and hand it back. Folders on your own machine that you let a Bot use are part
of its computer too.

### 7. It asks before it sends

**Approvals** decide when a Bot stops and asks. Sending, sharing, posting and deleting ask every
time. Paying is always handed to you. Everything else follows your rules: you can let ordinary
changes happen, or be asked about each one. The Bot shows what it is about to do, and you allow it
or not. In Auto mode (on by default, except on an enterprise plan), OpenBot's safety check gives
the go-ahead for safe sends and posts instead,
and you can set one connector action to always allow, always ask or never run (see
[Approvals](approvals.md#approval-mode-manual-or-auto)). For work you don't want to be stopped for, you
can let one conversation or one Bot [skip approvals](approvals.md#skip-approvals). The conversation
says so the whole time, and the most serious actions still ask.

### 8. It is all on the record

**Activity** is the record of what a Bot did: what it read, changed and sent, what it was refused,
and what you approved. Approvals are the check before an action. Activity is the check after.

## The Bot itself

A Bot has a name and instructions that say what its job is. That is its **Setup**. You start with one
Bot, the Personal Assistant, which can do a bit of everything. Make another Bot when a job has its own
sources, its own schedule or its own rules. A Bot with one job builds memory and skills for that job,
so you explain it once.

### Instructions & skills

Where Bot Admin is on, a Bot's page has an **Instructions & skills** tab: the files that make the Bot
what it is, as a folder you can open. The **determined/** folder is written by the Bot's admins and
applies to everyone who talks to the Bot.

- **INSTRUCTIONS.md** is the Bot's standing instructions: its job, its tone, what it must always or
  never do. Open it, press **Edit**, change the text and save.
- **skills/** holds one folder per skill. A skill is the instructions for one kind of job, in its
  **SKILL.md**, with any files that job works from beside it, such as a PDF or a template. The Bot
  reads a skill's name and description first and opens the rest only when the job comes up. This is
  how skills work in Claude and ChatGPT too. **New skill in determined/** adds one: a name, when to
  use it, its instructions, and any files.

A saved change reaches the Bot's next conversation; a conversation already under way keeps going as
it started. Some skills are shared by several Bots. Editing one of those gives this Bot its own
copy, says so before you save, and leaves the other Bots' copy as it was. A Bot set up in a file that
the deployment owns shows its instructions without **Edit**, and says where to change them.

Who may change them follows your role on the Bot (see "Roles on a Bot (Bot Admin)" in
[coworkers.md](coworkers.md)): its owner, its Bot admins and the organization's admins edit; a User
reads the same files and downloads them, with no **Edit**, **Delete** or **New skill**.

You can also ask the Bot to do it: "add a line to the Sales Bot's instructions", or "write a skill
for our weekly pipeline review". It shows the lines that change on an approval card first, and
deleting a file asks every time.

### Moving a conversation to another Bot

A conversation with one Bot can go on with another. Right-click the conversation in the
list, or open the Bot's panel beside it and find **This conversation**, then choose **Move to…** and
pick the Bot. It moves at once. In the new design, a subthread's **Subthread options**, and its row's
options in the list, have **Move to…**. A Bot's main chat, your one chat with it, is never moved or
deleted; its subthreads are.

You can also ask any Bot, built in or connected over AG-UI, for this conversation or for one you
name: "move this conversation to the Sales Bot", or "move my CEO talks conversation to the Sales
Bot". It shows a card with the conversation (when it isn't this one) and the Bot it found, and the
conversation moves only when you press **Move to** on it. The Bot never moves it by itself. If more
than one conversation matches the words you used, the Bot asks which one you mean.

The Bot you move it to gets everything said so far, and answers from then on with its own
instructions, connectors and memory. This is how ChatGPT's **Move to project** and Claude's **Move chat**
work: the chat keeps its history and takes on the project's instructions and files.

- **Who can move it.** The person whose conversation it is: the first person in it. A conversation other people are in
  is a group conversation, which keeps its Bots (below).
- **Which Bots.** Any Bot you can use, your own or one shared with you or your team. A Bot you can't
  use isn't listed, and the server refuses it. A Bot connected over AG-UI is moved to exactly as a
  built-in one is.
- **Routines go with it.** A routine that posts into the conversation moves with it and runs as the
  Bot it moved to from then on, as a scheduled task in ChatGPT belongs to its chat. The card says how many
  go.
- **Proactive checks and goals stay.** They are the first Bot's own work, done with its connectors. They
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
the conversation, not for any one person in it, so they don't use anyone's memory or saved sign-ins.
When you ask a Bot for something that is only yours ("check my inbox"), it uses your own connectors
and shows the answer to you first (your own connectors, below). Everyone in your organization can
start and join shared conversations. Your admin can turn them off for the whole organization
(below), and the person who runs your OpenBot can turn them off for everyone on it. If you don't see
them, one of the two turned them off. Only people in your organization can be in one: somebody from
another organization can't be added, even if they use the same OpenBot. The personal edition has
none.

- **Starting one.** Press **New conversation** at the top of the conversation list and add people to
  **To:** as well as Bots, then send your first message. From a group, press the number of people at
  the top (**3 people**, say); in **People in this group**, press **Start** beside **Start a shared
  conversation**. From a conversation with one Bot, press **Add people** in its header. Either way,
  **To:** fills with its people and Bots; add anyone else, then send. The one you started from stays
  as it was, and nothing said there is copied in: a shared conversation starts empty.
- **Alone in your organization.** While nobody else is in your organization, there's nobody to add:
  **Add people**, **Start a group** and **Add someone** don't show, and **To:** offers only Bots.
  They show once a second person joins your organization. Shared conversations you're already in
  stay, if your organization shrinks to one again.
- **Finding it.** A shared conversation is listed under each of its Bots, among that Bot's
  subthreads, newest first, and under **You're driving** when you show only those. Press it to open
  it. Until it has a name or anybody's first words, it is called by who else is in it, then you
  ("Jordan Rivera, General Assistant, and you"), as Slack and Microsoft Teams name a group chat. A
  group of several Bots and nobody else is called the same way, by its other Bots, older groups too.
  Search finds it by the name of anybody in it, person or Bot: type "Jordan" and it is there, under
  the title the list gives it. To see only the conversations you share with others, open search and tick **Shared**
  under **Show only**, in a browser or on your phone.
- **Asking a Bot.** Start your message with @ and the Bot's name. A Bot answers only when you name
  it, as in Slack and Microsoft Teams, so people can talk to each other without a Bot butting in. You
  can name several Bots in one message. A message that names no Bot is for the people, unless you're
  alone in it with one Bot: then that Bot answers.
- **Mentioning a person.** The same @ list has the people in the conversation. Naming someone tells
  them about the message. In OpenBot's new look, the box says **Message the group** once someone
  else is in it, and **@** beside **+** at its foot (**Mention someone**, in the **+** menu too)
  opens the list, people first, then Bots.
- **Attaching files.** Attach files to your message as in a conversation of your own, up to 8 at a
  time, with the same size limits and checks. They go with your message for everyone in the
  conversation to open, and are listed in its **Files and links**. Each Bot your message names reads
  them as your files; a message that names no Bot shares them with the people only. As in Slack and
  Microsoft Teams, someone who leaves or is taken out can't open them any more, nor any link to them
  they kept. In the new look each file shows under its message as a row: press it to view the file,
  or the arrow beside it to download it. Where your OpenBot doesn't take files in shared
  conversations yet, **+** says so in place of **Attach a file**, and a file dropped on the box is
  turned away with the same reason.
- **Unread.** When someone else writes in a shared conversation, a person or a Bot, its name turns
  bold in everyone else's conversation list until they open it, as a channel does in Slack. Your own
  message never makes it bold, whichever device you write from. A message from a person only turns
  it bold: it adds to no count and sends no notification. Only a mention notifies you, and only a
  mention gets a count: the number beside the conversation's name is how many messages mentioned
  you since you last opened it, as Slack shows a count only for a mention. Opening the conversation
  on any of your devices clears the count and the bold name everywhere. Your own messages never
  count.
- **Watching.** Everyone sees a Bot's answer arrive as it is written, with the tools it uses. What a
  Bot draws (a chart, a card, a picture, a file it sends) shows for everyone, as it does in a
  conversation of your own, while it is drawn and after you come back to the conversation. The same
  goes for a group. The header shows who has the conversation open, and a line above the box says
  who is typing. In the new look, each person's messages are headed with their initials and name,
  once for each run of their messages, and yours sit on the right. While a Bot works for someone
  else, a line above the box says so (**Courier is answering Ana**, say). An empty shared
  conversation shows its Bots and says **Use @ to ask a Bot in this group.**
- **Stopping, answering, approving.** Only the person who asked a Bot can stop it, answer its
  question or decide what it asks to do. Everyone else sees that it is waiting, and on whom, as in
  Claude in Slack and Microsoft Teams. To stop it, press **Stop** on its reply, or **Cancel** while it
  is still waiting its turn. What it wrote so far stays, with a line saying who stopped it (**Stopped
  by Ana.**, say). You answer its questions in [the message box](#1-you-ask-in-a-conversation).
  What it asks to do waits above the box too, on a card: choose **Allow once** or **Don't allow**,
  then press the button that says the same. A shared conversation offers no standing answer, so it
  asks each time.
- **Who drives it.** One person drives a shared conversation at a time: its owner, until somebody
  takes it over. Before anyone has written in it, nobody drives it yet, so there's no line saying who
  is driving and no **Take over**; the first message brings them. Anyone in it who can post can take
  it over, from whoever drives it,
  as anyone in a Google Meet call can present instead of the person presenting. Taking it over
  changes who drives it and nothing else: everyone still writes in it, a Bot's reply carries on, and
  only the person who asked a Bot can still stop it, answer it or decide what it waits on. It isn't
  handed back: whoever wants it next takes it over in turn. If two people take it over at once, the
  first one wins and the other is told somebody else just did. Everyone in it sees a line in the
  conversation saying who took it over. Somebody who can only read the conversation can't take it
  over. In the new design, while somebody else drives it, the line above the message box says
  **Ines is driving** (with their name); press **Take over** beside it to drive it yourself.
- **Your own connectors.** A Bot in a shared conversation can use your own connectors for you, such as your own inbox: ask "@Atlas check my inbox". It uses only
  your own account, never the account of whoever started the conversation or owns the Bot, and
  whoever asks next gets their own. The answer shows to you first, with a lock and **only you can see
  this**; everyone else sees only that the Bot is checking your own connectors. Press **Share with the
  chat** to show it to everyone, or **Keep to me** to keep it, and they're told you kept it. If you
  haven't connected that connector, you get a card to connect your own account, which only you see. What
  the Bot asks you while it works, and what it asks before changing anything, waits for you alone.
  Only you can share your answer: no Bot can share it for you.
- **People and Bots.** Press the number of people at the top to open **People in this conversation**,
  with everyone in it and then its Bots. To add someone, type in **Add a person or a Bot**, choose
  them under **People**, or one of your Bots under **Bots**, and press **Invite**. They see
  everything said so far. Choosing a Bot first says that everyone here will be able to ask it. You can
  bring in your own Bots and your organization's public ones; somebody else's private Bot only its
  owner can bring in. The conversation's owner presses **Remove** beside someone to take them out,
  and anyone presses **Leave** beside their own name to leave. The owner can't leave while others are
  in it: they make someone else the owner first. The owner, or a Bot's owner, presses **Remove**
  beside a Bot to take it out, while another remains: a conversation always keeps at least one Bot. A
  person taken out loses the conversation at once. The conversation says who added or took out whom,
  who left, and who made whom the owner, in a short line between the messages.
  - **In the new design.** Press **N people · M Bots** at the top of the conversation to open
    **People in this group** beside it: **People**, with you first, then **Bots**. Press
    **Add someone**, tick people (type a name or an email address to find them), and press **Add**.
    Press **Add a Bot**, tick your Bots, and press **Add**. The owner sees **Make owner** beside
    everyone who has signed in and can post there, not beside someone who can only read it: press
    it, then **Make owner**, and they own it, so you can leave.
    **Remove**, **Leave** and **Make owner** each ask you first, and **Cancel** changes nothing.
- **The owner.** The person who started a conversation owns it until they make someone else the
  owner: with **Make owner** in the new design, or by asking a Bot in it to make that person the
  owner (they must be in it, and able to post there). The card shows the owner before and after and
  asks you every time; then everyone sees a line such as **Ana made Raj the owner.** The new owner
  renames it and takes people out; you can't any more, and you can leave.
  Every menu and the **People** list go by the same owner.
- **Leaving a shared conversation, or its owner deleting it.** In the new design, only the owner
  has **Delete** in a shared conversation's menu. Everyone else has **Leave conversation** instead,
  and no Delete: they go, and everyone else keeps it. The owner's **Delete** takes it off their own
  list only: everyone else keeps it, with everything said in it, and someone else in it owns it from
  then on. You can't undo it. Nobody can delete a shared conversation for everyone in it, not even
  its owner. A Bot asked to delete one for you takes only you out too, and asks you every time.
- **Someone who hasn't signed in yet.** You can add somebody your organization has invited but who
  hasn't signed in yet, by their email address, in **Add someone** or by asking a Bot. They're listed
  with **Hasn't signed in yet**, see nothing of the conversation yet, and count toward its 50 people.
  When they first sign in, they join it, see everything said so far, and everyone sees the line
  saying who added them. The owner can take them out like anyone else. Somebody with no invitation to
  your organization can't be added: the answer is the same as for an address nobody has.
- **At most 50 people.** A conversation holds at most 50 people, counting anyone who hasn't signed in
  yet. At 50, adding is off and says why; if it fills up while you're choosing, nobody is added and
  you're told.
- **If you lose access.** When someone takes you out, or the conversation is deleted, it says you no
  longer have access, at once, even in the middle of a Bot's reply: the reply stops arriving. To get
  back in, ask someone in it to add you again.
- **On OpenBot Mobile.** The phone has shared conversations too, for the same people. They're in
  **Chats** with your other chats, and on a Bot's page under **Chats**. Open one to read it as it's
  written: each message shows who wrote it, the faces at the top right show who else has it open,
  and a line above the box says who is typing. Type @ to pick a Bot to ask or a person to mention.
  As on the web, you can stop, answer or approve only what you asked a Bot for; anyone else sees
  whom the Bot is waiting on.
  - **Start one.** Press **+** on Chats, then **New group or shared conversation**, and pick Bots
    and people (search for anyone in your organization in the field at the top); with a person and a
    Bot in **To:**, press **Start shared conversation**. In a chat with one Bot, press **Add people**
    at the top right. From a group, tap its name at the top and press **Start** beside **Start a
    shared conversation**: **To:** fills with its people and Bots.
  - **Who is in it.** Tap the name at the top of a shared conversation to open **People in this
    conversation**: type in **Add a person or a Bot** and tap someone, or one of your Bots, to add
    them at once. **Remove** and **Leave** ask you first, and leaving takes you back to Chats.
  - **Mentions.** When someone mentions you, your phone gets a notification (if you allow
    notifications); tap it to open the conversation. The conversation shows how many messages
    mentioned you since you last opened it. Any other message from someone else turns the
    conversation bold in **Chats**, with no notification and no count.
- **Asking a Bot to do it.** Any Bot, built in or connected over AG-UI, can start a shared
  conversation for you, add or take out a person or a Bot, make someone else the owner, stop a reply
  you asked for, answer its question with what you say, allow or deny what a Bot is waiting on for
  you, and take the conversation over so you drive it. Each shows a card, and nothing changes until you approve it there. Starting one, adding
  someone, handing it over, and allowing or denying ask you every time, and a routine or a goal can't
  do them. A Bot can never allow something it is waiting on itself.
- **Turning it off.** Admins only. Press your picture at the bottom of the sidebar, choose
  **Settings**, switch to **Admin** at the top of the Settings sidebar, open **People**, and under
  **Working together** turn **Shared conversations** off or on. Off, nobody in your organization can
  start or open one. On, everyone in your organization can. You can also ask any Bot to turn
  it off or on; it shows a card, and asks you every time.

### What a Bot shows only to you

Some answers are about you, or are for an admin. A Bot gives them only in a conversation of your own:
one with just you and that Bot. Ask there for:

- **Your memories**: "What do you remember about me?"
- **Usage**: "How many tokens have I used this month?"
- **Activity**: "What did my Bots do yesterday?", or what a rule blocked.
- **What your Bots looked at**: "What did my Bots look at today?", and what your checks across Bots
  held back. Asking it to raise one of those anyway works only there too.
- **Your organization's invoices**, for owners and admins on OpenBot Cloud: "Show me our invoices."
- **Your license**, for admins: "When does our license run out?", and asking for more time.
- **A Bot in Bot Admin**, where your organization has it: how it's used, its monthly spend limit
  (seeing it, or setting it), its audit log and its traces.

Ask in a shared conversation or a group, and the Bot shows nothing and changes nothing. It says why,
and where to ask instead: "Your memories are shown only to you, and other people read this
conversation. Ask for them in a conversation of your own."

- A group counts even while you're the only person in it.
- In a shared conversation it also holds for an answer only you would see at first, because
  **Share with the chat** can show that answer to everyone.
- It holds when a Bot there asks another Bot for it, and for every Bot, built in or connected over
  AG-UI.

You can also see all of these yourself, on their own pages in OpenBot.

### Sharing a Bot's conversations and what it learns

Where your OpenBot offers Bot admin (with the new design, every organization; not the personal
edition), a Bot you manage (yours, one you're a Bot admin of, or any Bot
if you're an admin) has a **Sharing** section on its page, with two cards. Both start off. In the new
design they are on the **Sharing** page of the Bot's Bot settings instead, beside its chat: **Share
conversations** is a switch there, with **Who can see conversations** and, for everyone with access,
**They can**, or a level beside each person or team. **Share learning** and each person's learning
aren't on that page: ask any Bot to change them.

- **Share conversations.** Turn it on and the shared conversations people start with this Bot from
  then on reach everyone it's shared with, at their level. One-to-one chats are always private, and
  conversations started while it was off stay private. Press the gear beside the switch to choose
  who: **Everyone with access** can **Read** (the default) or **Read & reply**, or **Only some people
  and teams**, each at **No access**, **Read** or **Read & reply**. The owner is a row like anyone
  else and can be set to **No access** too.
- **Share learning.** Turn it on and what the Bot learns from people's use reaches the others. The
  gear sets **Teachers** (whose conversations it learns from) and **Beneficiaries** (who gets what it
  learned): **Everyone with access**, or **Only some people and teams**, ticked one by one.
- **One person or team.** Under **People and teams**, press **Edit** beside someone. **Shared
  conversations** sets their level; **Learning** has two checkboxes, **Teaches** and **Benefits**.
  While a card is off for the whole Bot, its section says so instead.
- **Joining.** A Bot's page lists, under **Shared conversations**, the conversations it shares with
  you. Press **Join** to step in at your level and open it, or **Open** once you're in.
- **Read only.** At **Read** you read along live and show among who's here, but you can't post,
  reply, add anyone or answer a Bot: in place of the message box a line says you can read it but not
  post. **People in this conversation** tags you **Read only**. If your level is lowered while it's
  open, the box turns into that line at once.
- **Private.** A conversation no Bot shares shows a lock and **Private** beside its name. A shared
  conversation a Bot shares says **Shared with people who use** and the name of each Bot that shares
  it, past two as a count (**Shared with people who use Atlas, Courier or 2 other Bots**). It names
  only the Bots that share it, not every Bot in it. The person who started one presses **Keep
  private** to keep it to the people in it, or **Share again** to undo that.
- **Asking a Bot to do it.** Any Bot can read or change a Bot's sharing for you, list the
  conversations a Bot shares with you, join one, or keep one you started private. Each shows a card.
  A change to who can see conversations waits on its card until you approve it, and a change that
  lets you see conversations you couldn't before is on the audit trail and tells the people whose
  conversations it opens.

## Your vault

The eight are things a Bot has. The **vault** is yours. It holds the website logins you saved when
a Bot signed in, and a Bot never sees what is in it: OpenBot fills the page, and the login stays out
of the conversation and out of memory. In the personal edition it also holds the keys OpenBot itself
runs on, such as an AI provider's key. In the team edition those are an admin's, under Admin → Vault.

The vault is not the place for an API key a service gave you. That key goes with the connector it is for,
on the Connectors page: see [Where keys go](using-openbot.md#where-keys-go).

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

- **Every Bot**: your default. A connector you connect, a skill you write, a rule you set. What you make
  and come back to (Routines, Memory, Skills and Connectors) is in the main menu beside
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
| Memory | Facts about you, facts a Bot learned, which connectors it learns from | Memory, in the main menu | Memory | Capabilities |
| Skills | Skills you wrote, skills you taught, skills OpenBot proposed and their review | Plugins → Skills | Skills | Learning, What it can do, Skills and access |
| Connectors | Connected accounts and their tools | Plugins → Connectors | Connectors | Connections, connected accounts |
| Computer | Browser, files, commands, and folders on your machine where OpenBot Desktop runs OpenBot on it (not on a server, or OpenBot Desktop connected to one) | Settings → Computer | Computer | Browsers, This computer |
| Approvals | What always asks, your rules, auto-review, Skip approvals | Settings → Approvals | Approvals | Approval rules, "Ask before making changes" |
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
3. The order is fixed: Conversations, Routines, Memory, Skills, Connectors, Computer, Approvals, Activity.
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

## Plugins

Open **Plugins** in the sidebar. It opens on the **Connectors** tab, where you browse
services, connect an account, or manage the tools your Bots can use. Switch to **Skills** to
write, teach, and review reusable instructions. **Search connectors** filters connectors, and
**Search skills** filters skills. Use **Add connector** to add a custom MCP server if you have
permission, or **Add skill** to write or upload a skill.
The command palette also opens Connectors and Skills directly.

## Open Settings and Admin settings

The gear near the bottom of the sidebar rail opens **Settings**. Organization
admins also have a shield above it that opens **Admin settings**. The rail
stays beside both areas, so you can switch directly between them. Use **Chats**
to return to your last conversation in this organization in the current tab,
or use the OpenBot icon to go home. In a narrow window, open the sidebar drawer
first.

Where Bot admin is available (with the new design, every organization; not the
personal edition), an organization admin can open **Admin settings**,
then **Bots**, at the top of the menu, to manage the organization's Bots. The Admin
settings sidebar stays in place. The Bot admin page has a **Folders** section
for organizing Bots. If you manage an individual Bot, you can still open its
settings from that Bot's page. Anybody else who looks after Bots has Bot admin's folders in the
column beside its pages (on a phone, in its **Folders** section).
