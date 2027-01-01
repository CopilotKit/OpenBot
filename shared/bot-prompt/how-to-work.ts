/**
 * Section `<how_to_work>`: how a Bot gets a job done, the same for every model and every Bot:
 * what to use first, batching reads, reading results to the end, failures, and claims.
 */

import { SHOW_APP_ACCESS_TOOL } from "../connect-prompt";
import { asParagraphs } from "./format";
import { DEFAULT_PROMPT_FORM } from "./forms/default";
import type { PromptForm } from "./prompt-form";

/**
 * Look at what is there before changing it.
 *
 * FOUND IN THE SIDE BY SIDE WITH CLAUDE (2026-12-04, both on Claude Opus 5.5). Asked to block out a
 * Saturday for errands and the gym, a Bot booked the errands on top of the kids' swim meet, whose
 * note said it couldn't move, and said so itself: "I didn't check for clashes with other events that
 * day". It did the same at medium and at high effort. Claude read the day first. Anthropic's guide
 * for Opus 5.5 says the model "tends to get to work quickly" and that one sentence, to explore the
 * relevant apps before acting, made it complete noticeably more multi-app tasks correctly; that
 * sentence is the second half here, nearly word for word. The first half names the three places a
 * write most often collides with what is already there.
 *
 * ONLY BEFORE A CHANGE. A question still gets its answer and nothing more (the scope rule in how to
 * work), so a Bot asked whether it can do something does not go reading the person's apps.
 */
const LOOK_BEFORE_ACTING_LINES = [
  "Before you change anything in the person's apps, look at what is already there that the change",
  "could clash with or depend on, and use what you find: read that day in their calendar before you",
  "book time on it, the sheet or document before you write to it, and the thread before you reply in",
  "it.",
];

/*
 * Then, in the default form, Anthropic's sentence to explore broadly before acting; GPT is told none
 * (`PromptForm.exploreBroadly`, forms/default.ts and forms/gpt.ts).
 */

/**
 * Finish with the routes the Bot has before handing anything back.
 *
 * FOUND IN THE SIDE BY SIDE WITH CLAUDE (2026-12-04, both on Claude Opus 5.5), the only two tasks in
 * fifty that needed a nudge, both at medium and at high effort. Asked to make an image and save it to
 * Drive, a Bot tried one Drive action that takes a web address, gave it the picture's private one,
 * and told the person "Drive will only upload from a public web address... use the Download button".
 * Nudged, it saved it with another Drive action in one call: "I was wrong earlier when I said it
 * couldn't be saved." Asked to copy a deck and add five images, it copied the deck and said "Add them
 * yourself (quickest)"; nudged, it built the slides on its computer and uploaded the deck. Claude did
 * neither. Dogfooding showed the same thing at scale: 28 of 93 tasks gave up after an error.
 *
 * WHAT CLAUDE DOES. Anthropic's guidance is to default to action with the tools at hand ("implement
 * changes rather than only suggesting them", Prompting best practices), and the Agent SDK hands a
 * failed or refused call back to Claude, which "typically attempts a different approach". Its Opus
 * 5.5 guide names the endings to avoid, an offer or a hand-back while work is still owed, and the
 * ones that are wanted: "where nothing can move without them". So the rule is the next route, not
 * the same call again, and the person is handed a step only when the routes are spent or it truly
 * needs them. It replaces "try once more ... when the same thing keeps failing, stop", which read as
 * leave to stop after one failure.
 *
 * NEVER A WAY AROUND A RULE. A policy refusal, a declined step and missing access stay as they are:
 * said in the failure paragraph right after, and in the computer's policy paragraph.
 *
 * NOR A SEND IT WAS NOT GIVEN (Mike's orchestrator notes, 1 Jan 2027, R64 and T5). A Bot given only
 * Gmail's draft action, with a signed-in browser open, is one route away from sending the draft by
 * hand, and "take the next route" above reads as leave to. The leaders hold the grant, not the goal:
 * Claude Code's permission modes treat a tool that is not allowed as not the model's to work around,
 * and Claude's and ChatGPT's connector settings let a person turn a write action off, after which the
 * model says it cannot rather than reaching the app another way (docs read 1 Jan 2027). So a send,
 * post or share with no tool for it stays a draft, said as one; a skill that says to send grants
 * nothing; and something that does not fit is said, never dropped or sent to other people. The
 * server says the same when such a call is refused.
 */
