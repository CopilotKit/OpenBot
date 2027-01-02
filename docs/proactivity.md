# Proactivity and the Inbox

A proactive Bot looks at the connectors it can read on its own, and tells you when something is
worth your review. It only reads. It never acts for you without asking. Everything about one Bot's
proactivity is on its page, on the **Proactivity** tab. Proactivity is what tells you; Routines is
what does work, so Routines lists your routines and goals, with a row for each proactive Bot that
opens its tab.

Everything your Bots bring you, from every Bot, is in one place: your **Inbox**, in the rail, with
the count of what is there for your review. Checks across Bots, if you use them, look at what all
your Bots found on one schedule, a morning brief at 8:00 your time on weekdays, then every 4 hours,
and bring you only what is worth it.

## Where the Chief of Staff went

In OpenBot 1.5 the Chief of Staff became the **Inbox**. There is no Chief of Staff page or row any
more: what it brought you is in your Inbox, from every Bot, and the regular checks it ran across
your Bots are **Checks across Bots**, under **Settings → Notifications**. Its schedule, the Bots it
covered, its connectors, its instructions and what it held back are all there, as you left them.
Your morning brief is under **Settings → Notifications → Morning brief**.

Asked about the Chief of Staff, a Bot answers the same way: what needs you is in your Inbox, and the
checks across your Bots are under Settings → Notifications → Checks across Bots. Links to the old
Chief of Staff pages open the Inbox or the page of Checks across Bots that holds the same thing: its
**Made** list opens **Made** there.

What your checks across Bots find, and work on, is theirs, never a Bot's. A finding they found opens
as any finding does, on **Found by a proactive check** (it leads to Checks across Bots). Its Inbox
row, its page and the ask in its subthread say they are from **Checks across Bots** (**sent by
Checks across Bots**). While they are working in that subthread, **Run by your checks across Bots**
takes the place of the message box, with **Take over**, and **Back to Inbox** above it. Their
subthread opens beside all your subthreads, never in a list of their own. No Bot list, Bot picker
or search shows a Chief of Staff Bot.

## Turn proactivity on or off

Proactivity has one switch for all your Bots: **Settings → Notifications → Proactivity**. On, your
Bots check what they can read and tell you when something is worth your review, on their schedules
or on the schedule of your checks across Bots. Off, none of them look, and each Bot's proactive
checks are kept for when you turn it back on.

In the team edition an admin sets proactivity for everybody, under Admin → Routines. When an admin
turns it off for you, the switch says so and can't be changed.

## Make a Bot proactive

Open **Bots**, choose the Bot, open its **Proactivity** tab and turn on **Proactive**. It starts
looking at everything it can read and tells you when something is worth your review. To point it at
one thing, press **Add focus** and say what to watch ("my inbox") and what to look for there
("customers waiting on a reply").

Or ask the Bot, in the conversation, to tell you when something happens ("tell me when a deal over
$10,000 closes"), and it offers a proactive check. Or open Routines, press **New routine**, and under
**It should** choose **Only tell you**; the Bot's Proactivity tab opens once it is made.

## A Bot's Proactivity tab

Each Bot's page has three tabs: **Overview**, **Proactivity** and **Settings**. The Proactivity tab
has:

- **Status**: the **Proactive** switch, saying how often it looks. When your admin, or you in
  Notifications, turned proactivity off for all your Bots, it says who.
- **Reports to**: **Checks across Bots**, which decide what to bring you, or **Reaches you
  directly**. Press it to change.
- **What it watches**: its focuses, each opening its own page (on or off, **Run now**, how often,
  remove), **Add focus**, and the connectors it reads. A Bot connected at an AG-UI address looks with its
  own agent, even with no connector OpenBot can see.
- **When it looks**: its **Schedule** (its own, or the schedule of your checks across Bots for a Bot
  that reports to them), and the connector events that wake it between looks, such as "A new email
  arrives in Gmail · only if it's a customer complaint". **Add event** picks the **Event source** (the
  connector) and the **Event**, takes a condition in your words, and **Test** tries it on the last few real events of that
  kind, saying which would have woken it and why, before you save it. When none has reached OpenBot
  yet, Test reads a few recent items from your own account (your latest mail, Slack messages, calendar
  events, issues and pull requests) and changes nothing there. A plain webhook has no past events to
  read, so Test says how to send one. An event that doesn't match costs nothing.
