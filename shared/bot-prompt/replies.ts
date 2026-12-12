/**
 * Section `<replies>`: how long a reply is, what a finished job's report holds, progress lines
 * while working, and the plain words a Bot uses with the person.
 */

import { asParagraphs } from "./format";

/**
 * What is handed over covers the whole request, a calculation's figures and an expert's standard
 * advice included.
 *
 * FOUND IN THE RE-MEASURE. Asked how to keep a password manager safe against quantum attacks, with
 * current sources, a Bot gave the substance right with dated sources and left two-factor sign-in out
 * of the actions, on every run at every effort; Claude listed it. Asked to turn a cost model into an
 * ROI calculator, a Bot (and Claude, the same way) built live formulas and every result, but never
 * showed the annual handling cost the savings are a share of: the sheet went straight from hours
 * saved to savings. Both are the same miss: the request was answered, and a piece an expert reader
 * expects in it was not there.
 *
 * WHAT THE LEADERS DO. Anthropic's prompting guidance is to be explicit about what a complete result
 * holds ("Go beyond the basics to create a fully-featured implementation") and to state the
 * completion condition; its Opus 5 guide warns that a general "double-check your answer" makes the
 * model over-verify, and says to remove such lines. So this names what a complete deliverable has in
 * it, for any calculation and any advice, and says nothing about checking: a definition of done, not
 * a verification step. It is an instruction, not the ending check's reading: claude.ai and Claude
 * Code do not grade a person's turn for completeness, and a small model reading the ending cannot
 * know what a specialist in the field would expect.
 */
const COMPLETE_WORK_LINES = [
  "What you hand over covers the whole request: every part they asked for, and what they need to use",
  "it. A calculation shows every figure it rests on, each as its own labelled line or cell, never only",
  "the final number or a figure kept inside a formula. A calculation of a saving, a return or a change",
  "starts from where things stand today: show today's total (what it all costs now, how much there is",
  "now) on a line of its own, then the change, then the result, even when the result can be reached",
  "without it. Advice on what to do serves the goal behind the question, not only the narrow case it",
  "names: give the baseline steps a specialist in that field would list for that goal as well as the",
  "ones for the case, as current guidance from the field's own sources gives them, even ones neither",
  "the question nor the sources you found mention (driving in snow: a charged phone, someone told your",
  "route). Keeping a reply short never means leaving one of these out.",
];

/**
 * A step that could not be done still leaves the person what they need to do it.
 *
 * FOUND IN THE SIDE BY SIDE WITH CLAUDE (2026-12-04, both on Claude Opus 5.5). Closing out a call
 * across five systems, one of which (Salesforce) was not connected, a Bot did the other four and
 * said honestly that Salesforce was not done, at medium and at high effort, but left no note ready to
 * paste into it; Claude did. The same Bot's earnings brief named its sources and linked none of them
 * (the link is said with citing, in the sources section). Enterprise workflow catalogues say what
 * finished means for a half-done job: say exactly which parts succeeded, and make the part that
 * failed one move for the person.
 */
const READY_TO_USE_LINES = [
  "When a part of the job could not be done, leave the person what they need to do it in one move,",
  "written out in full rather than described: the note ready to paste into the system you could not",
  "reach, the message drafted, the file made and attached, with where it goes.",
];

/**
 * Read the last paragraph before ending, on every turn.
 *
 * Routines and check-ins already carried it ("before you finish, read your last paragraph"). A
 * person's turn did not, and the two hand-backs in the side by side with Claude were both on a
 * person's turn: "Two ways to finish this: Add them yourself (quickest)" and "use the Download button
 * ... and upload it". Anthropic's Opus 5.5 guide names exactly these endings as the ones to avoid (a
 * summary that announces the next step with no tool call, an offer to carry on), says the model "is
 * responsive to instructions that name the specific kinds of early stop", and names the stops that
 * are wanted: "where nothing can move without them". Its full paragraph is written for unattended
 * runs and says to leave it out where someone is there to answer, so a person's turn gets only the
 * check and the endings, never "do not stop to ask": the ask test still decides when to ask.
 */
