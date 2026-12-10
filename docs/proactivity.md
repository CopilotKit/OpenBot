# Proactivity and the Chief of Staff

A proactive Bot looks at the apps it can read on its own, and tells you when something needs you.
It only reads. It never acts for you without asking. Each thing one Bot watches is a proactive check,
listed on Routines and marked **Proactive** ([Routines](routines.md) says how they run).

A Chief of Staff is one Bot of yours that hears from all your other Bots and brings you what needs
you, every hour or on the schedule you choose, in one place.

## Turn proactivity on or off

Proactivity has one switch for all your Bots: Settings → Notifications, **Proactivity from all your
Bots**. On, your Bots check what they can read and tell you when something needs you, at most once an
hour. Off, none of them look, and each Bot's proactive checks are kept for when you turn it back on.

In the team edition an admin sets proactivity for everybody, under Admin → Routines. When an admin
turns it off for you, the switch says so and can't be changed.

## Make a Bot proactive

Ask the Bot, in the conversation, to tell you when something happens ("tell me when a deal over
$10,000 closes"), and it offers a proactive check. Or open Routines, press **New routine**, and under
**It should** choose **Only tell you**, with how often it looks. A Bot that reports to your Chief of
Staff has no how often of its own to choose: it says **On your Chief of Staff's schedule**.

## One Bot's proactivity

Each Bot's page has a **Proactivity** row under Settings for this Bot. Its page shows:

- what the Bot raised for you. Say **Useful** or **Not useful** on each, and it learns what is worth
  raising.
- **What it has learned**: what this Bot has learned is and isn't worth raising for you, one point a
  line. It reads this every time it looks. Change anything that's wrong, or write your own ("Only
  raise invoices over $1,000"), and press **Save**.
- **Proactivity is paused**, when nothing it raised got an answer for a while and it stopped looking.
  Press **Turn back on** to start it again.

What any Bot raised is also on the Bots page, under **Needs you**.

You can also ask a Bot to do these for you, in a conversation: "only tell me about invoices over
$1,000", "that newsletter wasn't useful", or "turn Inbox Bot's proactivity back on". It shows what
it would change before it changes it. Teaching a Bot what's worth raising follows your own **Ask
before making changes**. Turning its proactivity back on asks you every time, and never happens from
a routine, a goal or another Bot, because it lets the Bot look and raise things without being asked.

## Set up a Chief of Staff

1. Open Settings → Notifications, and turn on **Proactivity from all your Bots**. A Chief of Staff
   can't be set up, or run, while proactivity is off.
2. Under **Chief of Staff**, press **Set up a Chief of Staff**.
3. Under **Schedule**, choose **How often it looks**: **Every hour** (the default), **Every 4
   hours**, **Twice a day** or **Once a day**.
4. Under **Bots it covers**, every Bot you use is listed and switched on. Turn off any it shouldn't
   hear from. For each Bot it covers, choose **Reports to Chief of Staff** or **Reaches me
   directly**. A Bot that reaches you directly still tells you itself.
5. Press **Set up**. Its conversation opens, and its first look runs there while you watch.

New Bots you start using join switched on. A Bot shared with you counts once you have talked with
it in the last 30 days.

Or ask any of your Bots in a conversation: "set up my Chief of Staff, but leave Finance out". It
shows you who it will hear from on a card, and sets it up when you press Allow.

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

Reading answers at once. Every change asks you on a card first, every time, showing what changes,
and never happens in a routine, goal, check-in or hand-off: only when you ask for it in a
conversation. Your Chief of Staff is yours alone; nobody else's Bot can read or change it.

## What a Chief of Staff does

On its schedule, every hour unless you choose another, it has the Bots it covers look, drops what
doesn't need you, and raises the rest in one place: the Bots page, under **Needs you**. It also looks when a Bot that reports to it raised something, at most once an hour.
One look asks up to 8 Bots; the rest wait for the next.

Its schedule is the one schedule for every Bot that reports to it: those Bots look when it runs,
not on their own **How often**. A Bot's proactive check says **On your Chief of Staff's schedule**
in its place, with **Change**, which opens the Chief of Staff's page. Changing the Chief of Staff's
schedule changes it for all of them at once. A Bot that reaches you directly, a Bot it doesn't
cover, and every Bot while you have no Chief of Staff keep their own schedule.

It never acts for you. Anything it suggests asks you first. It is an ordinary Bot, private to you,
and you can talk to it in its conversation like any other.

## Change your Chief of Staff

Open Settings → Notifications and press your Chief of Staff's row. Its page has:

- **Open conversation**, to talk to it.
- **Schedule**: **How often it looks**, saved as soon as you pick it, its **Last look**, and its
  **Next look**.
- **Instructions**: how it decides what needs you and how it tells you. Open the row to change them
  and press **Save**. Every save is kept under **History**, where **Use this** puts an older version
  back in the box. **Reset to default** puts back OpenBot's own instructions, as a new version.
- **Bots it covers**: each Bot's switch, and where it reports. Each change saves at once.
- **What it closed**: everything your Bots reported in the last 30 days, each marked **Raised** or
  **Held back**, for every Bot or one.

## Your Tasks list

Everything your Bots bring you is on one list, the Chief of Staff's **Tasks**: what they raised,
the approvals and questions waiting on you, and your tasks. Each says which Bots it came from.

- **Needs you**: what waits on you, ranked, **Now** first.
- **Being handled**: what a Bot is working on, and what it is waiting on.
- **Done**: what was finished today.

The Bots page keeps a short **Needs you** row: how many things need you, the first of them, and
**Open Tasks**.

**Now or Today.** A Bot says how soon something needs you. **Now** is a decision or a risk that
can't wait: you get a notification within a minute, and it goes to the top of the list. Everything
else is **Today**: it waits for the next hourly notification and for your morning brief. When a Bot
that reports to your Chief of Staff raises something for Now, your Chief of Staff looks at once.
Every Bot can say this, built in or connected over AG-UI.

**Only you mark a task done.** A Bot can say a task looks finished; it stays on your list, marked,
until you mark it done or say it isn't finished.

**An approval you haven't answered doesn't hold up a task.** The task finishes every step that
doesn't need it, then brings the approval back to the top of your list. When you allow it, the
task carries on with it.

## Your morning brief

On weekdays at 8:00 your time, your Chief of Staff takes its first look of the day. It rebuilds
your Tasks list and posts one brief in its conversation, with a notification: its read of the
day, what needs you with Now first, and what your Bots are working on. Where it can, it drafts a
first step for you to review, such as a reply. Nothing is sent until you say so. Open the
conversation later and the brief shows what has been done since.

To change it, open your Chief of Staff's page. Under **Schedule**, the **Morning brief** row has a
switch to turn it off or on, and the time it comes. Or ask any of your Bots:

- "Turn off my morning brief" or "brief me at 7:30 instead".
- "What's on my Tasks list?" lists what needs you, what is being handled and what is done.
- "Mark the venue task done" asks you on a card first, every time. "That one isn't finished"
  keeps a task open.