- **What it raised**: what it raised for you, with **Work on it**, **Useful**, **Not useful** and
  dismiss. Say Useful or Not useful and it learns what is worth raising. What your checks across Bots
  held back of it is listed after, each with why and **Raise anyway**, which puts it in your Inbox
  under **For review**.
- **What it has learned**: what this Bot has learned is and isn't worth raising for you, one point a
  line, on a screen of its own. It reads this every time it looks. Change anything that's wrong, or
  write your own ("Only raise invoices over $1,000"), and press **Save**.
- **Recent looks**: its last few looks, newest first: what woke each, what it read and how it ended,
  with connector events it checked and didn't wake for. A look of your checks across Bots that weighed
  what it raised is listed too.
- **Proactivity is paused**, when nothing it raised got an answer for a while and it stopped looking.
  Press **Turn back on** to start it again.

After 14 days without a reply, the Bot's **Activity** and each proactive check's page show
**Paused**. For **Checks across Bots**, look under **Schedule**. While checks are paused,
OpenBot shows no next check time.

The check's row and page explain the pause. Press **Turn back on**, or turn on the row's switch.
In the previous design, you can also open **Schedule** under **Chief of Staff** to do this.
The Bot resumes all its proactive checks on its next pass, then follows its schedule.

What any Bot raised is also in your Inbox, under **For review**.

In the new design, a Bot's **Proactivity** (in its **Bot settings**) lists what it raised as its
**Findings**: everything it found for you, newest first, each with where it stands (**For review**,
**Opened** once you opened it, or **Dismissed**) and the app it was found in. Press one to open it in
Inbox, where you work on it, dismiss it or say whether it was useful. **Show more** lists older ones.
What your checks across Bots held back of it is listed after, each with why and **Raise anyway**. Ask the Bot "what have you found for
me?" and it reads the same list back, with the lines it read in each source.

Each row of a Bot's Proactivity in the new design opens its own page in the side panel, with
**Back** to Proactivity: **Reports to**, **Schedule**, **Add focus**, **Add event** (with **Test**),
**What it has learned**, and each focus's own page, **Proactive check**, with its switch, **Run
now**, how often it looks and **Remove proactive check**. A link to a focus's page, or to any of
these pages of the earlier design, opens the same page over the Bot's Proactivity.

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

## Inbox

Inbox is where you see everything that needs your attention, from every Bot. Open it from **Inbox**
in the rail. Your **Inbox** is one list of everything your Bots bring you, from every Bot: what they raised, the
approvals and questions waiting on you, and your tasks. A row shows the Bot that brought it to you.
A check covering several Bots says **Checks across Bots** in place of a single Bot's name and
picture. A link to an item opens it in place, even far down the list. Inbox has three tabs.

- **For review**: what waits on you, **Now** first, then **Today**, newest first by when each thing
  last changed, the time each row shows. Under it, **Later** keeps what you put off.
- **In progress**: what a Bot is working on, and what it is waiting on.
- **Done today**: what you marked done today, counted in your own time zone. A Bot finishing its
  work never puts it here. Work you started on something a Bot found, and a task its Bot says looks
  done, wait in **For review** until you mark them done. Other work a Bot handed out from your chat
  reports its result in that chat and in its subthread, not in **For review**.

**Open Inbox** from the rail. Its count is the number of things for your review, each counted once,
from every Bot. Pressing it while you're in Inbox returns you to the top. In the list of
conversations, a conversation waiting on you says **Needs your input** on its row.

**Opening Inbox never starts anything.** Reading it, switching tabs, opening a row and closing it
again run no Bot and cost nothing. The old **All tasks** page opens Inbox, and a link to one row of
**All tasks** opens that row in Inbox. The old **Made** page opens **Made** under Checks across Bots.

**Stop checking.** A finding's page has **Stop checking** and what the check watches (**Stop
checking renewals**) beside **Dismiss**. It turns off the proactive check that raised the finding,
as its switch on the Bot's Proactivity does, and keeps the finding. Turn the check back on there.

