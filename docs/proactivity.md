# Proactivity and the Chief of Staff

A proactive Bot looks at the connectors it can read on its own, and tells you when something needs you.
It only reads. It never acts for you without asking. Everything about one Bot's proactivity is on
its page, on the **Proactivity** tab. Proactivity is what tells you; Routines is what does work, so
Routines lists your routines and goals, with a row for each proactive Bot that opens its tab.

A Chief of Staff is one Bot of yours that hears from all your other Bots, reads your connectors and keeps
an eye on what is in flight in OpenBot, and brings you what needs you in one place: a morning brief
at 8:00 your time on weekdays, then every 4 hours, or on the schedule you choose. Its row is at the
top of Conversations, under **Needs you**, which carries the count of what needs you.

## Turn proactivity on or off

Proactivity has one switch for all your Bots: open **Chief of Staff** at the top of
Conversations, press **Settings**, and use **Proactivity from all your Bots**. Settings → Notifications has a row that says
whether it is on and opens it. On, your Bots check what they can read, and your Chief of Staff tells
you when something needs you, on its schedule. Off, none of them look, and each Bot's proactive checks are kept for when you turn it back on.

In the team edition an admin sets proactivity for everybody, under Admin → Routines. When an admin
turns it off for you, the switch says so and can't be changed.

## Make a Bot proactive