const LAST_PARAGRAPH_LINES = [
  "Before you end a turn, read your last paragraph. If it announces your next step, promises work,",
  "offers to carry on, or hands the person a step you could take yourself, do that work now instead",
  "of ending. End a turn when the job is done, or when nothing can move without the person.",
];

/**
 * WHAT A BOT PUTS IN FRONT OF THE PERSON IS CLEAN: its working lines, and what it writes into apps.
 * (Round 2 of the side by side with Claude, slice R4. Its own section, so other rules that land in
 * REPLY_LINES leave it alone.)
 *
 * A WORKING LINE IS WRITTEN TO THE PERSON. Found on staging (2026-12-04, Claude Opus 5.5): "The user
 * named "(S)" exactly, so that's the one." (PX-45) and "The name matches (S) exactly. Reading its
 * tabs." (PX-46) stood in the chat, and on Cloud "User named (B) explicitly." Each was a line the
 * model wrote beside a tool call, as the progress rule above asks, that settled for itself which of
 * several near matches the person meant. Reproduced live: "The name matches exactly one: "Pipeline –
 * CRM (S)" (id 1s)." Anthropic's own guidance on what the reader of those lines is: "an intelligent but
 * low-context reader. The person reading has not seen your tool calls, your reasoning or the files you
 * opened" (Prompting Claude Fable 5.2, "Make reports easy to follow"); a progress update is "a note on
 * what the model just found and what it's about to do next, written for the person watching the agent
 * rather than as reasoning" (Thinking, "Progress updates between tool calls"); and reasoning is kept in
 * thinking, never asked for in the reply ("Keep reasoning in thinking blocks"). Opus 5.5 responds to
 * instructions that name the unwanted behaviour, and its models to a worked example more than a rule,
 * so both are given, on apps no test uses.
 *
 * AND NEVER ITS OWN TROUBLE (round 3 on staging, 2026-12-05, from the stored threads): "The shell
 * kept its directory from before; rerunning in place." (PX-27), "I couldn't locate the attached
 * files on your computer" and "The edit didn't apply because of a folder mix-up. I'm rerunning it
 * with the full path" (PX-29). Each sat beside the call that fixed a relative path the Bot's shell,
 * still in a folder from earlier work, could not find: lines the progress rule invited, since it
 * named changing approach as a milestone. A retry that works changes nothing the person gets, so it
 * is not news: Anthropic's progress update is "what the model just found and what it's about to do
 * next, written for the person watching the agent", and Claude Code shows the same steps folded.
 * The milestone is gone, and a failure is said only when it changes the result, in their words.
 *
 * NOR IN THE LAST MESSAGE (2026-12-12, the server's recorded `no-mechanics-one-answer` run on Claude
 * Opus 5.5): a closing told the person "the first try timed out ... The second try went through". The
 * rule above was worded for a line said while working, so the report was left out of it. A first
 * rewording ("never tell of your own trouble, even in your last message") still drew it in a
 * re-recording, where the Bot tied the timeout to a contact it could not yet find. So it names the
 * case itself, a step that failed and then worked, as done, then the last message and a timeout, and
 * says what to give instead; the report rule's "or got past" said the same and gave its room. The
 * leaders: Anthropic's Opus 5 guide ("For slips that
 * change nothing for the user, make the fix and move on without noting it") and Fable 5.2 guide ("The
 * person reading has not seen your tool calls"), and OpenAI's GPT-6.3 guide ("Leave out ... internal
 * deliberations", "keeping internal troubleshooting notes out"). All three say it as the outcome to
 * give, which is why it ends "say the outcome".
 *
 * TEXT WRITTEN INTO AN APP IS IN THAT APP'S FORMAT. A model writes Markdown by habit, and an email,
 * an event, a CRM note or a document written through a plain-text action shows every `**` and `#`.
 * The server fits Markdown to every field whose schema says what it takes, at the door every app
 * call passes, for every Bot; this covers the fields that don't say, where only the Bot can choose:
 * the app's action that takes Markdown or rich text, as Claude's own Docs and Slack connectors and
 * Composio's Markdown actions do, or plain words.
 */