**Review or answer a row.** Press **Review** (an approval or something to look at) or **Answer** (a
question). The row opens in place, with everything you need to decide: **Allow** and **Deny** on an
approval. A question says what the Bot asks once, with the answers it offers as buttons and a box to
write your own with **Send**; either answers it and the row leaves **For review**, and Inbox's count
goes down. **Dismiss from review** takes a row off the list without answering; **Later** is in the
Bot's chat. Opening, copying or closing it answers nothing. **Esc** closes it
again. A hand-off that ran out of tries has **Open**, to its Bot's **Activity**, where you pick it
up. Something waiting on you always has an answer on its row, even when a Bot asked it in a run with
no conversation of yours to open: work another Bot handed it, its own part of a group conversation,
or a look nobody watched.

**Open where it's worked on.** A row's title opens where the work is: its conversation, or the page
in the service it came from (an email opens in Gmail, in a new tab). A run paused at its limit with
no conversation opens on its row, with **Keep going** and **Stop here**.

**Something a Bot found opens on a page of its own.** It reads as a conversation with the Bot: its
message says what it found, the line under the title says which Bot raised it, what found it (the
thing its proactive check watches, or a check across your Bots), when, and **Open in** the service it
came from. Under the message are the replies the Bot suggests, such as "Draft a reply saying yes",
and a box to write your own. Opening it starts nothing; it only marks the finding **Opened** in its
Bot's **Findings** list, for you alone.

**See what the Bot read.** Where the Bot quoted the lines it read in its source, the source row under
the title opens a preview titled with the app's name ("Google Drive preview"): those lines, as the Bot saw them when it raised the finding, at most 1,000 characters, with anything
that looks like a secret taken out. **Open in** the app goes on to the source itself. A finding with
nothing quoted opens its source in the app, in a new tab, as before. Only you see your findings and
their previews.

**Work on it.** On something a Bot found, **Work on it** is the only thing that starts work. OpenBot
checks your plan first, then starts a new conversation with that Bot for this one thing, takes you
straight into it. From then on the finding is that piece of work: it is in **In progress** while the
Bot works on it, and back in **For review** once the Bot has finished, for you to look over. Press
**Review** there and **Mark done** when you're happy with it, and it moves to **Done today**. If the
work couldn't finish, it is back in **For review** saying **Couldn't finish**, with **Try again**.
Anything that named the finding earlier, such as your morning brief, shows where its work stands
now. This is the same wherever **Work on it**
shows: the finding's page, a card in a conversation, or a Bot's page. A reply you pick or write does the same, with your words in it: the
Bot answers your reply with the item in front of it. For something your checks across Bots brought
from one other Bot, you reply to that Bot, which does the work.

The new conversation is a subthread named after the finding. It opens on the finding: **Found by a
proactive check** (it leads to that Bot's proactive checks, or to Checks across Bots for what they
found), what the Bot found, what it was asked to
do, marked **sent by** the Bot (or your reply, if you wrote one), and then the Bot's answer. When the
Bot says the work looks done, its row in the Inbox opens to the result, with **Copy**, **Mark done**
and **Keep open**. If the Bot's work couldn't start or finish, the subthread still opens on the
finding, says **Couldn't finish** with the reason above the message box, and offers **Try again**.
That is the only notice for it: the conversation doesn't also say under the ask that the turn
failed. A message you send after it that fails says so under that message, as usual.

**A finding you started says where its work stands.** Open it again (from its Bot's **Findings**
list, say) and its page says so: the Bot is working on it, needs your answer, has answered, is
**Done**, or **Couldn't finish** with the reason and **Try again**. **Open conversation** takes you to
its subthread. It only says **Done** once the work is done. Where the Bot's work on it couldn't
finish, the finding is back in **For review**: its page says **Couldn't finish** with the reason,
**Open conversation** goes to where the Bot tried, and **Try again** starts the Bot on it once more,
in that same conversation, which says so too, with the same **Try again**.

**Where it was found.** The source row names the app the Bot read it in and the site its link goes
to ("Notion" over "notion.so"). It never shows what the Bot used to read it.

