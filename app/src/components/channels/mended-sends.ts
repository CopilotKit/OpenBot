import { isSendFileTool } from "@openbot/shared/send-file";
import { readOutcome } from "@/lib/computers/activity";
import { sentFileOf } from "@/lib/computers/sent-file";
import type { VisibleChatItem } from "./chat-messages";

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/**
 * The sends that delivered nothing and that the same reply then made good: it sent a file of the
 * same name after them. By the id of each such step.
 *
 * FOUND IN A STAGING RUN. Asked to copy a deck and add five pictures, a Bot built
 * "Board update U18.pptx" in the folder its shell was in, said the deck was built, asked to send
 * "work/Board update U18.pptx" from the top of its workspace, was told there was no file there, and
 * sent "dt/work/Board update U18.pptx" two seconds later. A send that delivered nothing folds into
 * the work beside it (`sentNothing` in tool-activity.tsx), but this one came straight after the Bot's
 * words, with no work to fold into, so it stood as a red "Didn't send a file" line right above the
 * deck's card, and the person read it as something having gone wrong with the deck in front of them.
 *
 * What the assistants people know do with a step that failed and was tried again: it sits inside the
 * folded line of work and what came of it is what shows. Cursor rolls finished steps into "Worked
 * for", ChatGPT into its "Worked for" section, Claude into a one-line summary of what it ran. So a
 * send made good is drawn as that folded line even on its own ("Tried to send a file · 1 issue"),
 * which opens to the step and its reason, as `sentNothing`'s fold does beside other work.
 *
 * ONLY A SLIP, AND ONLY ONCE IT IS MADE GOOD. A send that didn't work (no file at that path, the
 * computer not answering, the computer still starting), followed in the same reply by a send that
 * delivered a file of the same name. A refusal is a decision, a rule's, a boundary's or the person's,
 * and keeps its line; so does a send whose outcome nobody knows, and every failure with no file
 * after it, which is said plainly.
 *
 * Keyed on the tools and their answers, so it holds for any Bot over AG-UI: a connected Bot calls the
 * same tools, and the server answers them.
 */
export function mendedSends(
  items: readonly VisibleChatItem[],
): ReadonlySet<string> {
  const mended = new Set<string>();
  // The names of the files the rest of the reply delivered, read from its end.
  let deliveredLater = new Set<string>();
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index];
    if (!item) continue;
    if (item.kind === "text" && item.role === "user") {
      // The reply before this message ends here: what a later one sent makes good nothing in it.
      deliveredLater = new Set();
      continue;
    }
    if (item.kind !== "tool" || !isSendFileTool(item.toolCall.function.name))
      continue;
    const outcome = readOutcome(item.result);
    const delivered = sentFileOf(outcome)?.name;
    if (delivered) {
      deliveredLater.add(delivered);
      continue;
    }
    if (
      outcome === null ||
      outcome.ok !== false ||
      outcome.refused === true ||
      outcome.outcomeUnknown === true
    )
      continue;
    const asked = askedName(item);
    if (asked !== null && deliveredLater.has(asked)) mended.add(item.id);
  }
  return mended;
}

/** The file a send asked for, by name: the end of `computer_send_file`'s path, or `send_file`'s name. */
function askedName(item: ToolItem): string | null {
  let args: unknown;
  try {
    args = JSON.parse(item.toolCall.function.arguments || "{}");
  } catch {
    return null;
  }
  if (!args || typeof args !== "object") return null;
  const { path, name } = args as { path?: unknown; name?: unknown };
  const asked = typeof path === "string" ? path : name;
  if (typeof asked !== "string") return null;
  return asked.trim().split(/[\\/]/).pop() || null;
}