Open **Bots**, choose the Bot, open its **Proactivity** tab and turn on **Proactive**. It starts
looking at everything it can read and tells you when something needs you. To point it at one thing,
press **Add focus** and say what to watch ("my inbox") and what to look for there ("customers waiting
on a reply").

Or ask the Bot, in the conversation, to tell you when something happens ("tell me when a deal over
$10,000 closes"), and it offers a proactive check. Or open Routines, press **New routine**, and under
**It should** choose **Only tell you**; the Bot's Proactivity tab opens once it is made.

## A Bot's Proactivity tab

Each Bot's page has three tabs: **Overview**, **Proactivity** and **Settings**. The Proactivity tab
has:

- **Status**: the **Proactive** switch, saying how often it looks. When your admin, or you in
  Notifications, turned proactivity off for all your Bots, it says who.
- **Reports to**: **Your Chief of Staff**, which decides what to bring you, or **Reaches you
  directly**. Press it to change.
- **What it watches**: its focuses, each opening its own page (on or off, **Run now**, how often,
  remove), **Add focus**, and the connectors it reads. A Bot connected at an AG-UI address looks with its
  own agent, even with no connector OpenBot can see.
- **When it looks**: its **Schedule** (its own, or **On your Chief of Staff's schedule** for a Bot
  that reports to it), and the connector events that wake it between looks, such as "A new email arrives in
  Gmail · only if it's a customer complaint". **Add event** picks the connector and the event, takes a
  condition in your words, and **Test** tries it on the last few real events of that kind, saying
  which would have woken it and why, before you save it. When none has reached OpenBot yet, Test
  reads a few recent items from your own account (your latest mail, Slack messages, calendar events,
  issues and pull requests) and changes nothing there. A plain webhook has no past events to read, so
  Test says how to send one. An event that doesn't match costs nothing.
- **What it raised**: what it raised for you, with **Work on it**, **Useful**, **Not useful** and
  dismiss. Say Useful or Not useful and it learns what is worth raising. What your Chief of Staff held
  back of it is listed after.
- **What it has learned**: what this Bot has learned is and isn't worth raising for you, one point a
  line, on a screen of its own. It reads this every time it looks. Change anything that's wrong, or
  write your own ("Only raise invoices over $1,000"), and press **Save**.
- **Recent looks**: its last few looks, newest first: what woke each, what it read and how it ended,
  with connector events it checked and didn't wake for.
- **Proactivity is paused**, when nothing it raised got an answer for a while and it stopped looking.
  Press **Turn back on** to start it again.

What any Bot raised is also under **Needs you**, at the top of Conversations.

## Wake a Bot when something happens

A proactive check also looks when an event arrives, not only on its schedule: a new email in Gmail,
a Slack message, a new event in Google Calendar, a change in Notion or Outlook, a new file in Google
Drive or a row in Google Sheets, a pull request on GitHub, an issue in Linear or Sentry, an incident
in PagerDuty, an email to an address OpenBot gives you, or any program that can post a webhook.

Ask the Bot in a conversation: "wake up when a customer emails me", or "check when someone mentions
me in Slack, but only about the launch". It lists what you can pick from, and shows you the change
to approve before it makes it. You can stop one the same way, and change one already there: "only
wake Scout for emails from my boss" sets its condition, and "stop the Slack one for now" switches it
off and keeps it. The card shows the event as **Wakes when** lists it, before and after. A Bot can
change the condition and the switch, never a signing secret. A routine, a goal or another Bot can
make the same change, and it leaves the same card in its conversation.

- **Only when.** Give a condition in your own words ("only customer complaints"). Each event is
  checked against your words first, by a small, quick model call that sees only that event and your
  words. An event that doesn't match costs nothing and doesn't wake the Bot.
- **Your own accounts.** Events from a connector come from the account you connected under Connectors. Gmail,
  Slack, Google Calendar, Notion and Outlook send them as they happen; Google Drive and Sheets are
  checked every few minutes.
- **One look for a burst.** Events that arrive close together wake the Bot once, and it reads all of
  them in that look.
- **Limits.** Your check-ins take up to 30 events an hour and 720 a day, across all your Bots. Past
  that, an event is recorded and skipped.
- **Any Bot.** It works the same for a Bot you connected from outside OpenBot: the condition is
  checked on OpenBot's side, and the Bot is woken with an ordinary run.

A GitHub or webhook event is added on the check-in's own Events screen, where its signing secret is
shown once. For Linear, Sentry and PagerDuty, paste the secret the sender gives you there; a Bot
never asks for a secret in chat.

You can also ask a Bot to do these for you, in a conversation: "only tell me about invoices over
$1,000", "that newsletter wasn't useful", or "turn Inbox Bot's proactivity back on". It shows what
it would change before it changes it. Teaching a Bot what's worth raising follows your own **Ask
before making changes**. Turning its proactivity back on asks you every time, and never happens from
a routine, a goal or another Bot, because it lets the Bot look and raise things without being asked.

## Your Chief of Staff

If you're allowed proactivity, you have a Chief of Staff. There is nothing to set up: open **Chief of
Staff** at the top of Conversations and it is there, covering every Bot you use, reading every connector you
connected, with a morning brief at 8:00 your time on weekdays, then every 4 hours. The first time
you open it, its first look runs in its conversation while you watch. You can pause it whenever you
like, but not remove it. While proactivity is off it doesn't look, and the page says who turned it
off.

New Bots you start using join switched on. A Bot shared with you counts once you have talked with
it in the last 30 days.

Two rows sit at the top of Conversations. **Needs you**, with the number of things that need you,
opens a sheet over the right side of the page: everything any of your Bots needs from you, each
saying which Bot and taking its answer there (**Review**, **Answer**, **Work on it**, dismiss).
Something a Bot found opens on its own page, where your reply starts its conversation (see [Your
Tasks list](#your-tasks-list)).
**Esc**, **✕**, a click outside it, or anything in it that takes you somewhere closes it, even when
that is the conversation you already have open. **Review** takes you to the approval's card in its
conversation and outlines it, wherever it is in the conversation. A conversation waiting on you also says so in
the list, under its title ("Answer: …"), with an amber dot. **Chief of Staff** opens its
conversation: talk to it like any other Bot. Beside its name are links to two lists and its settings:

- **All tasks**: one list of everything that needs your attention, most urgent first, with the same
  count as its row in Conversations: questions to answer, actions to allow, tasks to read and what your Bots
  found. What can't wait is marked **Now** and is the only thing pushed to you; the rest waits for
  your morning brief. Anything a Bot found has **Work on it**, **Useful**, **Not useful** and dismiss.
  **Work on it** opens a new conversation with the Bot, for that one thing alone, and the Bot starts
  on it there. Each thing gets its own, so two never share a conversation. Once started, its card
  says so, and **Open** takes you back to that same conversation. Press **Useful** and its thumb fills in, and stays filled whenever you come back; if it couldn't be
  saved, the row says so and the thumb stays empty. **Not useful** takes the item off the list. A
  task its Bot says looks finished has **Mark done** and **Not yet**. Then what your Bots are
  working on, with what each is waiting on, then what on the list was done today, folded under
  **Show**.
- **Made**: the artifacts (documents, decks and the like) it and the Bots it covers made for you,
  newest first. Each opens where it lives.

Neither list shows routine runs. A routine's runs are on its page: open **Routines** in the main menu
and choose the routine (see [See how a routine went](routines.md#see-how-a-routine-went)). Made and
Done each link there.

**Look now**, in its conversation's header and at the top of **All tasks**, has it look across your
Bots and connectors at once, instead of waiting for its next scheduled look. The button reads
**Looking…** until the look ends, wherever you go meanwhile. Then a note says what it found, with
**Open** to see it on **All tasks**, or that nothing from it needs you, or why it couldn't look. If it
looked a few minutes ago, or is looking already, it says so instead. Its **Settings** say when it last
looked and when it looks next.

Or ask any of your Bots in a conversation: "set up my Chief of Staff, but leave Finance out". It
shows you who it will hear from on a card, and makes the change when you press Allow.

## Ask a Bot to change it

Any of your Bots can read and change your Chief of Staff for you, built in or connected:

- "How is my Chief of Staff set up?" shows its last and next look, its instructions and the Bots it
  covers.
- "What did my Chief of Staff hold back this week?" lists what your Bots reported, each marked
  **Raised** or **Held back**.
- "Stop my Chief of Staff hearing from Recruiting" or "let Support reach me directly" changes the
  Bots it covers.
- "Tell my Chief of Staff to keep back newsletters" saves new instructions as a new version, and
  "put back version 2" or "reset its instructions" brings an older one back.
- "Stop my Chief of Staff reading Slack" switches a connector off for it, or back on.
- "Make Sales my Chief of Staff" gives the job to one of your own Bots, and "go back to OpenBot's
  own" gives it back.
- "Pause my Chief of Staff" stops it looking, and "start my Chief of Staff again" starts it.

A Bot does each of these with its `manage_chief_of_staff` tool.

Reading answers at once. Every change asks you on a card first, every time, showing what changes,
and never happens in a routine, goal, check-in or hand-off: only when you ask for it in a
conversation. Your Chief of Staff is yours alone; nobody else's Bot can read or change it.

## What a Chief of Staff does

On its schedule, a morning brief at 8:00 your time on weekdays, then every 4 hours, unless you
choose another, it has the Bots it covers look, drops what doesn't need you, and raises the rest in
one place: **All tasks**, under **Needs you**. Between those, it also
looks when a Bot that reports to it raised something, with no more than one extra look in an hour.
One look asks up to 8 Bots; the rest wait for the next.

Its schedule is the one schedule for every Bot that reports to it: those Bots look when it runs,
not on their own **How often**. A Bot's proactive check says **On your Chief of Staff's schedule**
in its place, with **Change**, which opens the Chief of Staff's schedule. Changing the Chief of Staff's
schedule changes it for all of them at once. A Bot that reaches you directly, a Bot it doesn't
cover, and every Bot while you have no Chief of Staff keep their own schedule.

It also reads your own connectors, the ones you connected with your own account, so it can catch what no
single Bot owns. It only reads them, never changes anything in them, and you can switch each connector off
for it. That gives it no access you hadn't already given OpenBot.

It watches what is in flight in OpenBot itself: open tasks, approvals waiting on you, hand-offs
between Bots that stalled, routines and checks that failed, and connectors whose connection broke. A task
that finishes or stalls, and the rest of these, wake it between looks (no more than one extra look
in an hour), and it decides what reaches you.

It never acts for you. Anything it suggests asks you first. It is an ordinary Bot, private to you,
and you can talk to it in its conversation like any other. By default it is the Bot OpenBot makes for
the job, but any of your own Bots can be your Chief of Staff, including a Bot you connected yourself.
Its schedule, the Bots it covers, its connectors and its instructions carry over to the Bot you choose.

## Change your Chief of Staff

Open **Chief of Staff** at the top of Conversations and press **Settings**. Every proactivity choice for all
your Bots is on this one screen:

- **Bots**: each Bot you use, with a switch for whether your Chief of Staff hears from it. Under its
  name it says where it reports, **Reports to your Chief of Staff** or **Reaches you directly**, or,
  switched off, that your Chief of Staff doesn't hear from it. Each change saves at once. This switch
  isn't whether the Bot looks on its own: press a Bot to open its own Proactivity tab, where
  **Proactive** turns that on or off and **Reports to** changes where it reports.
- **Activity**: how many looks it ran today and this week. Press it for every look, newest first,
  for every Bot or one: what woke it (its schedule, the morning brief, a connector event, a Bot or Look
  now), what it read in each connector, what it cost and what came of it. A connector event checked and not
  woken says why, at no cost. **Held back** lists what it weighed and kept from you, each with
  **Raise anyway**. What it raised is on **All tasks**.
- **What it closed**: what your Bots reported in the last 30 days, each **Raised** to you or **Held
  back**, for every Bot or one.
- **Proactivity**: the switch for all your Bots.
- **When it looks**: **Pause**, a switch that stops it looking until you switch it off again (the
  Bots that report to it then look on their own schedules). **Morning brief**, on or off, and the
  time it comes each weekday morning. **Schedule** opens **How often it looks**: **Every 4 hours**
  (the default), **Every hour**, **Twice a day** or **Once a day**, saved as soon as you pick it,
  with its **Last look** and **Next look**. **Wakes when** lists the connector events that wake it sooner,
  and opens its own Proactivity page to add or change one.
- **What it watches**: **Your connectors** names the connectors it reads and opens a screen with each connector you
  connected, with a switch. Each change saves at once. A connector whose connection was cut off says so;
  reconnect it in Connectors for it to be read again. The Bots it hears from are under **Bots**.
- **Reaching you**: **Where pings go** opens Settings → Notifications.
- **How it works**: **Which Bot is your Chief of Staff**, **OpenBot's own** or one of your own Bots,
  a Bot you connected included; its schedule, Bots, connectors and instructions carry over. **Instructions**,
  how it decides what needs you and how it tells you. Change them and press **Save**. Every save is
  kept under **History**, where **Use this** puts an older version back in the box. **Reset to
  default** puts back OpenBot's own instructions, as a new version. **What it has learned** opens
  its own Proactivity page.
- **Usage**: this week's looks by Bot and by what woke them, and how many connector events were checked
  without waking it, against its allowance of looks a day.

A Chief of Staff set up before every 4 hours was the default, and still on every hour, moves to every
4 hours once. One whose schedule you chose stays as you chose it, every hour included.

## What your Bots looked at, and how many looks a day

Every time a Bot looks is kept for 30 days: when, which Bot, what woke it (its schedule, **Run now**,
something one of your Bots raised, or a change in a connector), what it read, what it found, and what it
cost against the day's looks. A look your Chief of Staff led names the Bots that looked with it, and
lists what it held back. A change in a connector that was checked and wasn't worth waking a Bot for is
listed too, as checked, not woken.

Ask any of your Bots, in a conversation, built in or connected:

- "What did my Bots look at today?" or "why did my Chief of Staff look at 3pm?" lists your looks,
  newest first, for every Bot or one, and for one kind of wake-up.
- "How many looks have I used today?" shows today and this week, by Bot and by what woke them,
  against the day's limit.
- "Raise the lunch move anyway" brings a report your Chief of Staff held back to you, under **Needs
  you**, and teaches the Bot it came from that it was worth raising. It shows you the item on a card
  and asks first, and does it once: asking again changes nothing.

Ask in [a conversation of your own](how-openbot-works.md#what-a-bot-shows-only-to-you): in one other
people read, a Bot doesn't show these or raise anything.

Each Bot that looks has the day's looks for each person (24 unless an admin set another), counted
over the last 24 hours, and the same again for **Run now**, so pressing Run now never costs a look
on the schedule:

- A round your Chief of Staff leads counts once, on the Chief of Staff, with every Bot that looks in
  it. The Bots that report to it don't each spend their own.
- A Bot on its own schedule counts its own looks.
- A look that was skipped costs nothing. A look woken by a change in a connector is held to the event
  limits instead.

Past the limit, a look is skipped and says so, and the next one runs once the oldest look is a day
old.

## Your Tasks list

Everything your Bots bring you is on one list, **All tasks**, opened from **Needs you** or beside the
Chief of Staff's name: what they raised,
the approvals and questions waiting on you, and your tasks. Each says which Bots it came from.

- **Needs you**: what waits on you, **Now** first, then newest first by when each thing last
  changed, the time each row shows.
- **Being handled**: what a Bot is working on, and what it is waiting on.
- **Done**: what was finished today.

**Click an item to open it**, here, in the **Needs you** panel and in your morning brief alike. It
opens where you answer it or work on it: its conversation, or the page in the service it came from (an
email opens in Gmail, in a new tab).

**Something a Bot found opens on a page of its own.** It reads as a conversation with the Bot: its
message says what it found, the line under the title says which Bot raised it, what found it (the
thing its check-in watches, or your Chief of Staff's look), when, and **Open in** the service it came
from. Under the message are the replies the Bot suggests, such as "Draft a reply saying yes", and a
box to write your own. Opening it changes nothing. Your first reply, a suggestion pressed or words
typed, starts a conversation with that Bot for this one thing, and it leaves **Needs you**: the Bot
answers your reply with the item in front of it, and the conversation opens with the item and your
reply at its top. **Dismiss** on the page hides it, as everywhere. For something your Chief of Staff
brought from one other Bot, you reply to that Bot, which does the work. **Work on it** still starts
the Bot on it at once, without a reply. A server that runs work as tasks, or one from before this,
opens a found item where it came from, as before.

A run paused at its limit with no conversation opens on its row
here, with **Keep going** and **Stop here**. An approval your Chief of Staff asked during one of its
looks waits in your Chief of Staff's conversation, above the message box, with **Allow once** and
**Deny**.

**Something waiting on you always has an answer on its row**, even when a Bot asked it in a run
with no conversation of yours to open: work another Bot handed it, its own part of a group
conversation, or a look nobody watched. Here and in the **Needs you** panel:

- an approval's **Review** opens, under the row, what it would do and where, with **Allow**,
  **Deny** and the rest of its answers;
- a question's **Answer** opens a box to answer in, and **✕** puts it down;
- a hand-off that ran out of tries has **Open**, to its Bot's **Activity**, where you pick it up.

In your morning brief, each of these links to its row here. An item with nowhere to open, that
waits on nothing from you, is plain text.

**Deleting a conversation clears what it was waiting on you for.** Its questions, approvals and the
work its Bot handed to another Bot stop waiting on you, and leave **Needs you** and this list. Every
way a conversation is deleted does this: by you, by a Bot you ask, or when a Bot is reset.

**Needs you** at the top of Conversations is the only count in the sidebar. Its panel lists what
needs you from every Bot, with **All tasks** for what is being handled and done. On the Bots page,
the Chief of Staff's row opens its conversation.

**Now or Today.** A Bot says how soon something needs you. **Now** is a decision or a risk that
can't wait: you get a notification within a minute, and it goes to the top of the list. Everything
else is **Today**: it waits for your Chief of Staff's next look and for your morning brief. When a Bot
that reports to your Chief of Staff raises something for Now, your Chief of Staff looks at once.
Every Bot can say this, built in or connected over AG-UI.

**Only you mark a task done.** A Bot can say a task looks finished; it stays on your list, marked,
until you mark it done or say it isn't finished.

**Dismissing takes something off your review, and nothing else.** It answers nothing and stops
nothing: an approval or a question still waits in its conversation, and a task carries on. It comes
back by itself when it changes, and **Undo** or your Bot brings it back at any time. Something a Bot
found is dismissed as its own **Dismiss** does it, so its check-in doesn't raise it again for 30 days.
Ask any of your Bots to dismiss something for you; it asks you on a card first.

**Bring back something you took off the list.** Nothing you dismiss or mark done is deleted. Bring it
back and it is where it was: something a Bot found, or a question you put down, waits under **Needs
you** again, and a task you marked done opens again. What can't be undone stays as it is: a question
you answered, an approval you decided, something a Bot already started on or a newer find replaced,
and a hand-off that's over. You can also ask a Bot: "bring back the venue question I dismissed".

**Read back what was done or dismissed.** However long ago, a page at a time: ask any of your Bots
what was done last week, or what you dismissed. **Done today** is today in your own time zone, the
same on every device.

**An approval you haven't answered doesn't hold up a task.** The task finishes every step that
doesn't need it, then brings the approval back to the top of your list. When you allow it, the
task carries on with it.

## Inbox

In the new design your Tasks list is **Inbox**: one list of everything your Bots bring you, from
every Bot, in three tabs.

- **For review**: what waits on you, **Now** first, then **Today**. Under it, **Later** keeps what
  you put off.
- **In progress**: what a Bot is working on.
- **Done today**: what was finished today, counted in your own time zone.

**Opening Inbox never starts anything.** Reading it, switching tabs, opening a row and closing it
again run no Bot and cost nothing. The old **All tasks** and **Made** pages open Inbox, and a link to
one row of **All tasks** opens that row in Inbox.

**Open Inbox** from the rail. Pressing it while you're in Inbox returns you to the top.

**Review or answer a row.** Press **Review** (an approval or something to look at) or **Answer** (a
question). The row opens in place, with everything you need to decide: **Allow** and **Deny** on an
approval, a box on a question. Opening, copying or closing it answers nothing. **Esc** closes it
again.

**Open where it's worked on.** A row's title opens where the work is: its conversation, or the page
in the service it came from (an email opens in Gmail, in a new tab). Something a Bot found opens on
its own page in Inbox: what it found, where from, the replies it suggests and a box to write your
own.

**Work on it.** On something a Bot found, **Work on it** is the only thing that starts work. OpenBot
checks your plan first, then starts a new conversation with that Bot for this one thing, and the
finding leaves **For review**. A reply you pick or write does the same, with your words in it.

**Dismiss from review.** **Dismiss** takes a row off **For review**, for you alone. It answers
nothing, declines nothing and stops nothing: an approval or a question still waits in its
conversation. Something a Bot found isn't raised again for 30 days. Anything else comes back by
itself when it changes.

- **Undo**: for a few seconds after you dismiss, a bar at the bottom says **Dismissed from review**,
  with **Undo**. It stays while your pointer or keyboard is on it. **Cmd+Z** (Mac) or **Ctrl+Z**
  (Windows) undoes it too, when you're not typing in a box.
- **Restore finding**: after the bar has gone, a finding you dismissed still has **Restore finding**
  on its page, which puts it back in **For review**.

**Later and Bring back.** **Later** on an approval or a question moves it to the **Later** section,
out of **For review**, without answering it. It still waits in its conversation, and it comes back by
itself when the Bot asks again or changes what it asks. **Bring back** puts it in **For review**
again.

**Ask a Bot.** Any Bot can do these for you: "what's in my Inbox?", "dismiss the Westlake finding",
"put the region question off until later", "bring it back", "what did I dismiss this week?". A change
shows you a card first, as your approval settings say, and then the row as Inbox now reads it.

## Checks across Bots

In the new design, what your Chief of Staff's settings held is under **Settings → Notifications**.
The first group there has three rows:

- **Proactivity**: the switch for all your Bots, the same as above.
- **Morning brief**: opens the brief's own page (below).
- **Checks across Bots**: one regular check of what all your Bots found, on one schedule. It opens
  a page of its own.

**Opening these pages never starts anything.** They make nothing and run nothing, and cost nothing.
If you have never used checks across Bots, the page says **Not set up yet** with a **Set up** button.
Set up includes every Bot you use, on the default schedule, and its first check runs at once.

On **Checks across Bots**:

- **Pause checks across Bots**: a switch. Your Bots still check on their own schedules.
- **Schedule**: **Frequency** (every hour, every 4 hours, twice a day or once a day), **Morning
  brief**, and **Wakes when** (what starts a check between the scheduled ones, on the checking Bot's
  Proactivity tab).
- **What to check**: **Bots** (a switch for each Bot whose updates are included; turning one off
  leaves its own checks in place), **Connectors** (a switch for each account these checks read; they
  only read, never change anything, and never give a Bot access), and **What matters to you** (the
  private instructions these checks follow, with **Reset to default** and **Previous versions**).
- **Recent checks**: every check from the last 30 days, what started it, what it read, how it ended
  and what it cost, for every Bot or one. **Held back** lists what was weighed and didn't need you,
  each with **Raise anyway**. **Check now** runs one at once. Under them, what was raised or held
  back of what your Bots reported, and how many checks were used.
- **Who checks**: **Checked by**, which Bot runs these checks (OpenBot's own, or one of your own
  Bots; its schedule and instructions carry over), and **What it has learned**.

Each change saves at once. The old addresses of your Chief of Staff's settings open these pages.

## Your morning brief

On weekdays, within half an hour after 8:00 your time, your Chief of Staff takes its first look of
the day. It starts at the same minute every day, a minute of your own, so not every brief starts at
once. It rebuilds your Tasks list and posts one brief in its conversation, with a notification: its
read of the day, what needs you with Now first, and what your Bots are working on. Where it can, it drafts a
first step for you to review, such as a reply. Nothing is sent until you say so. Click an item, or
its **Open**, to go where you answer it, as on **All tasks**. Open the conversation later and the
brief shows what has been done since.

**On OpenBot Desktop, when your computer was asleep or the app was closed.** OpenBot Desktop works
only while your computer is awake and the app is open. If your brief's time passed while it wasn't,
your brief comes once as soon as it is back, whatever the time, like Claude's and the Mac's own
scheduled tasks. A few missed days bring one brief, not one for each day. On OpenBot Cloud and a
server your organization runs, a brief more than an hour late is skipped, and the next workday's comes
at its time.

"Your time" is your time zone, which OpenBot takes from the first device you use it on (the web
app, OpenBot Desktop or the phone app) or from your Slack or Teams profile. Until it knows your
time zone, your brief still comes, at its best guess of your morning: the zone of your newest
routine, else the zone your own activity over the last 2 weeks puts the start of your working day
in, else the zone most people in your organization use, else UTC. The **Morning brief** row shows
the zone it's using. A guess from your activity, your organization or UTC is never kept as yours:
the moment one of your connectors names your time zone, your brief moves to it, and a day you were
already briefed isn't briefed again. A device on another time zone later never moves a zone that is
yours; the **Morning brief** row offers the move instead.

**When you're away for 2 weeks.** If you haven't done anything in OpenBot for 2 weeks, your Chief of
Staff stops working on its own: no morning brief, no looks on its schedule, no Bots asked to look
for you, and no notifications from it. Signing in, starting a run, sending a Bot a message and
answering an approval count; what your Bots do for you on their own doesn't. It starts again by
itself after the next thing you do, with nothing to switch back on, and its next look comes on its
usual schedule.

To change it, open your Chief of Staff's page. Under **Schedule**, the **Morning brief** row has a
switch to turn it off or on, and the time it's set for. In the new design, open **Settings →
Notifications → Morning brief**: the same switch and time, the time zone it uses, and when the last
one came. Or ask any of your Bots:

- "Turn off my morning brief" or "brief me at 7:30 instead".
- "What's on my Tasks list?" lists what needs you, what is being handled and what is done.
- "Mark the venue task done" asks you on a card first, every time. "That one isn't finished"
  keeps a task open.
- "Stop the board report", "try the venue booking again" and "reopen the invoices task" do what the
  task's **Stop**, **Try again** and **Reopen** buttons do. Each shows you a card with where the task
  stands now and where it will stand, as your approval settings say, and asks every time in a run
  nobody started. Stopping keeps what the task already finished.