The Bot drives that subthread: it is listed under **Bots are driving**, and above the message box it
says **{Bot} is driving** with **Take over**. Take over to write in it yourself; the Bot pauses (the work
says **You took over**, never stopped) and waits while you drive. **Hand back to {Bot}**, in the message box's **+** menu, gives it back, and
the Bot carries on from where you left it.

**Now or Today.** A Bot says how soon something needs you. **Now** is a decision or a risk that
can't wait: you get a notification within a minute, and it goes to the top of **For review**.
Everything else is **Today**: it waits for the next of your checks across Bots and for your morning
brief. When a Bot that reports to your checks across Bots raises something for Now, they look at
once. Every Bot can say this, built in or connected over AG-UI.

**Dismiss from review.** **Dismiss** takes a row off **For review**, for you alone. It answers
nothing, declines nothing and stops nothing: an approval or a question still waits in its
conversation, and a task carries on. Something a Bot found isn't raised again for 30 days. Anything
else comes back by itself when it changes.

- **Undo**: for a few seconds after you dismiss, a bar at the bottom says **Dismissed from review**,
  with **Undo**. It stays while your pointer or keyboard is on it. **Cmd+Z** (Mac) or **Ctrl+Z**
  (Windows) undoes it too, when you're not typing in a box.
- **Restore finding**: after the bar has gone, a finding you dismissed still has **Restore finding**
  on its page, which puts it back in **For review**.

**Later and Bring back.** **Later** on an approval or a question moves it to the **Later** section,
out of **For review**, without answering it. It still waits in its conversation, and it comes back by
itself when the Bot asks again or changes what it asks. **Bring back** puts it in **For review**
again.

**Bring back something you took off the list.** Nothing you dismiss or mark done is deleted. Bring it
back and it is where it was: something a Bot found, or a question you put down, is in **For review**
again, and a task you marked done opens again. What can't be undone stays as it is: a question you
answered, an approval you decided, something a Bot already started on or a newer find replaced, and a
hand-off that's over. You can also ask a Bot: "bring back the venue question I dismissed".

**Read back what was done or dismissed.** However long ago, a page at a time, each under its day:
Today, Yesterday or the date. Under **Done today** in Inbox, press **Done before today** or
**Dismissed** to open it, and **Load more** for the next page; press it again (**Hide done before
today**, **Hide dismissed**) to fold it. Something you dismissed has **Bring back to review**, which
puts it back in **For review**. Ask any of your Bots what was done last week, or what you dismissed.
**Done today** is today in your own time zone, the same on every device.

**Reconnect an app a task stopped on.** When a task stops because your account for an app is signed
out, its row under **For review** names the app as offline and its button says **Reconnect**. Press
it: the row opens in place with the app's sign-in. Once you're signed in again the task carries on by
itself, and the row leaves **For review**. OpenBot knows the app is signed out from the app itself,
never from what the Bot wrote. In a conversation's list of subthreads, the same task shows as
**Offline** under **For review**. A Bot reading your Inbox sees which app each stopped task needs.

**Reopen, Stop, Continue and Try again.** A task marked done, today or before, has **Reopen** on its
row, which puts it back where its conversation left it. A task a Bot is working on has **Stop**, which
keeps what it already finished. A task that didn't finish opens with **Review**: **Continue** runs a
task you stopped again, **Try again** runs one that couldn't finish again, and one OpenBot stopped at a
limit has **Continue** to its conversation, where your reply carries it on. A task that can't run
again has only **Mark done**. Each is what the task's own buttons do in its conversation.

**What else a row says.** In progress, a row says what its Bot is waiting on (**Waiting on a
connector**, **Waiting on another Bot**) in place of the time, or **You took over** for work you've
taken over from its Bot and not yet handed back. One that hit a passing problem, such as
a service limiting requests, says **Trying again at** the time it will try again by itself. Opened, a row says what it asks of you
where its button doesn't (a **Decision**, an **Action**, **For information**), the service it came
from, the Bots it came from when another Bot raised it, and **Open** the page it was read from, in a
new tab. With nothing for review, **For review** has **Check now**; with no Bots yet, **New Bot**.
When proactive checks are off for you, **For review** says so, with **Notification settings**.

