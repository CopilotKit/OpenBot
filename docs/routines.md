# Routines

A routine is a standing instruction: something a Bot carries out on a schedule instead of waiting to
be asked. "Every weekday at nine, summarize what changed in this channel overnight" is a routine, not
a message — it fires on its own, for as long as it stays switched on, and its reply lands in a channel
the same way any other message from that Bot does.

## One list

Routines and goals are one list, on each Bot's Routines page (`/bots/<id>/routines`) and, for every
Bot at once, on Routines in the main menu (`/routines`). A goal is a routine with an outcome to reach.

Proactive checks are not in the list. Proactivity is what tells you and Routines is what does work,
so a Bot's proactive checks (what it watches, each a check-in in the API, `checkIn`) are on the Bot's
**Proactivity** tab (`/bots/<id>/proactivity`, [Proactivity](proactivity.md)). A Bot's Routines page
keeps a row pointing to that tab, and Routines in the main menu has a **Proactivity** section with a
row for each proactive Bot (`ProactivityPointer`). Making one from **New routine** with **Only tell
you** opens the Bot's Proactivity tab once it is made. The server keeps routines, goals (in
`responsibilities`) and proactive checks (in `proactive` settings) apart, and the lists draw routines
and goals together (`app/src/lib/routines/merged.ts`, given no check-ins).

**Routines in the main menu is a box and the routines grouped by Bot.** Under its heading sits one
box (`RoutineBox`): say what a Bot should do and when in a sentence, and press Send or Enter. It is
a taller rectangle, a few lines high, and it is Home's message box with only its `@` menu. Name the
Bot with **@**; with no @, it goes to your default Bot, as on Home (see [The box](#the-box)). Below the
box are the person's routines and goals in one group per Bot (`BotGroupSection`), then the Proactivity rows. A page
with no routine on it also offers three example sentences; pressing one only types it into the box.
The page has the usual heading ("Give your Bots some work" while it is empty) and no New routine
button: the box is how a routine is made. If one of
the reads fails, the groups that did load stay and a line above them says which part is missing
("Couldn't load your goals").

A group is the Bot's orb, its name (a link to that Bot's own Routines page) and how many rows it has.
Bots you have hidden come after the ones you haven't, and a Bot a row names that no list knows is
drawn as "A Bot", without a link. A Bot that is in both lists for a moment after being hidden or
unhidden is one group, in the shown position (`routinesByBot`, `app/src/lib/routines/by-bot.ts`).
A Bot with nothing to show has no group.

Each row is one line: an icon (a clock for a routine, a target for a goal; a spinner while it is
running, a pause mark while it is off), its name, and **one fact** about it. The rows below still
describe a proactive check, which `mergeRoutines` can draw, though the Routines lists no longer
pass it any. The fact is the first of these that applies (`rowFact`):

1. **Running now**, while it is working: a run that has started and not finished, or for a goal, one
   of the routines that run it; for a proactive check, while it is checking.
2. **What went wrong last time**, in amber: a failed or skipped run, "Its conversation was deleted",
   or "Couldn't check last time" for a proactive check. A goal has none of its own.
3. **Paused**, or for a goal **Completed**, dimmed.
4. **When it starts**: a routine's schedule (with its time zone when that is not the reader's), a
   goal's starts in words, or "Checks" and how often for a proactive check.

Inside a group the rows run in five bands (`band`), and a tie keeps the order the lists came in:

1. Running.
2. Warning.
3. On and with a next start, soonest first. For a goal, its soonest enabled routine.
4. On with no start: a goal that only runs when asked or when an event wakes it.
5. Off: paused, or a goal that is completed.