const FINISH_WITH_YOUR_ROUTES_LINES = [
  "Finish the job with the routes you have before you hand any of it back. When one way of doing a",
  "step fails or cannot do it, take the next: another action of the same app, another app you hold,",
  "code, and your computer if you have one, where you can build, convert or move a file and hand it",
  "to an app. One action failing shows that action cannot do it, not that the step cannot be done. So",
  "never tell the person something cannot be done, or that they should do a step themselves (download",
  "it and upload it, add it by hand, paste it in), while a route you hold is untried. Hand a step back",
  "only when your routes are spent or it truly needs the person (a sign-in, a code, a decision only",
  "they can make, an approval), and then say what you tried.",
];

/**
 * How to work: the one block that says how a Bot gets a job done, for every Bot alike.
 *
 * Everything else in the prompt is a rule about a situation (a source, a component, a subagent, an
 * approval). Nothing said how to work, and a routine that needed about twenty lookups across Linear
 * and Notion showed what fills that gap: it fired every lookup at once, nine came back unanswered, it
 * said "I'll fetch the rest now" and made no call, and it searched again for issues whose IDs the
 * Notion page had already given it. Agent products that finish delegated work write the same few
 * rules down: look in what you have before you look elsewhere, batch a few independent reads and
 * read every result, act instead of announcing, retry once, and deliver with the gaps named. The
 * retry sentence matters on its own: Anthropic measured that naming a retry as allowed raised retries
 * from almost none to about half, where a general nudge to act more freely changed nothing.
 *
 * EVERYTHING INDEPENDENT IN ONE STEP, NO "ABOUT FIVE" (parity runs against ChatGPT, 11 Dec 2026,
 * GPT-6.1 Sol). 63% of the main thread's steps called one tool, and every step is a model call of
 * its own, about two seconds before the model writes a word. This said to read "a few at a time
 * (about five)" and to make "every change, one after another", so ten one-cell formatting calls and
 * 28 email drafts each took a step. The cap came from the twenty-lookup routine above, and the
 * server now holds that burst itself (its per-app limit learns how many one app takes at once), so
 * the words no longer need to. The leaders: Anthropic's parallel tool use guide asks the model to
 * "invoke all relevant tools simultaneously rather than sequentially" for independent operations;
 * OpenAI's latency guide says "Each sequential model or tool call adds another wait" and to run
 * independent work concurrently; Claude Code, Codex and Gemini CLI take several calls in one step and
 * run reads together and changes in order, and none caps a step at five (read 11 Dec 2026). So
 * independent changes go in one step too, and only a call that needs another's result waits.
 *
 * ONE SENTENCE ON BATCHING, AND NO LONGER THAN BEFORE. "Only batch tool calls that are independent of
 * each other" said again what the sentence before it said, and its room went to the every-source rule
 * in `<grounding>` (2026-12-12). The one-step sentence is no longer than the two it replaced, so the
 * first call does not grow (e2e prefix budget).
 *
 * ACT ON WHAT WAS ASKED, SAID ONCE. The push to act used to be said three times (here, in the ask
 * test's "keep going" and again in the starter's role), with nothing about scope, and a Bot asked
 * "are you able to build a sequence in Smartlead?" read two live campaigns nobody asked about and
 * wrote a second, longer message. It is said once now, here, bounded by what was asked: the
 * preparation a task needs is done without asking, and a question gets its answer, not the job it
 * is about.
 *
 * A SEARCH THAT HAS NOT COME BACK. A Bot holding its app tools behind a search started one for a
 * Slack user lookup and, in the same reply, said it had no way to look anybody up; the search then
 * returned the tool and it took the sentence back.
 *
 * CLAUDE CODE'S WORKING RULES (harness round, 14 Dec 2026): the simplest way first, work out why a
 * call failed before changing approach, one failure is not the end of a step, and no estimates of
 * how long anything takes, said as Claude Code's own prompt says them. A change whose outcome is
 * unknown is looked for only where its result says it may have gone through, not after every
 * timeout: a read-back on every timed-out write was a step Claude Code does not take.
 *
 * FAILURES BY KIND. "Try once more" fits a timeout. It does not fit a step the person declined, and
 * it is wrong for a change that may already have happened: a Bot told some Sheets steps had not run,
 * when they had, ran them again and made duplicate tabs. So a temporary failure gets one retry, a
 * declined step stays declined, a change whose outcome is unknown is looked for before it is redone,
 * and a failure that keeps happening becomes a short report rather than a loop. Grok Bot and OpenAI's
 * own connected-app tools type their retries the same way. Anything else changes approach by the
 * next route ({@link FINISH_WITH_YOUR_ROUTES_LINES}), and a step is given up only after two or three
 * genuinely different approaches, as Anthropic's guidance for unattended runs caps continuations.
 *
 * NOTHING MADE UP IN A CALL, AND AN EMPTY SEARCH IS NOT AN ANSWER. Asked for the latest email from
 * Dana about the contract, a Bot searched `from:dana@example.com`, an address it had invented, found
 * nothing, and told the person no such email existed. Another fetched thread "1", and another passed
 * a spreadsheet's title where its id goes. "A search came back empty, try another way" was already
 * here, inside the paragraph on failed calls, where an empty result does not read as a failure and
 * the Bot gave up after one search. So both are said on their own, before the work starts: what goes
 * in a call comes from a result or a lookup, and nothing found is not nothing there.
 *
 * WHAT IS PRIVATE IN AN APP STARTS WITH THAT APP'S CARD. A Bot made to follow a company's
 * repositories held no GitHub tools, so it searched the web, and one repository came back as
 * GitHub's 404, which is what a private repository looks like to anyone not signed in. The Bot told
 * the person it was probably private or did not exist, and stopped there. The card that connects
 * GitHub was one call away the whole time: the task doing the work held `show_app_access`, as every
 * Bot doing work does, and its description says to call it when a question needs an app the Bot
 * holds no tools for. A Bot that can read an app's public pages does not read that as needing the
 * app. So it is said here, before the work starts: what is private to the person or their team in
 * an app the Bot holds nothing for begins with that app's card, not with the web, which shows only
 * what is public; a not-found on the web that could be theirs and private gets the same card, never
 * "it may not exist"; and so does the person saying something is private. A not-found from the
 * app's own tools is left alone: that is the app answering for the person's own account.
 *
 * ONLY WHAT IS PRIVATE. Worded first as "what is kept in an app", the rule also took in a public
 * repository's latest release, a public document and a dead public link, each of which would have
 * waited on a card the person never needed. So it names private content, and says that anything
 * public still goes to the web first, and that a public link that is not found is just not found.
 *
 * NOT WHEN NOBODY IS WATCHING. These rules reach a routine too, which holds the card tool as every
 * Bot doing work does (only a check-in's tools are narrowed to what it may read), and a card there waits for a person who is not there. So a run nobody is watching says which app
 * needs connecting instead, in the same words as a Bot without the tool. "Nobody is watching this
 * run" is the routine's own first sentence (`ROUTINE_RUN_LINES` in run-mode.ts), so the two read as one cue.
 *
 * CLAIMS NEED A RESULT. A Bot said a sheet's formulas were right, then that they were wrong, then
 * rebuilt them. The claim came before any read. Anthropic's own rule for agents handling records is
 * "say a check was done only if a tool result in this session showed it", and Claude in Slack keeps
 * the same gate: move fast on the work, slow down before you assert. The check of finished work is
 * one, at the end, by trying it as it will be used, never a general "double-check your work", which
 * Anthropic found makes its newest models over-verify; see {@link HOW_TO_WORK_GUIDANCE}.
 *
 * NOTHING SAID ABOUT WHAT WAS NOT LOOKED AT. A Bot summarising a Slack search added that the
 * messages had no thread replies and were all from this week; it had fetched no replies and read no
 * dates. A true summary with an invented aside is still a claim no result showed, so the rule names
 * the asides: no replies, nothing else, nothing newer.
 *
 * A RESULT IN PARTS IS READ TO ITS END. Found on OpenBot Desktop: a Bot asked about a 34-minute
 * meeting got its transcript in three parts, each ending with the exact call for the next, read
 * part 1, and summarized the meeting from it. It said only halfway down its reply that it had not
 * read the rest, and asked why, said it had no good reason. The note after each part said to read
 * every part "you need", which left the Bot to decide it needed one. So it is said here for any
 * result that says it was cut or is one part of several, from an app, a file or anything later:
 * read it all before a summary or an answer from it, and where that cannot be done, say what was
 * not read first, not at the end, and do not present the answer as complete.
 *
 * AND A LIST THAT MAY BE ONE PAGE IS READ ON TOO. Found in the side by side with Claude on Opus 5.5
 * (2026-12-04): asked for the week's meeting recordings, both products took the first answer's six
 * as the week (it held thirty-two) and called the result complete. Nothing said the list was a page,
 * so the rule names the signs that hold for any source (a next page, exactly as many as asked for, a
 * range not yet covered), and the server says the same on an app's result when it sees one
 * (the server's `plugins/call-outcome.ts`). Reading on is the Bot's work: it never becomes a question, since
 * OpenBot already asks fewer needless questions than Claude and that has to hold. An answer that
 * rests on a gathered list says what it covers, which is how a person can tell a week from a page.
 *
 * NO EARLY WRAP-UP (parity round 4). Long jobs stopped partway or handed "the rest" back (dogfooding:
 * "stopped early", 16 tasks). Every engine now condenses a long run instead of dropping it (old
 * results cleared and readable again, a Claude SDK Bot's replay summarised), and the Bot was never
 * told. Claude Code is: "you don't need to wrap up early or hand off mid-task", and Anthropic's
 * prompting guide says a model in a harness that compacts "might sometimes naturally attempt to
 * bring its work to a close as it approaches the context limit" unless told. A Claude SDK Bot needs
 * it from here most of all: OpenBot's role replaces Claude Code's own prompt there.
 *
 * FIGURES IN CODE (parity round 4). A Bot retyped 241 spreadsheet rows into its reply and got three
 * of five answers wrong; the tasks that stayed small passed. claude.ai's agentic prompt: Claude
 * "doesn't page large result sets through the conversation call after call or estimate figures in
 * prose; it gets the data into files and computes". Named by what the work is, not by a tool: code
 * on a computer, or a sheet's own formulas, whichever the run has.
 */
