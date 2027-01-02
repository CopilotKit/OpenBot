import { isDecisionTool } from "./decision-tools";
import { asksThePersonOnly } from "./tool-name";

/**
 * A step: the tool calls a model asks for in one response, which AG-UI carries as one assistant
 * message. Claude asks for several at once by default, and other models can too. Whichever model a
 * Bot runs on, OpenBot holds a step to the pattern Anthropic documents for parallel tool use
 * (https://platform.claude.com/docs/en/agents-and-tools/tool-use/parallel-tool-use): the API does
 * not say what order the calls run in, so the side that runs them decides.
 *
 * A COMPUTER'S READS RUN TOGETHER; ITS OTHER CALLS RUN ONE AT A TIME, IN ORDER. As Claude Code runs a
 * turn's read-only tools together and everything else alone and in order
 * (https://code.claude.com/docs/en/agent-sdk/agent-loop#parallel-tool-execution), a run of reads
 * (`COMPUTER_READS`) goes to the computer together, each still in its place: it waits for the change
 * before it, and the change after it waits for it. A form's worth of typing sent together took the
 * focus from each other and dropped values, so a browser action is never sent beside another.
 *
 * ONLY A FAILED COMMAND OR BROWSER ACTION STOPS THE REST OF THE STEP. Each call after one is answered
 * as not run, because the page or the workspace is no longer the one the Bot planned it on. A read
 * that fails is that read's answer and nothing more, as a failed Read in Claude Code cancels nothing
 * beside it. The server applies this to every Bot's step; the browser, for a step it runs itself
 * (`app/src/lib/copilot/tool-steps.ts`).
 *
 * A COMPONENT IS DRAWN ONLY FROM RESULTS ALREADY READ. Seen on Claude: General Assistant asked for
 * its searches and the chart and table meant to show them in one step, so the figures were written
 * before any search came back. A component in the same step as any other kind of call is not drawn,
 * and its call is answered as an error, so the Bot draws it again from the results. A component on
 * its own, or beside other components only, is drawn as it always was. So is one beside a call that
 * only asks the person to act (`asksThePersonOnly`): it reads nothing the drawing could be made from,
 * as the OpenAI Apps SDK splits the tools that fetch data from the one that renders it
 * (https://developers.openai.com/apps-sdk/build/chatgpt-ui). Seen on a job: it drew a table and asked
 * the person to take over its browser in one step; the table was answered not drawn, so it showed
 * nowhere after Hand back unless the model happened to draw it again.
 *
 * Read from both sides: the browser and the server's headless turns answer calls with these
 * sentences, and the transcript reads them back.
 */

/** One call of a step, as AG-UI and the AI SDK both shape it. */
export type StepCall = { id: string; function: { name: string } };

/** A message as far as finding a step needs: an assistant message carries its calls. */
type StepMessage = { role: string; toolCalls?: readonly StepCall[] };

/** Whether a call drives a computer: its browser, its files or its shell. */
export function isComputerCall(name: string): boolean {
  return name.startsWith("computer_");
}

/** A computer's calls that only read: they run beside each other, and one that fails stops nothing. */
export const COMPUTER_READS: ReadonlySet<string> = new Set([
  "computer_read_file",
  "computer_list_files",
]);

/** Whether a computer call that fails stops the calls after it in its step. */
export function failureStopsStep(name: string): boolean {
  return isComputerCall(name) && !COMPUTER_READS.has(name);
}

/** What a component drawn too early is answered with. Written for the model. */
export const NOT_DRAWN =
  "Not drawn: you called this in the same step as other tools, before their results came back. Draw it now, from those results.";

/** The same, for a card that asks the person something: an approval, a choice or a form. */
export const NOT_ASKED =
  "Not asked: you called this in the same step as other tools, before their results came back. Ask it now, from those results.";

/** The answer for a component called too early, by what it is. */
export function drawnTooEarlyAnswer(name: string): string {
  return isDecisionTool(name) ? NOT_ASKED : NOT_DRAWN;
}

/** Whether a call's answer says it was called too early, so nothing of it is drawn. */
export function answeredTooEarly(content: unknown): boolean {
  if (typeof content !== "string") return false;
  const text = content.trim();
  return text === NOT_DRAWN || text === NOT_ASKED;
}

/**
 * The components of a step that are not drawn: every one of them, when the step also holds a call
 * that is not a component and does more than ask the person (`asksThePersonOnly`, said with each tool
 * in `shared/tool-name.ts`). `isComponent` says which calls draw a component; a call it does not know
 * is not one.
 */
export function drawnTooEarly(
  calls: readonly StepCall[],
  isComponent: (name: string) => boolean,
): ReadonlySet<string> {
  const mixed = calls.some(
    (call) =>
      !isComponent(call.function.name) &&
      !asksThePersonOnly(call.function.name),
  );
  if (!mixed) return new Set();
  return new Set(
    calls
      .filter((call) => isComponent(call.function.name))
      .map((call) => call.id),
  );
}

/** The calls of the step that holds this one, or undefined when no message holds it. */
export function stepOf(
  messages: readonly StepMessage[],
  toolCallId: string,
): readonly StepCall[] | undefined {
  for (const message of messages) {
    if (message.role !== "assistant" || !Array.isArray(message.toolCalls))
      continue;
    if (message.toolCalls.some((call) => call?.id === toolCallId))
      return message.toolCalls;
  }
  return undefined;
}

/**
 * Whether a call's result is only the transport's note that it handed the call to the page ("Forwarded
 * to client", as the AG-UI adapters for LangGraph and Claude's SDK write it): the call still waits.
 */
export function onlyForwarded(result: unknown): boolean {
  if (typeof result !== "string") return false;
  const text = result.trim();
  return text === "Forwarded to client" || text === '"Forwarded to client"';
}

/** An answer that is a real one, not a stand-in the transport put there while the call waits. */
function settled(result: string | undefined): boolean {
  // A connected Bot's result can arrive as a list of parts; one that is not text is an answer.
  if (result !== undefined && typeof result !== "string") return true;
  const text = result?.trim();
  return !!text && !onlyForwarded(text) && text !== '{"waiting":true}';
}

/**
 * Whether a transcript leaves a component call out, given the calls of its step and its answer.
 *
 * Answered as asked for too early, or not answered yet in a step that asked for another kind of call
 * too: left out while it streams, so it never shows for a moment before its answer arrives. One
 * answered as drawn is drawn whatever its step holds, so a conversation stored before this rule still
 * shows what it showed.
 */
export function leftOutOfTranscript(
  calls: readonly StepCall[],
  call: StepCall,
  result: string | undefined,
  isComponent: (name: string) => boolean,
): boolean {
  if (!isComponent(call.function.name)) return false;
  if (answeredTooEarly(result)) return true;
  if (settled(result)) return false;
  return drawnTooEarly(calls, isComponent).has(call.id);
}

/** Whether this call is a component that its step asked for too early. */
export function calledTooEarly(
  messages: readonly StepMessage[],
  toolCallId: string,
  isComponent: (name: string) => boolean,
): boolean {
  const step = stepOf(messages, toolCallId);
  return step ? drawnTooEarly(step, isComponent).has(toolCallId) : false;
}
