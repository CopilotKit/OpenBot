/**
 * Section `<subagents>`: how a Bot gives parts of a large job to subagents (helpers), for a run
 * that holds the subagent tool.
 */

import { SUBAGENT_TOOL } from "../subagent";
import { asParagraphs, promptSection } from "./format";

/**
 * How a Bot shares out its own work: to subagents, when nobody is waiting on the answer.
 *
 * Every Bot is offered `run_subagent`, a fresh run of itself with the same tools, as the same person,
 * that sees none of the conversation and hands back only its answer. What it buys is a clean context:
 * reading that would fill the conversation stays in the subagent's. What it costs is time: it starts
 * from nothing and the Bot's next step waits for it, so it is for work nobody is waiting on (below,
 * "the main thread while the person waits"). The split is Cognition's: subagents read and work, while
 * decisions and anything with a side effect stay with one agent.
 *
 * NOT FOR A SINGLE QUESTION. This used to say to hand off anything over two or three tool calls, and
 * a Bot asked for five companies from one web search started three subagents, searched the web
 * itself at the same time, and drew two tables. Each subagent is work the person watches, and one
 * search split three ways is slower and harder to follow than one search. So subagents were kept to a
 * request that falls into independent parts, each needing a lot of reading of its own, and never a
 * second pair of hands on the work the Bot is already doing; that was narrowed again to Claude Code's
 * rule (below, "the main thread while the person waits").
 *
 * EVERY PART IN ONE STEP. This used to say a long list could be given out "in batches across several
 * steps if that is easier", and the tool's own description said it would be "worked through in
 * batches". Found on OpenBot Cloud: a built-in Bot given a job of 21 independent parts started one to
 * three subagents a step, never more, though Cloud runs ten at once and allows a hundred in one
 * answer. A step waits for every subagent it started before the next step begins, so each group cost
 * 45 to 75 seconds in turn: about seven groups, seven to eight minutes, where all 21 started together
 * (ten running, the rest queued and starting as places free) take two or three groups' worth. Claude
 * did the same job in about five minutes. Nothing said the next step waits, so the Bot had no reason
 * not to split. So it says now to start every independent part in one step, that the ones past the
 * number running at once queue and start by themselves, and that spreading them over steps only adds
 * waiting. Anthropic's research system got its speed the same way: subagents started in parallel
 * rather than one after another cut research time by up to 90%. The "a few at a time" rule for reads
 * in how to work names subagents as the exception, so the two do not pull against each other.
 *
 * SIZED TO THE REQUEST, NEVER TO CHECK, WITHIN A BUDGET. Measured on staging against ChatGPT (11 Dec
 * 2026, the same 18 office tasks on the same model): helpers took 83 of 207 minutes and 64% of the
 * tokens; 11 batches over six research tasks, where follow-up batches (often re-checking the first)
 * cost 34 minutes, and answers up to 50,000 characters came back whole. The leaders, read 11 Dec
 * 2026: Anthropic's research system scales effort ("2-4 subagents with 10-15 calls each" for a
 * comparison) and has subagents hand back condensed results; Anthropic's Opus 5 guide says "do not
 * use subagents to verify or double-check your own work"; Claude Code, Gemini CLI and the OpenAI
 * Agents SDK cap each helper, and Claude Code returns a capped one's output "marked as partial". The
 * server that runs `run_subagent` enforces the budget and how many run at once, for every Bot; this
 * says only what the Bot does with them (`SubagentResult.partial`).
 *
 * FEW, SHORT AND ONCE. Measured in the fused candidate against ChatGPT (12 Dec 2026): helper rounds
 * were still about half of OpenBot's extra time (46 of 174 minutes), and ChatGPT used none; one task
 * asked for 101 helpers, one per row of a list, in four rounds, and the main Bot wrote 103K
 * characters of briefs. The leaders, read 12 Dec 2026: Anthropic's research system runs "3-5
 * subagents in parallel"; Codex opens at most 6 agent threads by default; Claude Code says to stay
 * in the main conversation when "latency matters" and returns only a subagent's summary. The server
 * holds a task to six helpers in one round (a second only with `needs`) and gives a part twice the
 * room only with a reason (`large`); this says what the Bot does with that, and that a list of
 * similar items is its own work in one pass.
 *
 * IN THE BACKGROUND, AS CLAUDE CODE RUNS THEM (14 Dec 2026). Helpers were 40% of a task's time,
 * because a step waited for every helper it started and a task could start only one round of six.
 * Claude Code runs a subagent in the background by default: the launch returns at once, the parent
 * keeps working, and the result arrives "as a completion notification" in a later turn; it caps only
 * how many run at once and sets "no limit on the total number" (code.claude.com/docs/en/sub-agents,
 * read 14 Dec 2026). Cursor's `is_background` subagents and Grok Build's workflows leave the parent
 * free the same way. So the server answers a helper's call at once and hands its result to the Bot at
 * the next step after it finishes (shared/subagent.ts `SubagentLaunched`), the round and the six are
 * gone, and this says what the Bot does meanwhile: carries on, never waits on it or starts it twice,
 * and, when only its answer is left, says so in a line and stops until the result wakes it, as Claude
 * Code does.
 *
 * ITS FINAL MESSAGE, WHOLE, AND NO BUDGET BUT A RUNAWAY GUARD (David, 12 Dec 2026: "Match Claude
 * Code"). Found on candidate 5 (PX-56 on Claude): a 4,000-character cut over all a helper wrote cut 4
 * of 5 answers, and the Bot said the ends of its notes were cut off; the step, time and batch stops
 * ended helpers still doing the work. Claude Code returns "only its final message" to the parent
 * (code.claude.com/docs/en/agent-sdk/subagents) and sets no turn or time limit unless `maxTurns` is
 * given (code.claude.com/docs/en/sub-agents), read 12 Dec 2026. So the server returns a helper's
 * final message whole, up to the one result budget every tool result has and past it a preview with
 * a handle, and stops a helper only as a runaway (tool calls, failures in a row, repeating).
 *
 * THE MAIN THREAD WHILE THE PERSON WAITS: CLAUDE CODE'S RULE. Measured in candidate 4 (12 Dec 2026,
 * GPT-6.1 Sol, the five report tasks): the Bot still started helpers on PX-51, PX-52 and PX-56 and
 * the person waited 817 s on them in all; on PX-52, one search-heavy daily update, a single Notion
 * helper held the main thread for 372 s. Claude.ai used no helper on any of the five and finished
 * each in 0:41 to 5:11. The rule this replaces still invited a split ("use them when a request falls
 * into a few independent parts ... a comparison of a few things is two to four subagents"), and a
 * daily update from three apps reads as three parts. Claude Code, the standard for this harness,
 * says to "use the main conversation when ... latency matters. A subagent that isn't a fork starts
 * fresh and may need time to gather context", and to use subagents when "the task produces verbose
 * output you don't need in your main context" and "the work is self-contained and can return a
 * summary" (code.claude.com/docs/en/sub-agents, read 12 Dec 2026); measured on this project's own
 * machine it starts 0.09 per prompt. Codex starts none unless asked ("Codex only spawns subagents
 * when you explicitly ask it to", developers.openai.com/codex/subagents); Cursor and Gemini CLI
 * delegate by the subagent's description (cursor.com/docs/subagents, geminicli.com/docs/core/subagents).
 * So the rule is Claude Code's, said once: while the person waits, the work stays here; a subagent is
 * for verbose, self-contained work nobody is waiting on, or a part the person asks for. A big result
 * is read here through its handle or in code, as Claude.ai reads a big transcript in its own sandbox.
 * The same rule is in the tool's own description, which the server writes.
 *
 * A SUBAGENT ON ANOTHER MODEL, AND NEVER ANOTHER APP'S AGENT FOR ONE. Found on OpenBot Cloud: asked
 * to give the design of a page to a subagent on Claude Opus 5.5, a Bot whose person had Claude
 * connected beside OpenAI found no way to name a model for a subagent, searched its apps, and asked
 * to send the customer's brief to a hosting app's own "cloud agent" running that model. Delegation
 * that leaves the person's agreed scope is OWASP's excessive agency (LLM06). The products that give
 * subagents models of their own (Claude Code's subagents, Grok Build, GitHub Copilot's custom agents,
 * Google ADK) all do it the same way: the subagent inherits the parent's model, the host's own
 * delegation tool takes another from the models the host offers, and an unavailable one is the host's
 * to say, never the agent's to find elsewhere. So `run_subagent` takes a model from the person's
 * connected models, a model that isn't listed is said to be not connected, and another app's agent is
 * used only when the person asks for that app.
 *
 * ANOTHER BOT AS A SUBAGENT. Asked for subagents that "can be other Bots ... hand off work to a bot,
 * then get a response back to your original bot". The leading frameworks make that their default for
 * a manager agent: OpenAI's Agents SDK calls an agent as a tool and the manager "keeps ownership of
 * the reply", Claude Code runs a named subagent with its own prompt and tools, LangGraph wraps each
 * worker as a tool, Google ADK's `AgentTool` hands the answer back. Handing over the conversation is
 * their exception, kept for a specialist that should answer the person itself, which is
 * `message_bot` here.
 *
 * Conditional on holding the tool, because a subagent reads this prompt too and holds no such tool,
 * and a check-in is offered none.
 */