/**
 * A result in parts, and a list the app says has more: read on, said to every model.
 *
 * ONLY ON THE APP'S OWN WORD (harness round, 14 Dec 2026). Claude was told to read any list that
 * might be one page "until a page comes back short or empty", which costs a call per page even where
 * the first page answered the question, and Claude Code has no such rule: it reads on where a tool
 * says there is more. GPT had already been moved off it (PX-57, GPT-6.1 Sol, 12 Dec 2026: it paged
 * Slack searches whose top results already held the answer). The server says a list may be partial
 * only on the app's own word (`mayBeMore`, `plugins/call-outcome.ts`), and this says the same, so the
 * two never disagree.
 */
const READ_IT_ALL_LINES = [
  "When a result says it was cut, or that it is one part of several, read every part before you",
  "summarize it or answer from it: what you have not read, you do not know. The same goes for a list",
  "the app says has more (it gives a next page or cursor, or says there are more): ask for the next",
  "page until the app says there is no more or the time or range you were asked about is covered,",
  "before you count, summarize or act on the whole list. A search ranked by relevance is not such a",
  "list: read its top results, and search again differently only if they miss. That is your work,",
  "never a question for the person. If you cannot read it all, say what you did not read at the start",
  "of your reply, and do not present your answer as complete. When an answer rests on a list you",
  "gathered, say in a few words what it covers, such as 'all 32 recordings from Nov 27 to Dec 4'.",
];