A row opens the record it came from: `/routines/schedules/<id>`, `/routines/goals/<id>` or
`/routines/check-ins/<id>` (the address keeps the API's name).

A Bot's own Routines page keeps its rows, every one the same sentence in four parts:

- **What** it is: the routine's instruction, the goal's title, or what the Bot's proactive check watches.
- **Starts**: a routine's schedule; for a goal, the routines that run it and the events that wake
  it, or when you ask; for a proactive check, its **How often**, or the schedule of your checks
  across Bots when it reports to them.
- **Does**: whether it acts, or only tells you.
- **Until**: until you stop it, or, for a goal, the outcome that completes it.

A routine that runs a goal is not a row of its own: it is one of that goal's starts, so the goal's
row carries it. Rows that are working (on, active, not paused) come first. The switch for proactivity
from all your Bots is not on Routines: it is **Proactivity**, the first section of Settings →
Notifications (`CheckInsSection`), in every edition. In the team edition an admin turns proactivity
on or off for everybody, and limits it, in Admin → Proactivity (under Routines in Admin's sidebar,
at `/admin/proactive`).

Old addresses redirect here: `/responsibilities` to Routines, and
`/bots/<id>/responsibilities` to the Bot's Routines page.

**In the new design there is no Routines page.** Routines is **Routines for all Bots**, a side panel
beside whatever you are looking at: open it from **Workspace** on Home, from **Routines** under
Every Bot in Settings, or from **Routines for all Bots** under a Bot's own routines (its chat's
**Routines**). It has the same box, with the three example sentences under it while you have no
routine, then each Bot's routines and goals under a row with its orb, its name and how many it has
(the row opens that Bot's Routines), then a row for each proactive Bot. A routine's or goal's row
opens its own view in the panel, where its **Routine on** or **Goal on** switch, **Run now**, **Edit**
and its runs are. The box's **Finish** opens New routine over the panel, filled in from your
sentence.

Every address of today's Routines pages opens in the panel too, over the screen you are on when the
link is inside OpenBot (a card in a conversation, a row in Settings, a Bot's answer, search), and
over Home when it comes from outside (a bookmark, an email, a reload), where the address is then
replaced so Back and a reload don't open it again (`app/src/components/bot-settings/bots-address.tsx`):

- `/routines` and the old `/responsibilities`: Routines for all Bots.
- `/routines/new`: Routines for all Bots with New routine over it, for the Bot and conversation the
  address names (`?agentId=`, `?channelId=`).
- `/routines/schedules/<id>`: the routine's view; `/routines/schedules/<id>/edit`: the same, with its
  Edit form open over it. `/routines/goals/<id>`: the goal's view.
- `/routines/check-ins/<id>`: the Bot's Proactivity, where a proactive check lives; Routines for all
  Bots when the check is no longer there.

## See how a routine went

Open **Routines** in the main menu and choose the routine. Its row already says how the last run
went. On its page, **Runs** lists every run, newest first: how it ended, what started it and when,
with **Open conversation** beside it for the conversation it ran in. A goal's page has its own
**Runs**. Or ask any of your Bots "how did
my morning routine go?"; it reads the same runs with `list_routines`.

## See how far a goal has got

Open **Routines** in the main menu and choose the goal. Where the goal has a number to reach (a
count, an amount, a percentage), it shows where it stands against its target, such as "4,400 of 5,000
signups" or "14.2% · Target 16%", with a bar that fills as it gets closer. Otherwise it shows the
Bot's latest result in words.

The number comes from the Bot working on the goal. Each run records its result with
`report_goal_progress`, and when the goal has a number it also gives `measure`: where it stands now
(`current`), the number that meets the goal (`target`, above zero) and the unit (`unit`, such as `%`
or `signups`, or none). A run that reports only words keeps the last number. The API carries it as the
goal's `measure` (`current`, `target`, `unit`), or null for a goal with no number, beside `progress`,
the result in words, which older apps go on reading. Every Bot can report it, built in or connected
over AG-UI, because the goal's tools are the same for all of them. Ask any of your Bots "how close is
my signups goal?"; it reads the same number with `list_goals`.

## What each run starts from

Each run of a routine picks up where the last one left off. Its Bot is sent the conversation the
routine posts in: what you said there, its answers to you, and the runs before it, with what they
found and reported. So an instruction like "report only what's new since last time" works, and a
run doesn't redo what an earlier one already did. When the conversation grows past what the model
can take, OpenBot condenses its older part into a summary, as it does for any long conversation,
and later runs go on from that summary.

This is how a scheduled task that belongs to a conversation runs in Claude Code (a loop in a
session, or a project's thread), ChatGPT (a task scheduled in a chat) and Codex (a thread
automation): each run returns to the same conversation with its context.

Routine runs are not in your Inbox: **Done today** in your Inbox is what on that list you marked
done today, and it links here.

## When a run has nothing to report

A run that finds nothing you need to know stays quiet. Its Bot answers "Nothing to report.", and
OpenBot keeps that on the run, under **Runs**, and in the conversation's history, but doesn't post it
as news: the conversation doesn't turn unread, no notice comes, and the Bot's orb gets no mark. A run
that finds something posts it as always. What the run asks you (an approval or a question) still waits
for you in Inbox, whatever it reports. It works the same for every Bot, built in or connected over
AG-UI, because the rule is in the run's own instruction. Codex's automations and ChatGPT's tasks do
the same: they tell you when a run found something worth reporting.

A run you start with **Test** always shows what it said, even when there's nothing to report.

## Creating one

Three ways, and either of the first two writes a routine or a goal with the same store calls.

- **The box**, on Routines in the main menu. See [The box](#the-box).
- **New routine.** A Bot's Routines page has **New routine**, and the box's **Finish** opens it
  when a sentence needs more; either opens one screen (`/routines/new`). It asks, in order: **Bot**,
  **What to do**, **It should** (Act for you or Only tell you), **Starts** (On a schedule, When
  something happens, or Now, once), then, under **Advanced settings**, **Done when** (optional),
  **Posts in**, and **Name**. In the new design it opens in a dialog over the Bot's Routines, and its
  button is **Create**. It does
  not ask whether you want a routine, a goal or a proactive check; the answers decide: `planRoutine`
  (`app/src/lib/routines/plan.ts`) turns them into a plan, and `createFromPlanMutationOptions`
  writes it:
  - Act on a schedule with nothing in Done when is a routine
    (`POST /api/v2/organizations/{organizationId}/routines`, which writes it exactly as
    `create_routine` does).
  - Act on a schedule with an outcome is a goal that ends when met, plus a routine that runs it.
  - Act when something happens is a goal with that subscription.
  - Now, once is a goal, run at once.
  - Only tell you is a proactive check, with **How often** in place of Starts and Done when. It is
    offered only while an admin allows proactivity.

  A Bot's own Routines page opens the same screen with that Bot already chosen. If a goal is saved but its schedule is refused, the goal is paused, and
  the screen says why its schedule was refused.
- **Ask a Bot**, in a conversation: "every weekday at 9, post the standup notes here." Anything the
  form's schedules do not cover ("every other Tuesday") goes this way. The same Bot can list what is
  standing, change one, or delete one, all by being asked. A scheduled routine's name, instruction,
  schedule and time zone can also be changed with **Edit** on its own page
  (`/routines/schedules/<id>/edit`).

### The box

The box makes what the sentence says, or says in a line under it why it didn't. Nothing is written
until the server has read the sentence and the answers pass the form's own rules.

**The Bot.** There is no Bot picker. The box is Home's message box (`Composer`) with only its `@`
menu and no `/` skills; `@` lists your Bots, one per sentence, as a chip, and the sentence sent to
the read is the words without the chip. A sentence with no @ goes to your default Bot, as it does
on Home (`pickBotFor`, in the app, with no request and no model), and the line then names the Bot
that took it.

**The read.** The box sends the Bot, the sentence (at most 2,000 characters) and the browser's time
zone to `readRoutineSentence` (`POST /api/v2/organizations/{organizationId}/routines/read`, in
`api/openapi/schedules.yaml`). It is a read: it **writes nothing**. It asks the model to put the
sentence into the same answers as New routine (What to do, a name, It should, Starts, the schedule as
five cron fields, Done when, Posts in, How often, a time zone) and says which of four things came
back, in `outcome`:

- `ready`: the answers are complete.
- `needsMore`: a routine, with something left out. `missing` is `time`, `event` or `once`.
- `refused`: the sentence asks for something a routine can't do. `detail` is the sentence for the
  person, and `fix` is `connectApp` or null.
- `notRoutine`: the sentence isn't a request for one.

A repeated request with the same `Idempotency-Key` and body returns the first reading without asking
the model again. A web session, an API key, or an app with `routines:read` may call it.

**What it makes.** A ready reading goes through `planRoutine` and `createFromPlanMutationOptions`,
the two calls New routine makes, so the same rules decide what kind of thing it is:

- A sentence that acts on a schedule is a **routine**.
- One that acts on a schedule toward an outcome ("until the contract is signed") is a **goal on a
  schedule**: a goal that ends when met, with **Done when** the outcome, and a routine that runs it.
- One that only tells you is a **proactive check**, with how often it checks.

The schedule and time zone the sentence gave are written as given, so "every other Tuesday" or "9am
Eastern" is not turned into the picker's nearest shape. When the Bot is not told where to post, a new
conversation is made and named after the routine, as the form does. The line then says "*Bot* took
"*name*" · *when it starts*", with when it starts in the words its row uses ("Weekdays at 09:00",
with the time zone when it isn't the reader's), read from what the server made. It offers **Open**,
which goes to the new routine, goal or proactive check, and **Undo**.

**Undo** deletes what was just made: the routine; a goal and the routine that runs it; or the
proactive check (`undoMadeMutationOptions`). The line then reads "Removed." Undo is offered only on that
line; later, a routine is deleted from its own page as before.

No line has a close button. A line goes when the next sentence is sent or the page is left.

**What it sends to the form.** When the sentence is a routine but isn't enough to make one, the line
says what is missing in the Bot's words and **Finish** opens New routine with the answers so far and
the Bot already chosen:

- **No when**: "*Bot* needs to know when for "*name*"".
- **An event**: it starts when something happens, and the sentence didn't say which: "*Bot* needs to
  know which event starts "*name*"".
- **Now, once**: the sentence is something to do once, at once, which the form does and the box
  doesn't: ""*name*" is something to do once, now. Finish it on the form."

A sentence that isn't a routine ("Couldn't read that as a routine.") and one the server couldn't read
at all (no model set up, or no answer) are said in a line with no action. **Finish** stays only for
a sentence that needs a time, an event or a once-only start. Answers that break one of the form's
own rules are refused in the line; the rules are the form's (`brokenRules`,
`app/src/lib/routines/rules.ts`), so the box and the form refuse the same things.

**The refusals.** The line is amber, says why, and keeps the sentence in the box so it can be
changed. The server refuses, each in a sentence of its own, what a routine can't do: running more
often than every 15 minutes, a proactive check that looks other than every hour, every 4 hours, twice a day
or once a day, a web page to watch, something once at a set time ("tomorrow at 9"), a schedule five
cron fields can't say, a connector the Bot can't read, and a proactive check for a Bot that can't read any of
your connectors yet. The last two come with **Connect**, which opens Connections. It never moves a
sentence to the nearest thing allowed, because a moved time is a guessed time. The box refuses two
more before it writes anything: an admin has turned proactivity off ("Your admin turned proactivity
off, so *Bot* can only act for you."), and the Bot already has a proactive check on that subject
("*Bot* already watches "*subject*"."). The 20-enabled cap and the 15-minute floor
(see below) still apply at the write, and so does taking back a goal whose schedule is refused. A
write that fails says why and keeps the sentence. A write that may have been saved (its answer never
came back, or a goal whose schedule was refused could not be taken back) says "It may have been
made. Check the list before sending it again.", clears the sentence, and sends nothing a second
time.

Connections > Routines points to the Routines page, and the New Bot form shows an example beside
Routines under "Connectors it can use".

**Always on.** Every Bot can do this, in every edition. The server adds Routines at startup and gives
every Bot all of its tools, including the write tools `create_routine`, `update_routine` and
`delete_routine`. A Bot made later gets them the first time it runs. Routines can't be turned off, and
its tools can't be taken from a Bot: the server answers `403`. A Bot still asks before each write
while Ask before is at Every change, and `delete_routine` asks as any delete does, unless the person allowed
it for the conversation or always (see [Approvals](approvals.md)).

**Goals too.** The same connector carries a goal's tools for a conversation: `create_goal`, `list_goals`,
`update_goal`, `run_goal`, `pause_goal`, `resume_goal` and `complete_goal`, beside the trigger tools
that wake a goal. Asked for a goal, a Bot makes one that reports into the conversation it was asked
in, or into another the person names, and it shows on the Bot's Routines page. A goal has no schedule of
its own: it runs when asked, or when an event wakes it. A goal's own run is not given these copies,
because it already holds the goal's own tools.

**What starts a goal.** A Bot can change what one of the person's goal triggers listens for, as
Triggers on the goal's page shows it, with `update_trigger`: which events start the goal, one field an
event must match, a GitHub trigger's repository, an email trigger's allowed senders, and a Slack
trigger's mode, phrases, reactions and channels. Only what it names changes; the trigger keeps its
address and key, and never changes kind. Its key or signing secret never goes through a conversation:
the person replaces it on the goal's page. The person sees the trigger before and after, and a change
nobody asked for in a conversation asks them every time.

**Trying a trigger.** A Bot can run a sample of one of the person's goal triggers with
`run_trigger_sample`, as **Run sample** does: the goal starts now, as if the trigger had received an
event it listens for. OpenBot makes that event itself (the first event the trigger names, or its
kind's usual one, with the field it must match) and marks it as a sample; nothing is sent to or from
the outside. The run is real work, so the person sees what it does and says yes first, and a routine,
a goal or a check-in can't start one, so one piece of work never starts another. A paused goal, a
completed one or a paused trigger runs no sample.

**A goal's starts, in the new design.** Open a goal from the plan panel (its chat's **Goals**). Under
**Starts** are the app events it is subscribed to, each with its exact name, and its triggers. An
event that nothing on this OpenBot sends says it never starts the goal, and what to do instead. Each
trigger has its switch, and **Trigger options** beside it opens what it takes to wire it up: the URL
to copy (**Copy URL**), an email trigger's address (**Copy address**), its key (**Show key**, **Copy
key**, **Copy header** for a webhook, **Replace key**), and a vendor's signing secret to paste or
replace (**Save secret**). Under them:

- **Run sample** starts the goal now with a sample of an event the trigger listens for, and its reply
  appears in the goal's conversation. It says why when it can't: the goal or the trigger is paused,
  the goal is already running, or the goal is complete. An older server doesn't offer it.
- **Edit trigger** changes what it listens for, in the same form as adding one, and **Save** keeps its
  address and key. A completed goal's trigger can't be edited.
- **Remove trigger** asks first; its past runs stay.

**Trigger** beside Starts opens **Add trigger**: **Source**, then for Slack **When** (the Bot is
mentioned, a phrase, a reaction, any message), its phrases or reactions and its channels, and for the
others a GitHub repository (owner/name) or an email trigger's allowed senders, the events it listens
for, and **Match a field** (one field an event must equal). Slack also asks its team ID, and Linear,
Sentry and PagerDuty a signing secret, which can wait. The new trigger's options open at once with its
new key.

A Bot can also list the GitHub repositories whose events reach the person's goals (Repositories on
GitHub's page in Connectors) with `list_github_event_sources`, and stop one with
`disconnect_github_events`, as Remove there does: its webhook secret is retired, and the goals that
listen for GitHub events stop hearing from it. That can't be undone, so it asks every time, and a
routine, a goal or a check-in can't do it. Both act as the person, through the same operations those
screens call, so another person's trigger or repository is not found. These tools load when a Bot
needs them, and any Bot gets them, a connected one included.

A goal that repeats is never completed by one of its runs. It repeats when it was made `recurring`,
or, unless it was made `endsWhenMet`, when an enabled routine of its Bot runs it or an event wakes
it. Its run is told so, records its result with `report_goal_progress`, and is refused
`complete_goal`; only the person ends it. Asked to run a completed or paused goal, `run_goal` says
so instead of running nothing.

A goal that a routine or an event starts can still be completed by a run that meets its outcome, when
it is made `endsWhenMet`; without it, a goal a routine or an event starts repeats and a run never
completes it. It never combines with `recurring`: the
store and `parseResponsibilityInput` refuse both together. Completing a goal by any path, a run or
the person, switches off the routines that run it (`routineRunsGoal`): those whose `goal_id` is that
goal, and an older routine that names it by id or whole quoted title. An older routine that also
names another goal of its Bot that is not completed stays on, so that goal still repeats; it is
switched off when the last goal it runs completes (`switchOffRoutinesOf`). A goal made on the New routine
screen may have no success criteria, and its run is then told the outcome is that the instruction has
been carried out (`NO_OUTCOME` in `shared/responsibility-turn.ts`); a Bot's `create_goal` still
requires them.

A routine records the goal it runs (`routines.goal_id`): the `goalId` passed to `create_routine`, `update_routine` or
`POST /api/v2/organizations/{organizationId}/routines` (as the New routine screen does), else the goal whose id its instruction names,
else the goal its firing first runs with `run_goal`. Never a goal its instruction only mentions. A routine made
before 0.3.3 (`goal_by_title`) is read from its instruction, by the goal's id or its whole title in
quotes. See `routineRunsGoal`.

Its tools are OpenBot's own code, so the server brings the saved list up to date with the running
release at every start, before it gives them out: a tool a release renames, rewords or adds reaches an
existing installation without anybody pressing Refresh. A start where nothing changed writes nothing.

The routine belongs to whoever asked for it and runs as them. See
[Who a routine runs as](#who-a-routine-runs-as).

## The 15-minute floor and the 20-enabled cap

A routine may fire at most every 15 minutes. The floor exists because a model can be talked into
anything a sentence can describe, including "every minute", and the floor is what a sentence cannot
talk its way past.

A person may have at most 20 routines switched on at once. The cap exists for the same reason as the
floor: a conversation is an easy place to accumulate standing work without noticing, and 20 is where a
person's own list stops being something they can hold in their head. Switching one off frees a slot;
deleting one is not required.

## A run that stops by itself

A routine's run, a task's, a check-in's, and a Bot asked by another Bot all run with nobody watching.
None of them has a step limit (a step is one answer from the Bot's model): a run goes on for as many
steps as its work takes, as long as it keeps getting somewhere, and ends when the Bot gives its
answer. A daily summary takes a handful of steps; a long sweep can take hundreds. The leading agents
run unattended work the same way: Claude Code has no turn limit unless you set one (`--max-turns`,
"No limit by default"), and its scheduled tasks stop only at a usage limit.

What still stops a run early:

- **Going round in circles.** A Bot that keeps making the same call and getting the same answer, or
  whose steps keep turning up nothing new, is told once, then stopped, and writes its answer from
  what it has.
- **Its spending limit.** A run that has used a lot of the model pauses at its spending limit. A
  routine's, a goal's or a check-in's run waits for you in your Inbox, under **For review**, with what it has done so
  far, what it found, or what it kept doing; **Keep going** carries it on from where it stopped, and
  **Stop here** has the Bot write its answer from what it has. A run nobody can answer, such as a task
  or a Bot asked by another Bot, ends there with what it found instead of waiting. See
  [Using OpenBot, "When a run nobody is watching pauses"](using-openbot.md#when-a-run-nobody-is-watching-pauses).
- **You.** Stop ends any run you can see.

A run OpenBot stopped is shown in the routine's **Runs** list as stopped, not as succeeded, with the
reason under it, and so do a goal's runs, a task, and a Bot asked how its routine went. Nothing is
lost: to finish the rest later, reply in that conversation and the Bot carries on from where it
stopped, or press **Run now** on the routine to start a fresh run. A run stopped before 15 December
2026 may say it stopped after 100 steps: OpenBot had a step limit then, and has none now.

A routine whose work reaches its spending limit every time is better split into smaller routines,
each of which fits in one run.

A proactive check runs in a conversation of its own that you don't see, so a check that stops says
so on its line in **Routines** and on its own page, and in your checks across Bots' **Recent checks**
for its run. What it raised before it stopped is in your Inbox, under **For review**; **Run now**
looks again.

A stopped run is reported the way the leading agents report one: as its own outcome, never as a
success. Claude Code's result is `error_max_turns`, and the OpenAI Agents SDK raises
`MaxTurnsExceeded`.

Any run, watched or not, also stops when the Bot goes round in circles: OpenBot tells it once that it
is repeating itself, and stops the turn if it goes on. See
[Using OpenBot, "When a Bot goes round in circles"](using-openbot.md#when-a-bot-goes-round-in-circles).

### When a run can't use one of your connectors

A run nobody is watching can't stop to ask you to connect a connector, so when it reaches a connector it can't
use (not connected yet, or a sign-in that has run out), it does what it can without that connector and
finishes. The run then reads **Waiting for you** in the routine's **Runs**, on its row in
**Routines** and on the Bot's page, with what it needs ("This needs you: reconnect your Gmail") and
**Open conversation** for the conversation it ran in. It is never shown as succeeded.

It stops waiting by itself. Connect or reconnect the connector, from **Connectors** or from the card in the
conversation, and the run ends with what it couldn't use ("Couldn't use Gmail: its connection needed
reconnecting."). The routine's next run ends it the same way, and runs with the connector if it is
connected by then. A connector only an admin can give, or actions the Bot wasn't given, wait for the next
run.

### When every model is at its daily limit

Some AI providers limit how much you can use each model in a day. When every model a routine's Bot
can use is at its limit, and the provider's reset time is known, the routine waits. Its conversation
says so once, with when it starts again: "Google Gemini's daily limit is used up for every model this
Bot can use. Scheduled work starts again by itself after midnight Pacific time."

Until then, each run that comes due ends before it starts, shows in **Runs** as failed with that
reason, and doesn't count toward switching the routine off. After the reset, the routine runs at its
next scheduled time. If only one model is at its limit and the Bot can move to another, the routine
runs on that one.

You can still send the Bot a message yourself, and it tries. To start the routine sooner, add a new
key for that AI under **AI providers** in **Settings**, or raise the limit with your provider and send
the Bot a message. Once a model that was at its limit answers, the routine stops waiting. On your
organization's AI, an admin does this.

This covers AIs connected in OpenBot. It doesn't cover a key set in the configuration of an OpenBot
your company runs itself, or a Bot you connected that calls its own provider directly. For an AI that
stops for another reason, see
[Using OpenBot, "When your AI can't answer"](using-openbot.md#when-your-ai-cant-answer).

### When its conversation was deleted

A routine reports into one conversation. If you delete that conversation, the routine's next start
doesn't make a new one behind your back: the routine pauses, and that start is in its **Runs**,
skipped, with why: "Paused: its conversation was deleted". Turn it back on, or press **Run now**, and it starts a fresh conversation
named after the routine and reports there from then on.

### While a run waits for you

When a run stops to ask you something (an approval, a question, a sign-in, or whether to carry on
past its limit), the routine doesn't ask again at its next time. Each time it would have run while
you haven't answered is skipped, and its **Runs** say why: "its last run is still waiting on you".
The conversation where it's waiting counts them on one line, such as "Skipped 2 runs: still waiting
on you." Answer there once, and the routine runs at its next time as usual. **Run now** still runs
it, and a routine that starts when something happens in a connector still runs for each event.

**Routines** says so too, so a routine that waits is never silent. Its row reads **Waiting for your
decision**, with how many runs were skipped, such as "Waiting for your decision · 2 runs skipped",
and **Review run** beside it opens the conversation where the question is. On the routine's own
view, **Review run** takes the place of **Run now**. On the phone, the routine's row says the same,
and **Review run** is on its screen. In **Inbox**, the approval or question the run waits on counts
them too, under its title: "Sales · 9:56 AM · 2 runs skipped".

The question stays open until you answer it. It doesn't expire, and pausing or editing the routine
leaves it open: the row keeps saying it waits, and you can still answer it.

### When a run is refused before it starts

A run can be refused before it starts: an admin has turned off **Use Bots**, or the Bot's model isn't
one your organization allows, for example. Its conversation then says **Routine didn't run**, with
why. That stays at the point in the conversation where it happened: once the routine runs again, its
newest reply is below it. In a long conversation, scroll back to see an old one.

## The fatigue rule

A routine that fails posts exactly one message about it — the first failure after a success, not
every failure. Ten consecutive failures switch the routine off and post a second, final message
saying so; nothing further fires until a person turns it back on. Turning it back on starts the
count again: only failures since the routine was last switched on count toward the ten.

This is deliberately not a retry policy. A retry policy answers "did this one attempt make it through
a dispatch that failed for a moment" — a busy queue, a server that hiccuped — and that question is
already answered by the shared work queue's own attempt count, quietly, before a routine's turn ever
runs. The fatigue rule answers a different question: is this routine worth firing at all. A Notion
token that expired in March fails cleanly, once, every single night, and no number of retries of any
one night's attempt will fix that — only switching it off, and saying so, does.

## Missed windows are skipped, not replayed

A routine's next run is a stamp, not a queue. If nothing was watching the clock (a deployment
that was stopped for a month), a routine's stamp falls behind, and the deployment
does not owe it every occurrence it missed: catching up is a silent drain, not a burst. A deployment
that comes back after a quiet month drains that backlog by advancing the stamp forward without
firing anything for it, occurrence by occurrence, until it is current again — not by firing thirty
stale summaries of thirty different mornings.

A firing that is still recent enough to be worth having does still happen. A server pod that restarts
loses at most the one occurrence that was in flight when it stopped; the next one fires on schedule,
because the clock had already moved on before that firing was attempted. A server that stays down
loses more than that: every occurrence whose stamp ages past the grace window while nothing can
carry it out is skipped, not just the one that was in flight.

OpenBot Desktop is different, because its server runs only while the computer is awake and the app
is open. There, a routine whose time passed while the computer slept or the app was closed runs once
as soon as it is back, for the most recent time it missed, as Claude Code Desktop's scheduled tasks and
the Mac's own do. Its next run is counted from then, so a week away is one run, not one per missed
time. A time missed by more than seven days is skipped.

## What fires them

The server does. It sweeps for due routines itself, inside its own process, alongside the rest of
its scheduled work (cleaning up unsent attachments, suspending idle computers), so a deployment
needs nothing beside the server for a routine to fire. `scripts/start.sh` starts no worker and
OpenBot Desktop runs none. (`docker-compose.yml` still defines a `worker` service for one release,
which nothing starts and which does nothing if started: an OpenBot Desktop app from the release
before reads a Compose file as current only when it defines one.)

Where several servers run against one database, one of them at a time decides which routines are
due: the one holding a PostgreSQL advisory lock, which looks every 30 seconds. Every server runs
the turns, claiming five at a time, so one server does not carry every routine in the deployment. Each
server checks the lock every five seconds, so when the one that held it stops, another takes over
at its next check. A firing is still claimed from the shared work queue under a key naming the
minute it was due, so two servers that both believe they lead for a moment cannot fire it twice.

It used to take a second process: a worker that ran the sweep in a loop and handed each due run to
the server at `/internal/routines/run`. A deployment that never started one stored every routine,
showed it with a next run time, and fired nothing, so the Routines page carried a warning for it.
With the sweep in the server there is no such state to warn about, and the page no longer does.
The routines list (`GET /api/v2/organizations/{organizationId}/routines`) carries no record of the
sweep.

A sweep no longer records that it happened: nothing writes `routine_sweeps` now, and the table
stays for one more release.

The server has no `/internal/routines/run` now and reads neither of the two settings that worker
took: `WORKER_SHARED_SECRET`, the credential it presented there, and `SERVER_INTERNAL_URL`, where it
reached the server. Neither is in `.env.example`, and a line for either left in an existing `.env`
does nothing.

The one place a worker still runs is an OpenBot Desktop installation whose Compose file is a
release's up to 1.0.3, which runs the sweep in its `worker` service: Desktop reads the installed
file, so it still starts, restarts and stops that worker with the server, and removes its container
once an update puts in place a Compose file that says its server does the work (see
[Desktop updates](desktop-updates.md)). Desktop supplies both settings for it.

## Who a routine runs as

A routine runs as the person who created it, not as the Bot and not as an administrator. Its turn is
built with that person's own grants, so it can do in the middle of the night exactly what they could
do by typing the same instruction in chat themselves, and nothing more — a routine cannot reach a
connector its creator never connected, or post into a channel they are not in. Its reply is posted
into the channel as an ordinary message from that Bot: it lights the recipients' unread dot the same
way any other Bot message does, and it appears in the conversation transcript rather than anywhere
separate, because as far as the channel is concerned, that is exactly what it is.

When its creator moves that conversation to another Bot, the routine goes with it and runs as the
new Bot from then on, as a scheduled task in ChatGPT belongs to its chat. A goal or a proactive check
stays with its Bot, and reports into the person's conversation with that Bot instead. See
[Moving a conversation to another Bot](how-openbot-works.md#moving-a-conversation-to-another-bot).

## A Bot's routines and triggers, in Bot Admin

Where Bot Admin is on, a Bot's page has a **Routines & triggers** tab. It lists everything that
starts that Bot on its own, whoever set it up: routines, goals, proactive checks, a goal's triggers
(a webhook, a GitHub event, a connector event) and the events that wake a proactive check. Only the Bot's
owner, its Bot admins and organization admins see it.

Each row says:

- its name and kind ("Routine", "Goal", "Proactive check", "Webhook", "Trigger · Gmail");
- what it does, in one sentence: when, the condition if there is one, then what the Bot does;
- where it stands: "Last ran Dec 7 · Next run Mon Dec 14, 8:00 AM", "Skipped Dec 11, the condition
  was no", "Never fired · Listening", or "Paused";
- where its runs post, and who set it up. Somebody else's conversation is never named, only whose
  it is.

The switch on a row pauses it or turns it back on, for everyone, at once. A completed goal has no
switch: nothing turns it back on. The arrow beside the switch opens the row's details (when it runs,
the condition, what it does, what it is part of, who set it up, where it posts) and its run history,
newest first: runs that failed, were skipped or are waiting for an answer as well as the ones that
finished, each with what started it and why it ended the way it did. A trigger's history is its
goal's runs that an event started. No conversation's words are shown here.

A Bot can do the same when asked, with its `manage_bot_routines` tool: list them, show one's runs,
and pause or resume one. Pausing and resuming ask on the approval card every time, and never run in
a routine.

**In the new design** the tab lives in the Bot's plan panel. Open the Bot's chat, press **Routines**
in its heading, and under the list press **Routines & triggers** (only the Bot's owner, its Bot admins
and organization admins see the row, and never in the personal edition). It lists the same items,
each with where it stands and **Set up by**, and its switch beside it. The box and **More triggers**
are at the top; a routine drafted from either is made paused and opens at once. Press an item to
open it: its draft note, **Test** (which asks every time whether its writes are simulated or real),
its switch, when it runs, **Only if**, what it does, **Posts in** with **Change**, and its run
history. A link to the old tab (`/bot-admin/<bot>/routines`) opens it there, at
`/bots/<bot>?settings=adminRoutines`.

### Draft, test and switch on a routine (Bot Admin)

At the top of **Routines & triggers** is a box: **Describe a routine or trigger**. Say what the Bot
should do and when, in plain words ("Every weekday at 9, summarize deals that changed overnight"),
and press **Create**. The Bot drafts it as a routine, paused, at the top of the list and open, with
the note "New, from your description. Test it, then turn it on." If the words leave out something a
routine needs, such as the hour, nothing is made and the line under the box says what to add. If
they don't describe something to do on a schedule, it says so.

An open routine shows **Runs** (when), **Then** (what it does), **Bot** (it runs as this Bot, with
its instructions, skills and connectors), and **Posts in**, with **Change**. Change offers three places
for each run's answer:

- **Same conversation every run**: one conversation with you, which every run adds to.
- **New conversation each run**: a fresh one each time, titled from a template.
  "{routine} · {date}" is the default; {routine} is the routine's name and {date} the run's date.
- **One conversation per event**: runs about the same thing share a conversation. The **Event key**
  picks which one, from the event that started the run, such as "{deal.id}". A new key gets a
  conversation of its own, titled from the template, such as "Deal: {deal.name}".

**Test** runs the routine now, as you, with your own accounts. Its output goes only to you, in a
conversation of your own, and nothing is posted where its runs post. Before it runs, a warning says
so: anything it writes to a connector (an email sent, a record changed) really happens. Choose
**Simulate writes** to have each write count as done for the test without being sent, or **Run for
real**. When the test ends, a green panel says what it started with, the condition's answer, that
the preview went only to you, and how many writes were simulated, with a link to the test
conversation. A test that stops to ask you waits there, and the panel says so; a test that fails
says why. Tests never show in the run history.

When it does what you want, switch it on with its switch. The draft note goes, and it runs on its
schedule from then on.

A routine runs as the person who set it up, with their own accounts, whoever drafted or tested it
since. When one of its steps would ask first and nobody is there, the run waits for that person in
its conversation, with the question.

A Bot can do the same when asked, with its `build_bot_routine` tool: draft one from a description,
read one, change where it posts, test it, and read a test's result. Drafting, changing and testing
ask on the approval card every time, offering only Allow once and Deny. Someone who isn't allowed to
manage the Bot's routines is told so at once, and no card asks.

### Start a routine when something happens in a connector (Bot Admin)

A routine can run each time one of the Bot's connectors sends an event, in place of a schedule: "When
Gmail gets a new email, summarize it."

1. On **Routines & triggers**, press **More triggers**, beside **Create**.
2. Under **From connected services**, choose the connector. Only connectors this Bot can use are listed; a connector that
   is off for the Bot can't start anything. **Manage this Bot's connectors** opens the Bot's Connectors.
3. Choose the event, such as **New email**. A connector you haven't connected yourself lists its events
   with a note to connect it under Connectors first, and they can't be chosen until you do.

The routine is made at once, paused, at the top of the list and open, with the note "New trigger from
Gmail. Test it, then turn it on." Its kind reads "Trigger · Gmail". **When** says what starts it
("Gmail sends new email"); it has no schedule to change. **Then** is what the Bot does with each
event: by default it summarizes the event and says what, if anything, needs doing. **Posts in**
starts a new conversation for each event, titled from the event. **Change** offers the same choices
as any routine, including **One conversation per event**.

**Test** runs it now on your newest real item of that kind from the connector, such as your newest email,
and the result says which item it used ("Used your newest Gmail item: …"). If there is nothing in
the connector to test with, the warning says what to do instead. Switch it on with its switch when it does
what you want.

How it runs:

- It listens on the account of the person who set it up, and runs as them, with their own connector
  account. Nobody else's account is ever read.
- Each event starts one run. The same event never starts two, and only events that arrive after it
  is switched on count: nothing from before.
- A person's routines take at most 30 events an hour and 720 a day. An event over that, or one that
  arrives when the connector is no longer on for the Bot, is a skipped run. The run history marks it
  Skipped and says why.
- It has no next run. Everywhere it is shown (the Routines page and the routine's own page, the
  Bot's activity, the phone, and the Bot's own list of your routines) it says the event that starts
  it, with no time zone, and "When an event arrives" where a scheduled routine says its next run.

A Bot can set one up when asked, with `build_bot_routine`: list the events the Bot's connectors can send,
and make a trigger from one of them. Making one asks on the approval card every time, showing the
routine, paused, and what starts it.

### Run it only for some events: Only if (Bot Admin)

A routine a connector event starts can have a condition, so it runs only for the events that meet it:
"Only if the subject contains redline". Each event is checked before its run starts; one that doesn't
meet it is a skipped run, and nothing else happens: no conversation, nothing the Bot reads.

1. Open the routine on **Routines & triggers**. **Only if** sits under **When**, and reads "Every
   event" until you set one.
2. Press **Change** beside it, and choose how it's checked:
   - **A rule** (the default): a field of the event, how it compares (contains, is, starts with, is
     one of, is set, and their opposites) and a value, such as **subject** contains **redline**.
     Add up to 10 rules; every one must match. Case is ignored, and a field inside another is
     written with a dot, such as **sender.email**. A rule is exact and costs nothing.
   - **Let the Bot decide**, for a condition a rule can't say, such as "the email is about a
     contract". The Bot gives one quick yes or no on the event alone, before the run, and apart from
     it. If it can't answer within 5 seconds, the event doesn't run, and the run says so.
3. Press **Save**. Saving asks on the approval card every time, showing the condition before and
   after. **Remove condition** runs it on every event again.

**Only if** then says the condition in words, with how it's checked beneath. **See the code behind
it** under them opens the condition exactly as it is saved and checked: its words, how it's checked,
and each rule's field, comparison and value. You can read it there, not change it. The status line and the
run history mark a skipped run Skipped, with why ("the condition was no: the subject doesn't contain
redline"); one the Bot couldn't check is marked Failed, and doesn't count toward the fatigue rule.
**Test** checks the condition on your newest item first, and the result gives its answer: yes and it
ran, or no and a real run would stop there.

A routine on a schedule has no Only if: it runs every time it's due, and its instruction can say
what to do when there's nothing to act on. A Bot can set or remove the condition when asked, with
`build_bot_routine`'s change, on the same approval card. Moving a Bot to another server keeps its
routines' conditions.

## Scope

This ships the core: creating, listing, changing and deleting routines from chat; the schedule, the
cap and the fatigue rule; the sweep that fires them. Four follow-ups were listed in
[#193](https://github.com/CopilotKit/OpenBot/issues/193), which is now closed; the first of them has
been built. Audit rows now say what started the run they came out of, so a
routine's action is told apart from the same person's own by reading the row rather than by
correlating timestamps against `routine_runs`. See [Architecture](architecture.md#what-started-a-run). Bot Admin's
Routines & triggers tab is the admin view of everyone's routines on one Bot (see above). Still open:
there is no
per-deployment or per-Bot cap on how many routines may be running at once beyond the sweep's own claim
limit; and a tenant package cannot yet ship routines the way it ships agents, channels or skills.

## See also

- [Architecture](architecture.md) — where the routines sweep sits beside the computer culler on the
  shared work queue.
- [Coworkers](coworkers.md) — durable Bot profiles and channels, which a routine posts into.
