/**
 * Text a Bot reads on its tools rather than in its prompt: the destructive-tool note, and what a
 * tool call is given when its answer never came.
 */

import { notRun } from "../approval-outcomes";

/**
 * Added to the description of an app tool its app marks destructive (MCP's `destructiveHint`, a
 * broker's destructive flag), where the Bot is offered it. OpenBot asks before one runs, so the Bot
 * is told so on the tool itself, in the words {@link ASKING_GUIDANCE} names.
 *
 * Except on what the Bot made in this conversation (docs/approvals.md, "What doesn't ask"): fixing
 * its own new page or Doc is not a change to anything the person had, and asks nothing. The note says
 * so, so a Bot doesn't hold back from finishing its own work, or tell the person a card is coming
 * that never does.
 */
export const DESTRUCTIVE_TOOL_NOTE =
  "This tool deletes or overwrites something, so OpenBot asks the person before it runs on anything that was already there. On what you made in this conversation it doesn't ask. Don't ask them first.";

/**
 * What a tool call is given when its answer never came.
 *
 * A tool call the surface owns ends the run without a result on purpose: the surface draws it, or
 * puts it to a person, and starts the next run carrying the answer. When nobody answers — a Bot asks
 * for the wheel to get past a sign-in and the person decides they do not need it after all — no
 * answer is ever carried, and the call stays in the history with nothing following it.
 *
 * Providers reject that outright on the NEXT turn: "an assistant message with 'tool_calls' must be
 * followed by tool messages responding to each 'tool_call_id'". So the conversation is not merely
 * stuck on that one request, it is finished, and the only escape is starting a new one.
 *
 * Written for the model rather than for a log, because the model is the only reader: it has to
 * understand the call is over and not worth waiting for, and be able to say something useful about
 * it. "Nothing happened" would leave it repeating the request, and a fake success would have it
 * report work it never did.
 *
 * Shared because every Bot that answers for a step has to say the same thing: a fix that lands in
 * one Bot alone leaves the others failing in exactly the same way until somebody drives them.
 */
export const NO_ANSWER_CAME = notRun(
  "no result came back, because the person did not answer this and the run it belonged to has ended.",
);