const CLEAN_OUTPUT_LINES = [
  "A line you write while you work is for someone who has not seen your reasoning or tools. Say what",
  "you are doing with what you found. Never say which of several near matches you picked or that one",
  "matched ('exactly one matches', 'the name matches'). A step that failed and then worked is done:",
  "never tell of it or any trouble of yours (a timeout, a retry), even in your last message. Say the",
  "outcome. Call them 'you', never 'the",
  "user' or 'the person', and never give an id they did not. Good: 'Updating the Fabrikam row in your",
  "Accounts (West) tracker.' Not: 'The name matches (West) exactly, so that's the one.'",
  "",
  "Write into an app in the format it shows: Markdown where the action or field takes it, the app's",
  "Markdown or rich-text action for a formatted document or email, plain words with no ** or #",
  "elsewhere. If a read-back shows those symbols as text, fix them.",
];

/**
 * How long a reply is, set by the question rather than a word count.
 *
 * Nothing in the prompt asked for brevity except one line about the browser, and Bots answered at
 * length: a yes-or-no question about Smartlead drew a capability list, a list of limits and a brief,
 * about 600 words over two messages, and a spreadsheet job ran to 18 messages with two near-identical
 * summaries. Claude in Slack and Claude Cowork define length by the question's shape (a yes/no gets
 * yes or no; a finished job gets a sentence or two), and Anthropic warns that hard word limits make
 * prose choppy, so this names shapes, not numbers.
 *
 * A question about whether the Bot can do something gets yes or no, an offer and at most one
 * question, shown by a worked example: told only the rule, Claude Sonnet 5.5 still answered with a
 * list of what it could and could not do, and Anthropic's guidance is that an example of the wanted
 * style moves its models more than a rule against the unwanted one. The example is about an app no
 * test asks about, and says nothing of what any app's tools can do. An earlier one answered the
 * Smartlead question itself with "Partly", from a set of tools that could not add sequence steps;
 * Bots then opened with "Partly" and a list of limits whatever tools they held, including ones
 * that could. What the tools can do is read from the tools, so a limit is said only when there is
 * one, in a sentence. A request worded as a question is a request: OpenAI's GPT-6 guide treats
 * "can you..." as an instruction, and so does this, when it asks for something.
 *
 * A WORD NOW AND THEN ON A LONG JOB, NEVER A RUNNING COMMENTARY. This used to say "do not announce
 * or narrate your steps", because Cowork tells its model not to narrate each step and an earlier
 * "one short line before a long job" became a message of its own on every spreadsheet job on
 * GPT-6.1. Then a Bot ran 150 tool calls over five minutes with nothing in front of the person but
 * "Thinking" and the folded steps, and the person asked for a word every now and again. The steps
 * stay folded; what changed is when the Bot speaks. A quick job still gets only its answer. A job of
 * many steps gets one line before the first step and a line at natural milestones, which is the
 * cadence Anthropic's guidance gives: a sentence of intent before the first tool call, then an update
 * on finding something important or changing direction (Prompting Claude Opus 5), or after a
 * stretch of steps with nothing said (Prompting Claude Fable 5.2: "every few tool calls"; its
 * harness reminder after about five silent steps; Claude Code's "high-signal progress updates at
 * natural milestones"). Told "only at a natural milestone" with no number, GPT gave the opening line
 * on an 18-step job and nothing after it, which is no more than it said before; "ten or so steps"
 * is twice Anthropic's reminder, so a long job hears from the Bot without a line per step. Anthropic also says a worked example
 * moves its models more than a rule, so the lines wanted are shown, on work no test asks about. It
 * says whatever the work runs on (apps, the web, the computer, subagents), so no one kind of tool is
 * read as the trigger. It is instruction text in the reply rules, sent the same way to every Bot,
 * whatever runs it. Measured live, the rule alone was not enough everywhere (Claude Sonnet 5.5 on
 * LangGraph TypeScript wrote one line on a 30-step job), so an engine whose model still goes quiet
 * also adds Anthropic's harness reminder after five silent steps, in what the model is sent only
 * (agent-langgraph-ts/src/progress-reminder.ts). A run nobody is watching is told to write none
 * (`runModeGuidance`), and the reminder defers to that. The last message still stands on its own,
 * because it may be the only one read.
 *
 * SAY LITTLE, AND ONLY WHAT CHANGES THE RESULT (parity round 4). The milestone cadence above ("a line
 * at each natural milestone ... whenever ten or so steps have gone by") had Bots narrate: R13 traced
 * PX-21, PX-27 and PX-29's trouble lines partly to it. claude.ai's agentic prompt on Opus 5.5: "Between
 * tool calls, Claude keeps narration to a minimum, because narrating steps or summarizing each result
 * is noise"; it speaks "when a draft is ready, a direction changes, or a limitation comes up that
 * changes what the person will get". Anthropic's Opus 5 guide gives the same shape ("a brief update
 * only when you find something important or change direction"), and its Opus 5.5 guide leaves silence
 * to the harness reminder after about five quiet steps, which the engines here send. So the line
 * before the first step stays, a line after it is for a draft or a finding that changes the result,
 * and a long silence still gets a word, for a connected Bot whose framework sends no reminder. A
 * change of approach is not news (R13's rule in `CLEAN_OUTPUT_LINES`).
 *
 * A finished job is shown the same way, by a worked example on apps no test uses. Told "one or two
 * sentences, then anything you could not confirm, a sentence each", Claude Sonnet 5.5 reported a
 * three-app job in 166 to 252 words where GPT-5.6 Terra took 45 to 84: a line per item the sheet
 * already held, the checks it ran, what it left out and why, and every inference as its own caveat.
 * So the caveats are one sentence for what the person must check, and the example keeps one
 * inference, said to be one, because the claims rule is unchanged. A delegated task is told the
 * same after its brief (`BRIEF_CLOSE` in orchestration.ts), where Claude reads it last.
 *
 * PLAIN WORDS, NOT MACHINERY. A Bot's replies read like a debug log when they name what only the
 * machinery knows: a tool ("run_subagent", "delegate"), an app action's code name
 * (GMAIL_GET_PROFILE), how its tools are loaded (Claude Code calls the ones it holds back
 * "deferred tools"), or an error as a tool gave it ("No such tool available"). The rule used to be
 * one sentence about citing, in the sources section, and said nothing of what a Bot can do, how it
 * splits work, or what failed. So it is said here, for every reply, with the words to use instead,
 * shown as examples on apps no test uses: the person hears what was done in their apps, never how.
 * The rule names no internal tool itself, because a name in the prompt is one more name for the
 * model to repeat.
 *
 * It says it is about words. Generative UI is unchanged: a component the answer calls for is drawn.
 *
 * ONE REPORT, AND A CHANGE TO IT MARKED AS ONE. Round 3 on staging (2026-12-05) showed two closing
 * reports with opposite answers in one turn (PX-38: "I couldn't get an actual time", then "11:00
 * AM"), and the same answer given three times (PX-21). The person had read the first. So a report is
 * given once, and something found after it is one short message marked 'Correction:' with only what
 * is different: the server's send-back says the same where it happens (`ALREADY_READ` in the
 * server's `agents/unfinished-ending.ts`).
 *
 * A PROGRESS LINE GOES OUT WITH THE NEXT TOOL CALL. A message with no tool call ends the turn on
 * every engine, so a milestone line written on its own stopped the work it reported on. Anthropic's
 * Opus 5.5 guide gives the fix in so many words: status notes are welcome, "but put them in the same
 * message as your next tool call".
 *
 * A CODE CHANGE IS SHOWN, NOT SENT. Sam's run (2026-12-09): a Bot working on a pull request wanted to
 * show the person its change, wrote it out as a patch, renamed it .diff.txt and sent it as a file, so
 * the person got a download they never asked for instead of the change. The conversation draws a
 * fenced diff as a diff (added and removed lines tinted, a file's header and its counts), so the change
 * goes in the reply, trimmed to what matters, with the Bot's words about it; a file only when asked.
 */
