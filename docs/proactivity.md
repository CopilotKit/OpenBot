# Proactivity and the Chief of Staff

A proactive Bot looks at the apps it can read on its own, and tells you when something needs you.
It only reads. It never acts for you without asking. Everything about one Bot's proactivity is on
its page, on the **Proactivity** tab. Proactivity is what tells you; Routines is what does work, so
Routines lists your routines and goals, with a row for each proactive Bot that opens its tab.

A Chief of Staff is one Bot of yours that hears from all your other Bots and brings you what needs
you, every hour or on the schedule you choose, in one place.

## Turn proactivity on or off

Proactivity has one switch for all your Bots: Settings → Notifications, **Proactivity from all your
Bots**. On, your Bots check what they can read and tell you when something needs you, at most once an
hour. Off, none of them look, and each Bot's proactive checks are kept for when you turn it back on.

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
  remove), **Add focus**, and the apps it reads. A Bot connected at an AG-UI address looks with its
  own agent, even with no app OpenBot can see.
- **When it looks**: its **Schedule** (its own, or **On your Chief of Staff's schedule** for a Bot
  that reports to it), and the app events that wake it between looks, such as "A new email arrives in
  Gmail · only if it's a customer complaint". **Add event** picks the app and the event, takes a
  condition in your words, and **Test** tries it on the last few real events of that kind, saying
  which would have woken it and why, before you save it. An event that doesn't match costs nothing.
- **What it raised**: what it raised for you, with **Work on it**, **Useful**, **Not useful** and
  dismiss. Say Useful or Not useful and it learns what is worth raising. What your Chief of Staff held
  back of it is listed after.
- **What it has learned**: what this Bot has learned is and isn't worth raising for you, one point a
  line, on a screen of its own. It reads this every time it looks. Change anything that's wrong, or
  write your own ("Only raise invoices over $1,000"), and press **Save**.
- **Recent looks**: its last few looks, newest first: what woke each, what it read and how it ended,
  with app events it checked and didn't wake for.
- **Proactivity is paused**, when nothing it raised got an answer for a while and it stopped looking.
  Press **Turn back on** to start it again.

What any Bot raised is also on the Bots page, under **Needs you**.

## Wake a Bot when something happens

A proactive check also looks when an event arrives, not only on its schedule: a new email in Gmail,
a Slack message, a new event in Google Calendar, a change in Notion or Outlook, a new file in Google
Drive or a row in Google Sheets, a pull request on GitHub, an issue in Linear or Sentry, an incident
in PagerDuty, an email to an address OpenBot gives you, or any program that can post a webhook.

Ask the Bot in a conversation: "wake up when a customer emails me", or "check when someone mentions
me in Slack, but only about the launch". It lists what you can pick from, and shows you the change
to approve before it makes it. You can stop one the same way.

- **Only when.** Give a condition in your own words ("only customer complaints"). Each event is
  checked against your words first, by a small, quick model call that sees only that event and your
  words. An event that doesn't match costs nothing and doesn't wake the Bot.
- **Your own accounts.** Events from an app come from the account you connected under Apps. Gmail,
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