**Check now.** The arrows beside Inbox's title run one check across your Bots at once. When it ends
it says what it found, **One new finding from** the Bot that found it, or **No new findings**, and
the arrows' label keeps it until the next check. **Raise anyway** on something your checks held back
says **Added to Inbox** and opens Inbox, where it is in **For review**.

**Search.** The search button at the top right of Inbox, on a computer and on a phone, opens
**Search**, the same as ⌘K or Ctrl+K (see **Search everything, and filter your conversations** in
[Using OpenBot](using-openbot.md)). Type a row's title to find the conversation it's answered in.

**Only you mark a task done.** A Bot can say a task looks finished; it stays on your list, marked,
until you mark it done or say it isn't finished.

**An approval you haven't answered doesn't hold up a task.** The task finishes every step that
doesn't need it, then brings the approval back to the top of **For review**. When you allow it, the
task carries on with it.

**Deleting a conversation clears what it was waiting on you for.** Its questions, approvals and the
work its Bot handed to another Bot stop waiting on you, and leave your Inbox. Every way a
conversation is deleted does this: by you, by a Bot you ask, or when a Bot is reset.

**Ask a Bot.** Any Bot can do these for you, built in or connected: "what's in my Inbox?", "dismiss
the Westlake finding", "put the region question off until later", "bring it back", "what did I
dismiss this week?", "mark the venue task done". A change shows you a card first, as your approval
settings say, and then the row as Inbox now reads it. Marking a task done asks every time. "Stop the
board report", "try the venue booking again" and "reopen the invoices task" do what the task's
**Stop**, **Try again** and **Reopen** buttons do, and ask every time in a run nobody started.
Stopping keeps what the task already finished. A Bot does these with its `manage_tasks_list` tool.

## Checks across Bots

What the Chief of Staff did across your Bots is under **Settings → Notifications**. The first group
there has three rows:

- **Proactivity**: the switch for all your Bots, the same as above.
- **Morning brief**: opens the brief's own page (below).
- **Checks across Bots**: one regular check of what all your Bots found, on one schedule. It opens
  a page of its own.

**Opening these pages never starts anything.** They make nothing and run nothing, and cost nothing.
If you have never used checks across Bots, the page says **Not set up yet** with a **Set up** button.
This page is the only place they are offered: Home and the Inbox never ask you to set them up. Set
up includes every Bot you use, on the default schedule, and its first check runs at once. New Bots
you start using join switched on. A Bot shared with you counts once you have talked with it in the
last 30 days.

Checks across Bots are a background check, not a Bot: there is no Bot to pick, and none to talk to.
They don't appear in your Bots list, in the rail or in Explore Bots.

On **Checks across Bots**, after the **Pause checks across Bots** switch (your Bots still check on
their own schedules), there are seven parts, each on a page of its own:

- **Check frequency** (the **Frequency** row, under **Schedule**): **Every 4 hours** (the default),
  **Every hour**, **Twice a day** or **Once a day**. It applies to the Bots that report here. Beside
  it, **Morning brief** opens the brief's own page, which has its own time, and **Wakes when** says
  what starts a check between scheduled ones (an event in one of your apps, with a condition if you
  gave one) and opens where you change it.
- **Bots to include** (the **Bots** row, under **What to check**): a switch for each Bot whose updates
  are included. Turning one off leaves its own checks in place. Where each Bot reports is chosen in
  its own Proactivity settings.
- **Connections to read** (the **Connections** row): a switch for each of your own accounts these
  checks read. They only read, never change anything, and never give a Bot access. **Manage
  connectors** opens Connectors.
- **What matters to you**: the private instructions these checks follow. They don't change how any
  one Bot replies. **Previous versions** lists the earlier ones, each with **Use this**, and **Reset
  to default** saves the default as a new version. Under it, **What it has learned**: what these
  checks learned from what you found useful, and what you didn't, one point a line, to change.