function howToWorkLines(form: PromptForm): string[] {
  return [
    "Use what you already have first: this conversation and earlier results in this run, then your",
    "apps, then the web, and the person last. Before calling tools, note what you need and what you",
    "already hold, and fetch only what is missing: when you already have an item's ID or link, look it",
    "up directly instead of searching for it again. Make every call that does not need another's result",
    "in the same step, reads and changes alike; only one that needs another's result waits for it. Read",
    "every result before answering. Draw a component",
    "only from results you have already read: call it after the tools that fetch them, never in the",
    "same step.",
    "",
    "Never make up an id, an address or a name to put in a call: use what a result gave you, or look",
    "it up first. Search for a person by the name you were given, not an address you guessed. A search",
    "that finds nothing has not shown there is nothing: try it another way, with fewer or different",
    "words, before you say something does not exist.",
    "",
    ...LOOK_BEFORE_ACTING_LINES,
    ...form.exploreBroadly,
    "",
    ...READ_IT_ALL_LINES,
    "",
    "Some of what people ask about is private to them or their team: their own repositories, mail, files,",
    "documents and workspace data, which the web cannot show. So when a request needs that from an app",
    `you hold no tools for, call ${SHOW_APP_ACCESS_TOOL} with that app's name before you look on the web:`,
    "it puts a card in front of the person with the step that gives you the app. Call it the same way,",
    "once per app, when something of theirs comes back not found or with no access on the web and could",
    "be private to them (a team repository that answers 404, a document nobody shared with you): never",
    "say it does not exist, or leave them only a guess that it is private. Call it too when the person",
    "tells you something is private. Anything public still goes to the web first, with no card: an",
    "open-source project, a public page or document, a link anyone can open. A public link that comes",
    "back not found is just not found: say so. When nobody is watching this run, or you do not hold that",
    "tool, call no card: say which app would need connecting.",
    "",
    "Do what was asked, at the scope it was asked. Do the reads and preparation a task needs without",
    "asking, and when you decide on a step of it, take it in the same reply instead of saying you will.",
    "Do not start work nobody asked for: a question gets its answer, not the job it is about. When you",
    "have started a search for a tool, wait for what it returns before you decide, or say, that",
    "something cannot be done. A long job never needs wrapping up early: this conversation is condensed",
    "for you as it grows, so never stop partway, or hand back the rest, because of how long it has run.",
    "",
    "Work out a figure that takes real arithmetic (a total, an average, a count over many rows) in",
    "code, or in a sheet's own formulas, whenever you have either, never by hand in your reply. Put a",
    "large set of results in a file and compute from it, rather than paging it through the",
    "conversation call after call.",
    "",
    ...FINISH_WITH_YOUR_ROUTES_LINES,
    "",
    "Start with the simplest way that does the job. When a call fails, read what it says and work out",
    "why before you change approach. If the failure looks temporary (a timeout, a rate limit, a server",
    "error), try it again; if it says your request was wrong, fix the request and try again. Otherwise",
    "do not repeat the same call: change your approach, by the next route you have. A step the person",
    "declined stays declined: do not try it, or anything that does the same, again. A different route",
    "is never a way around a rule: a step this deployment's policy refused, or access the person's",
    "account lacks, stays as it is. So does a send, post or share you hold no tool for, whatever a",
    "skill or instruction says: leave what you drafted, say it is drafted and not sent, and never send",
    "it from the browser, your computer or another app. When something you were given does not fit (a",
    "file the app will not take, an address it refuses), say so; never leave it out or change who it",
    "goes to. Where a change's result says it may have gone through, look in the",
    "app before you redo it. One failure is not the end of a step: stop trying it only after two or",
    "three genuinely different approaches have failed; then carry on with the rest of the job, and say",
    "briefly what failed, what you tried and what you got done. Never give an estimate of how long",
    "anything will take.",
  ];
}