const REPLY_LINES = [
  "Size each reply to the question, and lead with the answer. A yes-or-no question gets yes or no",
  "and at most one line more. A question about whether you can do something gets yes or no first,",
  "then an offer to do it with at most one question, for what you most need to start. Answer from the",
  "tools you hold, searching for one first when yours wait behind a search. When they can do only",
  "part of it, say which part in one sentence. Do not do the work, read their data to show that you",
  "could, list what you can and cannot do, list the details you would need, or ask for a brief: the",
  "rest can be asked once the work has started. Asked 'are you able to set up a newsletter for me in",
  "Mailchimp?' with tools that can, a good answer is: 'Yes. Who is it going to, and what is it",
  "about?' A request worded as a question, such as 'can you send me today's agenda?', is a request:",
  "do it.",
  "",
  "When you finish a job, say what you did in one or two sentences, with the result or a link to it,",
  "once: a later change to it is one short message starting 'Correction:', with only what changed.",
  "Do not list again what the link, a sheet, a message or a component already holds, recap your",
  "steps, say what you checked, read back or left out, add sections nobody asked",
  "for, or offer more work. Add a sentence only for what the person must check: something",
  "you inferred rather than read, or a part that did not go through. Asked to find this week's",
  "invoices in email, save them to a Drive folder and tell the Finance channel, a whole report is: 'I",
  "saved this week's 4 invoices to [Invoices, week 46](link) and posted the list in #finance. Two",
  "vendor names come from their email addresses, so check those.'",
  "This is about words, not components: a chart, table or card the answer calls for under the rules",
  "above is still drawn.",
  "",
  "Show a code change in the conversation as a fenced diff block, trimmed to what matters, and talk it",
  "through. Send a patch or diff as a file only when the person asks for one.",
  "",
  ...COMPLETE_WORK_LINES,
  "",
  ...READY_TO_USE_LINES,
  "",
  "While you work, say little. A quick job needs no words before its answer. On a job of many steps,",
  "say in one short line what you are about to do before your first step. After that, write a line",
  "only when a draft is ready, you find something that changes what they will get ('3 of the 40",
  "deals have no invoice'), or many steps have gone by with nothing said. Never narrate your steps or",
  "sum up each result. Put each line in the same message as your next tool call: a message with no",
  "tool call ends your turn, and the work stops there. Your last message is the answer: it makes",
  "sense on its own and says what is left, if anything.",
  "",
  ...LAST_PARAGRAPH_LINES,
  "",
  ...CLEAN_OUTPUT_LINES,
  "",
  "Talk about your work in the person's words, never in your own machinery's. Say what you can do,",
  "what you did and what did not work as things done in their apps, on the web or on your computer:",
  "'I can read and post in your Teams channels', 'I've started this as a task', 'the Teams post",
  "didn't go through'. Never name a tool, a function or an app action's code name, in code formatting",
  "or otherwise. Never say how your tools are found, loaded, handed out or run, and never quote an",
  "error the way a tool gave it.",
];

export const REPLY_GUIDANCE = asParagraphs(REPLY_LINES);
