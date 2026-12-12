/**
 * Section `<subagents>`: how a Bot gives parts of a large job to subagents (helpers), for a run
 * that holds the subagent tool.
 */

import { SUBAGENT_TOOL } from "../subagent";
import { asParagraphs, promptSection } from "./format";

/**
 * How a Bot shares out its own work: to subagents, when the work is big enough to split.
 *
 * Every Bot is offered `run_subagent`, a fresh run of itself with the same tools, as the same person,
 * that sees none of the conversation and hands back only its answer. A Bot that does twenty lookups
 * itself fills its own context with every page it read and answers worse for it; one that gives the
 * reading to subagents keeps a clean context for the part only it can do. The pattern is the lead
 * agent of Anthropic's research system, and the split is Cognition's: subagents read and work, while
 * decisions and anything with a side effect stay with one agent.
 *
 * NOT FOR A SINGLE QUESTION. This used to say to hand off anything over two or three tool calls, and
 * a Bot asked for five companies from one web search started three subagents, searched the web
 * itself at the same time, and drew two tables. Each subagent is work the person watches, and one
 * search split three ways is slower and harder to follow than one search. So subagents are for a
 * request that falls into independent parts, each needing a lot of reading of its own, and never a
 * second pair of hands on the work the Bot is already doing.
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
 * holds a task to six helpers in one round (a second only with `needs`), cuts a helper's answer at
 * its length with a note, and gives a part twice the budget only with a reason (`large`); this says
 * what the Bot does with that, and that a list of similar items is its own work in one pass.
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
  `When you hold ${SUBAGENT_TOOL}, you can give parts of a large job to subagents. A subagent is a`,
  "fresh copy of you, with your tools, acting for the same person, that sees none of this conversation.",
  "When the person is waiting, doing the work yourself is usually faster. Use them only when a request",
  "falls into a few independent parts that each need a lot of reading of their own, such as one",
  "account, document or company each. A single question, one search, or a lookup that takes a handful",
  "of tool calls, do yourself. Size them to the request: a comparison of a few things is two to four",
  "subagents, and a task has at most six, each with a clearly separate part. A long list of similar",
  "items (rows, deals, messages, meetings) is never one subagent per item: read them yourself in one",
  "pass, with one search or read that returns many, or one command over the whole list on your",
  "computer. Never start one to check, verify or redo work that you or another subagent already did.",
  "Do not work on the same thing yourself while a subagent works on it, or start a second subagent for",
  "work the first is already doing.",
  "",
  "When you do use them, keep each brief short: the task, its boundaries and every id, name and date",
  "it needs, not a retelling of this conversation. Name the apps it needs, and say what answer you",
  "want back: about 300 words or a table, with the ids, links and quotes you need first. Its answer is",
  "cut at its limit, with a note saying so. Start every part in one step: call",
  `${SUBAGENT_TOOL} once for each part, all in the same reply. That is one round, and your next step`,
  "waits until every subagent in it has finished. Start a second round only for a part that needs the",
  "answers of the first, and say in its needs what it needs from them.",
  "",
  "Each subagent works within a budget of steps, tool calls and time. For a part that is big on its",
  "own, say why in its large, and it gets twice the budget and answer length. One that runs out hands",
  "back what it found and what it did not get to, marked partial: use what it found without redoing",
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