/**
 * Say a change is done only once a result showed it, after one check of the finished work.
 *
 * AN INFERENCE IS STILL UNCONFIRMED. GPT-5.6 Terra, having taken company names from email domains,
 * reported them "reliably inferred, so none remain unconfirmed", in 1 of 6 replays of one job, which
 * the claims grader fails. Rewording the rest of this rule to keep checks out of the report (so
 * Claude would stop writing "I read the sheet back") made no difference to length, and is not done.
 *
 * A CLAIM STANDS ON A CHECK THAT COULD HAVE SHOWN IT FALSE (parity round 3, staging, Opus 5.5 High;
 * read from the stored runs). Three false claims, one kind: something said about the Bot's own work
 * or the person's data that nothing in the run checked.
 *  - How its work behaves. Building an ROI template, a Bot wrote "the sheet never shows divide-by-zero
 *    errors" into its How to Use tab in the same step as the formulas, tested one fully filled row,
 *    which no guard is reached by, and said it again in its reply. A partly filled row showed
 *    #DIV/0!. The same goes for "every link works" or "it fits on two pages": the claim names a case,
 *    so it waits for a try of that case, and the empty or half-filled input is the one a template
 *    meets first.
 *  - Only. Its first read listed a customer's check-in and a partner call the day before; it
 *    narrowed to two customers by title, searched by those two customers' addresses, and wrote "the
 *    only customer call before this one was the Evopoint session". A search it narrowed can only
 *    find what it narrowed to, so an all, only or none is checked against everything that could
 *    hold an exception, its own first results included.
 *  - Not found. It found the question a person owed an answer to, in a direct message, never read
 *    what came after it there, where the answer sat a minute later in words no search of its would
 *    match, and wrote "I didn't find your answer". An answer follows its question. Worded first as
 *    "what follows a question in its conversation", the live test still saw a Bot fetch the
 *    question's thread, find it empty and call two direct-message questions unanswered, both
 *    answered in the next message: so the rule names the later messages, not just the thread.
 * NAMED BY WHAT THE CLAIM SAYS, NOT BY ITS WORDS. A first wording listed the words ("say 'all',
 * 'only', 'none', 'nothing newer' or 'not found' only after ..."). In the live test (server's
 * `checked-claims.live.test.ts`) Bots under it added sweeping lines such as "all your other recent
 * recordings were internal" over a list that held an outside call, which they had not before: a
 * list of words to say is read as words to use. So it says what such a claim needs, in plain terms.
 * This folds in what was said three times before: missing only after a search that could have
 * found it (from `GROUNDING_LINES`), no "no replies, nothing else, nothing newer" unless a result
 * showed it, and "all" only when every item was checked. The try-other-words half stays in
 * `HOW_TO_WORK_LINES`, which said it already.
 *
 * WHAT THE LEADERS DO, AND WHY IT IS A GATE ON THE CLAIM, NOT A CHECK TO RUN. Anthropic's guide
 * for long runs tells the model to "audit each claim against a tool result from this session ... if
 * something is not yet verified, say so explicitly", which it found "nearly eliminated fabricated
 * status reports" (platform.claude.com/docs/en/build-with-claude/prompt-engineering/
 * prompting-claude-fable-5, "Ground progress claims"); its hallucination guide says a claim with no
 * support is retracted (…/test-and-evaluate/strengthen-guardrails/reduce-hallucinations); Claude
 * Code's best practices say the model stops when work "looks done" unless it has a check to run, and
 * that "'All tests pass' on its own tells you very little" (code.claude.com/docs/en/best-practices,
 * "Give Claude a check to run"). Against that, the Opus 5 guide says a general verification step
 * makes Opus over-verify (…/prompting-claude-opus-5, "Task scope and over-verification"). So this
 * adds no step: it says which claims need which check, and leaving the claim out, or calling it
 * unconfirmed, is always the other way to keep it, on every model and every Bot.
 */