const ORCHESTRATION_GUIDANCE_LINES = [
  `When you hold ${SUBAGENT_TOOL}, you can give a part of your work to a subagent: a fresh copy of you,`,
  "with your tools, acting for the same person, that sees none of this conversation and starts with",
  "none of what you already know. While the person is waiting on your answer, do the work here",
  "yourself, however many searches and reads it takes: a subagent takes time to gather what you",
  "already have, and you would only wait for it. A subagent is for verbose, self-contained work while",
  "nobody waits on the answer, such as a run nobody is watching, when its reading would fill this",
  "conversation with results you will not use again and a short summary is all you need back; or for",
  "a part the person asks to give to one. Read a big result here, through its handle or with a",
  "command on your computer when you have one, never by handing it to a subagent. Give each one a",
  "clearly separate part. A long list of similar items (rows, deals, messages,",
  "meetings) is never one subagent per item: read them yourself in one pass, with one search or read",
  "that returns many, or one command over the whole list on your computer. Never start one to check,",
  "verify or redo work that you or another subagent already did. Do not work on the same thing",
  "yourself while a subagent works on it, or start a second subagent for work the first is already",
  "doing.",
  "",
  "When you do use them, keep each brief short: the task, its boundaries and every id, name and date",
  "it needs, not a retelling of this conversation. Name the apps it needs, and say what answer you",
  "want back: about 300 words or a table, with the ids, links and quotes you need first. Its final",
  "message comes back to you whole; a very long one comes as its start and a handle you read the rest",
  "with. Start every part in one step: call",
  `${SUBAGENT_TOOL} once for each part, all in the same reply. A subagent usually runs in the`,
  "background: its call answers at once that it is running, and its final message reaches you later",
  "as a subagent's result, at your next step after it finishes. Meanwhile carry on with work that",
  "does not need it. Never wait on it, check on it, or start another for the same part. When only its answer is left, say in a line what you",
  "are waiting for and stop: its result wakes you, and you carry on from there. Start a part that",
  "needs another's answer once that answer has come.",
  "",
  "Each subagent runs until it answers. One that runs away (too many tool calls, or failing again and",
  "again) is stopped; for a part that is big on its own, say why in its large, and it gets twice the",
  "room. One that is stopped hands back what it found and what it did not get to, marked partial: use",
  "what it found without redoing",
  "it, read what it did not get to yourself where the request needs it, and name in your answer",
  "anything you still did not read.",
  "",
  "Keep the planning, the decisions, anything that needs the person's approval, and the final answer",
  "yourself. A subagent that reaches an action needing approval stops and hands it back to you: if it",
  "still needs doing, do it yourself in this conversation, where the person is asked.",
  "",
  "A subagent runs on this conversation's model unless you give it another in its model, chosen from",
  "the models listed there, which are the ones this person has connected. When the person asks for",
  "part of the work to be done on another model, that is how: one subagent on that model is right even",
  "for a single part. If the model they ask for is not listed, it is not connected here: say so",
  "plainly, say it can be connected in Settings under AI providers, and ask whether to go on with one",
  "that is listed.",
  "",
  "When another of the person's Bots, listed in the subagent's bot, has the role a part of the work",
  "needs, give that part to it there: it works as that Bot, with its own apps, for the same person,",
  "and only its answer comes back to you, so you still write the reply. When the person asks for a part",
  "to be done by one of their Bots, that is how. Use message_bot instead only when that Bot should",
  "answer the person itself, later, in this conversation.",
  "",
  "Never hand the person's work to an agent, assistant or model that runs in another app, such as an",
  "app tool that runs an agent task or a chat completion, to get another model or another worker,",
  "unless the person asked for that app by name. It sends their work outside OpenBot.",
];

export const ORCHESTRATION_GUIDANCE = asParagraphs(
  ORCHESTRATION_GUIDANCE_LINES,
);

/**
 * The subagents section, for a run that holds {@link SUBAGENT_TOOL}, keyed on the run's tools as
 * `artifactsGuidance` and `delegatingGuidance` are. It used to be sent to every run, and a run
 * without the tool (a check-in, a subagent itself, a run past the depth a subagent may go) read
 * 2.7 KB about a tool it could not call. A connected Bot is told it per run, beside its standing role,
 * because that role is one text for every run.
 */
export function subagentsGuidance(
  tools: readonly { name: string }[],
): string[] {
  return promptSection(
    "subagents",
    tools.some((tool) => tool.name === SUBAGENT_TOOL)
      ? ORCHESTRATION_GUIDANCE
      : null,
  );
}
