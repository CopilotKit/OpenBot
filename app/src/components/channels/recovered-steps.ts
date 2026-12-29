import { READ_ATTACHMENT_TOOL } from "@openbot/shared/read-attachment";
import { answersTheModel } from "@openbot/shared/tool-name";
import { CALL_FOUND_TOOL } from "@openbot/shared/tool-search";
import type { VisibleChatItem } from "./chat-messages";
import { stepDetails } from "./tool-activity";

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/**
 * The steps that didn't work and that their finished turn got past, by id: the line of work they are
 * in no longer counts them as its issues. Opened, the line still lists each of them, "Didn't work"
 * and its reason, as it always did.
 *
 * FOUND IN STAGING PARITY RUNS. A Bot asked to read back a file at an absolute path was told to use
 * one in its workspace, and put the drafts straight into the Google Doc it then made. Another looked
 * up a Gmail draft by an id Gmail no longer knew, listed the drafts as the error told it to, and
 * wrote the follow-up. Both turns ended with what was asked for in front of the person, under a line
 * that said "1 issue", which reads as something still wrong.
 *
 * What the assistants people know do with a step that failed and was got past in the same turn:
 * none of them counts it against the work. Claude Code retries before it shows an error at all, and
 * an error it shows is one it could not get past; Claude, ChatGPT and Cursor fold a finished turn's
 * steps into one line ("Ran 9 commands", "Worked for 20s", "Explored 4 tools") that says what was
 * done, and a failed step is marked only where it is listed. So here a failed step is still listed
 * and marked, and only the count on the folded line leaves it out.
 *
 * GOT PAST: its turn is over, and later in that turn, once it had seen the failure, the Bot did a step
 * of work that worked: the same call again, another way to the same thing, or the next part of the
 * job. A call made beside it, in the same message, came before the Bot knew. Looking for a tool,
 * updating its plan or checking the time is not work, so it makes good nothing. A step that failed
 * and was the last work of its turn is still an issue: the Bot stopped there.
 *
 * A REFUSAL IS A DECISION (a rule's, a boundary's or the person's) and stays an issue unless the same
 * call was made again in that turn and went through, as it does once the person allows it. While a
 * turn is still running nothing in it is got past yet, what the Bot does next is not known, with one
 * exception: a call that failed and that the Bot then made again, to the same tool, and that went
 * through. That retry is known to have made it good the moment its answer arrives.
 *
 * WHY THE RETRY COUNTS AT ONCE. FOUND IN THE HARNESS ROUND'S LIVE PROOFS: a Bot called a settings
 * tool with arguments it got wrong, called it again correctly, and its "Couldn't be read" card stood
 * above the card that worked, live and after a reload. A failed attempt the Bot retried sits inside
 * the line of work in every leader: ChatGPT keeps a turn's tool calls inside its "Worked for" section
 * (calls drawn outside it are reported as a bug, community.openai.com, Sep 2026), Cursor folds a
 * finished turn's steps into "Worked for", Claude folds them into a summary of what it ran, and Claude
 * Code shows a failed call as a one-line error under the call, never as a result card. So the card a
 * step draws gives way to its line of work once it is got past (`ToolRow`'s `workAlone`), where it
 * stood, as a line of steps that was got past keeps its place with no issue counted.
 *
 * Keyed on the tools' answers alone, so a connected AG-UI Bot's steps are read exactly as a built-in
 * Bot's are.
 */
export function recoveredSteps(
  items: readonly VisibleChatItem[],
  /** A turn is in flight: the last one, after the person's newest message, is not over. */
  busy: boolean,
): ReadonlySet<string> {
  const recovered = new Set<string>();
  /*
   * Read from the end, so each step knows what the rest of its turn went on to do: by the Bot's
   * message each later step that worked came in, and by tool. A call made side by side with the one
   * that failed, in the same message, was not made after seeing it fail, so it makes good nothing.
   */
  let workedLater = new Set<string>();
  let succeededLater = new Map<string, Set<string>>();
  // Until the newest message from the person, the turn read is the one still running, if any.
  let live = busy;
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (!item) continue;
    if (
      (item.kind === "text" && item.role === "user") ||
      item.kind === "attachments"
    ) {
      // A turn starts here: what a later one did makes good nothing in it.
      workedLater = new Set();
      succeededLater = new Map();
      live = false;
      continue;
    }
    if (item.kind !== "tool") continue;
    const step = stepDetails(item);
    const name = item.toolCall.function.name;
    const message = item.messageId ?? item.id;
    if (worked(item, step)) {
      if (isWork(name)) workedLater.add(message);
      const same = succeededLater.get(name) ?? new Set<string>();
      same.add(message);
      succeededLater.set(name, same);
      continue;
    }
    if (step.pending || step.interrupted) continue;
    // While the turn runs, only a failure the same tool then got through counts as made good.
    if (live && (step.refused || !step.failed)) continue;
    const after = step.refused || live ? succeededLater.get(name) : workedLater;
    if ((step.failed || step.refused) && after && beyond(after, message))
      recovered.add(item.id);
  }
  return recovered;
}

/** Whether any of these messages is another one than `message`. */
function beyond(messages: ReadonlySet<string>, message: string): boolean {
  return messages.size > 1 || (messages.size === 1 && !messages.has(message));
}

function worked(item: ToolItem, step: ReturnType<typeof stepDetails>) {
  return (
    item.result !== undefined &&
    !step.pending &&
    !step.failed &&
    !step.refused &&
    !step.interrupted
  );
}

/**
 * Whether a step that worked is work done for the person. A step whose answer is for the model is
 * the Bot finding its way (a tool search, its plan, the time), except a tool it found and used, and
 * a page of the person's attached file, which are the job itself.
 */
function isWork(name: string): boolean {
  return (
    !answersTheModel(name) ||
    name === CALL_FOUND_TOOL ||
    name === READ_ATTACHMENT_TOOL
  );
}