- **Where pings go** (under **Reaching you**): where what these checks raise reaches you, such as
  "Push · Slack" or "OpenBot only". It opens **Something needs you**, the same page as that row under
  **Where updates go** on Notifications, with a switch for each way this OpenBot can send it. Only
  what can't wait is sent; the rest waits for your morning brief.
- **Recent checks**: every check from the last 30 days, what started it, what it read, how it ended
  and what it cost, for every Bot or one. **Check now** runs one at once: it is what **Look now** was
  on the Chief of Staff's page, a look across your Bots and connectors now, without waiting for the
  next. A check is a run your plan pays for, so with no card on file (once any free runs are used)
  OpenBot asks for one first, and the check waits until there is one. Under them, what was raised or
  held back of what your Bots reported, and how many checks were used.
- **Held back**: what was weighed and didn't need you, each with **Raise anyway**. The row shows only
  while something is held back.
- **Made**: the artifacts the Bots these checks cover made for you, newest first, each opening where
  it lives. It was the **Made** tab of the Chief of Staff's page.

Each change saves at once. The old addresses of the Chief of Staff's settings open these pages.

In the design before OpenBot 1.5, the Chief of Staff's own settings also had **Who checks**, to choose
which Bot runs these checks. The new design doesn't: the checks keep running on the Bot they already
had.

### What checks across Bots do

On their schedule, a morning brief at 8:00 your time on weekdays, then every 4 hours, unless you
choose another, the Bots they cover look, what doesn't need you is dropped, and the rest is raised in
your Inbox, under **For review**. Between those, they also look when a Bot that reports to them
raised something, with no more than one extra look in an hour. One look asks up to 8 Bots; the rest
wait for the next.

What a Bot that reports to them finds is in your Inbox, under **For review**, from the moment it is
found. Their look only decides whether it stays there: they raise it to you, or hold it back with a
reason you can read, and **Raise anyway** brings it back. Something a look neither raised nor held
back, because the look stopped early or didn't decide, stays in **For review**. Only a hold, with its
reason, takes a finding out of your Inbox.

How often the Chief of Staff looked is now the checks' **Frequency**: how often they look, every 4
hours unless you choose another. Their schedule is the one schedule for every Bot that reports to
them: those Bots look when they run, not on their own **How often**. Changing it changes it for all of them at once. A Bot that
reaches you directly, a Bot they don't cover, and every Bot while you have no checks across Bots keep
their own schedule.

They also read your own connectors, the ones you connected with your own account, so they can catch
what no single Bot owns. They only read them, never change anything in them, and you can switch each
connector off for them. That gives no access you hadn't already given OpenBot.

They watch what is in flight in OpenBot itself: open tasks, approvals waiting on you, hand-offs
between Bots that stalled, routines and checks that failed, and connectors whose connection broke. A
task that finishes or stalls, and the rest of these, wake them between looks (no more than one extra
look in an hour), and they decide what reaches you.

They never act for you. Anything they suggest asks you first. They run in the background, private to
you; what they find reaches you in your Inbox. (In the design before OpenBot 1.5, the Bot that runs
them was listed with your Bots, you could talk to it, and any of your own Bots could take the job.)

A setup from before every 4 hours was the default, and still on every hour, moves to every 4 hours
once. A schedule you chose stays as you chose it, every hour included.

### Ask a Bot to change them

Any of your Bots can read and change your checks across Bots for you, built in or connected:

- "How are my checks across Bots set up?" shows the last and next check, their instructions and
  the Bots they cover.
- "What was held back this week?" lists what your Bots reported, each marked **Raised** or **Held
  back**.
- "Stop checking Recruiting" or "let Support reach me directly" changes the Bots they cover.
- "Keep back newsletters" saves new instructions as a new version, and "put back version 2" or
  "reset the instructions" brings an older one back.
- "Stop reading Slack in my checks" switches a connector off for them, or back on.
- In the design before OpenBot 1.5 only: "Have Sales run my checks" gives the job to one of your own
  Bots, and "go back to OpenBot's own" gives it back.
- "Pause my checks across Bots" stops them, and "start them again" starts them.
- "Set up checks across my Bots, but leave Finance out" shows you who they will hear from on a card,
  and makes the change when you press Allow.