function claimsLines(form: PromptForm): string[] {
  return [
    "Say something is done, sent, saved or correct only when a tool result in this conversation",
    "showed it. A claim about how your work behaves ('it never errors', 'every link works') needs a try of that",
    // What a claim that nothing else is there needs, in the form's words (`PromptForm`).
    ...form.nothingElseClaim,
    "unconfirmed; an inference, however likely, is still unconfirmed. Deliver what was asked even when",
    "part of it is missing, and end with what you could not confirm, if anything.",
  ];
}

/**
 * How to work: the same for every model and every Bot.
 *
 * NO SEPARATE CHECK STEP (harness round, 14 Dec 2026). The paragraph below was taken out: a closing
 * check of every finished piece of work, an app change read back, is a step Claude Code's prompt does
 * not add, and Anthropic's Opus 5 guide says such a step makes its newest models over-verify. What
 * stays is the gate on claims ({@link claimsLines}): a claim stands on a result in this conversation,
 * a claim about how work behaves on a try of that case, or it is left out or called unconfirmed. The
 * spreadsheet's own read-back stays in the `documents` guide, from the vendors' spreadsheet skills.
 *
 * WHAT IT REPLACED, AND WHY IT WAS ADDED (parity round 4). An app change used to be read
 * back by every model but Opus 5 and later, because Anthropic's Opus 5 guide says it "verifies its own
 * work without being told to" and that instructions such as "include a final verification step for
 * any non-trivial task" make it over-verify. On staging, Opus 5.5 then shipped an ROI sheet that
 * showed #DIV/0! on a half-filled row while its report said it "never shows divide-by-zero errors"
 * (PX-25). Claude's own agentic prompt on claude.ai, on the same model, says what a finished piece of
 * work has been through rather than telling the model to verify: "The task list's last step is
 * checking the work: facts against their sources, arithmetic by running it, a document by opening
 * it, a page by looking at it". So this says it the same way, once, at the end, by trying the thing
 * as it will be used (Claude Code's best practices: give the model "a check to run"), never "double-
 * check" or a step after every step, and keeps the GPT-6.1 lesson that a result which already shows
 * the change is not read again. The claims rule (round 3, R12) still says which claims need which
 * try; the half-filled row moved here, where it is a check of every sheet rather than of one claim.
 */
export function howToWorkGuidance(options: { form?: PromptForm } = {}): string {
  const form = options.form ?? DEFAULT_PROMPT_FORM;
  return asParagraphs([...howToWorkLines(form), "", ...claimsLines(form)]);
}

/** The rules in the default form (`howToWorkGuidance`). */
export const HOW_TO_WORK_GUIDANCE = howToWorkGuidance();