A Bot does each of these with its `manage_chief_of_staff` tool.

Reading answers at once. Every change asks you on a card first, every time, showing what changes,
and never happens in a routine, goal, check-in or hand-off: only when you ask for it in a
conversation. Your checks across Bots are yours alone; nobody else's Bot can read or change them.

## What your Bots looked at, and how many looks a day

Every time a Bot looks is kept for 30 days: when, which Bot, what woke it (its schedule, **Run now**,
something one of your Bots raised, or a change in a connector), what it read, what it found, and what it
cost against the day's looks. A check across your Bots names the Bots that looked in it, and lists
what it held back. A change in a connector that was checked and wasn't worth waking a Bot for is
listed too, as checked, not woken.

Ask any of your Bots, in a conversation, built in or connected:

- "What did my Bots look at today?" or "why did my checks look at 3pm?" lists your looks, newest
  first, for every Bot or one, and for one kind of wake-up.
- "How many looks have I used today?" shows today and this week, by Bot and by what woke them,
  against the day's limit.
- "Raise the lunch move anyway" brings a report your checks across Bots held back to you, in your
  Inbox under **For review**, and teaches the Bot it came from that it was worth raising. It shows you
  the item on a card and asks first, and does it once: asking again changes nothing.

Ask in [a conversation of your own](how-openbot-works.md#what-a-bot-shows-only-to-you): in one other
people read, a Bot doesn't show these or raise anything.

Each Bot that looks has the day's looks for each person (24 unless an admin set another), counted
over the last 24 hours, and the same again for **Run now**, so pressing Run now never costs a look
on the schedule:

- A check across your Bots counts once, on the Bot that runs it, with every Bot that looks in it.
  The Bots that report to it don't each spend their own.
- A Bot on its own schedule counts its own looks.
- A look that was skipped costs nothing. A look woken by a change in a connector is held to the event
  limits instead.

Past the limit, a look is skipped and says so, and the next one runs once the oldest look is a day
old.

## Your morning brief

On weekdays, within half an hour after 8:00 your time, your checks across Bots take their first look
of the day. They start at the same minute every day, a minute of your own, so not every brief starts
at once. They bring your Inbox up to date and post one brief in the conversation of the Bot that runs
them, with a notification: its read of the day, what is for your review with Now first, and what your
Bots are working on. Where it can, it drafts a first step for you to review, such as a reply. Nothing
is sent until you say so. Click an item, or its **Open**, to go where you answer it, as in your Inbox.
Open the conversation later and the brief shows what has been done since. Your Inbox stays the one
list: there is no separate morning page.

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
in, else the zone most people in your organization use, else UTC. The **Morning brief** page shows
the zone it's using. A guess from your activity, your organization or UTC is never kept as yours:
the moment one of your connectors names your time zone, your brief moves to it, and a day you were
already briefed isn't briefed again. A device on another time zone later never moves a zone that is
yours; the **Morning brief** page offers the move instead.

**When you're away for 2 weeks.** If you haven't done anything in OpenBot for 2 weeks, your checks
across Bots stop on their own: no morning brief, no checks on their schedule, no Bots asked to look
for you, and no notifications from them. Signing in, starting a run, sending a Bot a message and
answering an approval count; what your Bots do for you on their own doesn't. They start again by
themselves after the next thing you do, with nothing to switch back on, and the next check comes on
its usual schedule.

**When nothing it raised got an answer for 14 days.** Your checks across Bots pause themselves, as
any Bot's proactivity does, and no morning brief comes until you turn them back on. Every place that
shows your brief says **Paused** in place of when the next one comes: **Settings → Notifications**,
the **Morning brief** page, **Checks across Bots**, and the same places on your phone. The **Morning
brief** page says why and offers **Turn back on** in one press. Your brief's own switch and time stay
as you set them, and the next brief comes at its usual time once they are back on.

To change it, open **Settings → Notifications → Morning brief**: a switch to turn it off or on, the
time it's set for, the time zone it uses, and when the last one came. **Last brief** opens the
conversation it was posted in, where every earlier brief is too. Or ask any of your Bots: "turn
off my morning brief" or "brief me at 7:30 instead".
