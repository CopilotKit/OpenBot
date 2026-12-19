import type { Message } from "@ag-ui/core";
import {
  GENERATE_IMAGE_TOOL,
  parseGenerateImageResult,
} from "@openbot/shared/generate-image";
import { isSendFileTool } from "@openbot/shared/send-file";
import { useRef } from "react";
import { PendingCardsElsewhere } from "@/components/approvals/inline-approval";
import { readOutcome } from "@/lib/computers/activity";
import { sentFileOf } from "@/lib/computers/sent-file";
import { useComponentTest } from "@/lib/copilot/tool-steps";
import { oneCardPerArtifact } from "./artifact-turns";
import { type VisibleChatItem, toVisibleChatItems } from "./chat-messages";
import { drawnAsSteps, ToolRow } from "./chat-transcript";
import { mendedSends } from "./mended-sends";
import { recoveredSteps } from "./recovered-steps";
import {
  dropRepeatedAppCards,
  groupToolSteps,
  isSubtaskCall,
  type TranscriptItem,
  useDrawnTool,
} from "./tool-activity";

/**
 * One tool call of a Bot's line in a shared conversation or a group: as the server saved it
 * (`ConversationStep`), or as its run streams it (`RunStep`, run-reply.ts).
 */
export type LineStep = {
  name: string;
  /** The call's id. Absent on a step an older server saved by its name alone. */
  id?: string;
  /** What the Bot gave the tool, as the JSON it wrote; while it streams, as far as it has come. */
  arguments?: string;
  /** What the tool answered. Absent while it has none. */
  result?: string;
  /** Too long to keep whole and cut: drawn as its plain line, never its card. */
  cut?: true;
  /** From the run as it streams: its arguments are in, or its answer is (`RunStep`). */
  done?: boolean;
};

/**
 * Whether a step can be drawn as its call: it has its id and its arguments, whole. A step an older
 * server saved by its name alone, or one cut short, can't: a chart drawn from no figures is "There is
 * no data to chart", so it is the line it always was.
 */
function wholeCall(step: LineStep): boolean {
  return step.id !== undefined && step.arguments !== undefined && !step.cut;
}

/** The arguments of a step drawn as its plain line: kept for what it acted on where they still read. */
function plainArguments(step: LineStep): string {
  if (step.arguments === undefined) return "{}";
  try {
    JSON.parse(step.arguments);
    return step.arguments;
  } catch {
    return "{}";
  }
}

/**
 * A line's steps as the messages a conversation of one holds: each call in a Bot's message of its
 * own (the server doesn't say which calls a step made together), and each answer as its tool message.
 * Drawn from these by the same projection as a conversation of one (`toVisibleChatItems`), so every
 * rule it keeps (an answer that points to an earlier one, a drawing that is no row, a reaction that is
 * the whole answer) holds here too. Exported for its test.
 */
export function lineMessages(
  lineId: string,
  steps: readonly LineStep[],
): { messages: Message[]; plain: Set<string> } {
  const messages: Message[] = [];
  const plain = new Set<string>();
  steps.forEach((step, at) => {
    const whole = wholeCall(step);
    const id = step.id ?? `${lineId}:tool:${at}`;
    if (!whole) plain.add(id);
    messages.push({
      id: `${lineId}:step:${at}`,
      role: "assistant",
      toolCalls: [
        {
          id,
          type: "function",
          function: {
            name: step.name,
            arguments: whole ? (step.arguments ?? "") : plainArguments(step),
          },
        },
      ],
    });
    /*
     * A whole call is answered once its answer came. A plain one is over (an older server saved only
     * finished steps), unless it streams and is still under way.
     */
    const result = whole
      ? step.result
      : step.done === false
        ? undefined
        : // An answer cut short is not read as one: the line says the step happened.
          step.cut || step.result === undefined
          ? ""
          : step.result;
    if (result !== undefined)
      messages.push({
        id: `${lineId}:result:${at}`,
        role: "tool",
        toolCallId: id,
        content: result,
      });
  });
  return { messages, plain };
}

/**
 * A Bot's tool calls in a shared conversation's or a group's line, drawn exactly as a conversation of
 * one draws them: through its projection (`toVisibleChatItems`), its grouping (`groupToolSteps`) and
 * its row (`ToolRow`), with each call's real arguments and answer. So a chart, an artifact's card, a
 * settings tool's card, a picture, a sent file, a connect-an-app card and a server's own line all draw
 * here as they do there, folding and grouping the same way, and a connected AG-UI Bot's calls draw as
 * a built-in Bot's do: the row keys on the call, never on which Bot made it.
 *
 * `running`: the line's turn is still going, so its newest row may still be receiving arguments and a
 * call with no answer is under way. `spoke`: the Bot has said something in the line, after its steps.
 *
 * A waiting approval's card is drawn above the message box (`SharedWaits`), or on the Bot's page for a
 * group, never again in the line (`PendingCardsElsewhere`).
 */
export function BotTurnSteps({
  lineId,
  steps,
  running,
  spoke,
}: {
  lineId: string;
  steps: readonly LineStep[];
  running: boolean;
  spoke: boolean;
}) {
  const isDrawn = useDrawnTool();
  const isComponent = useComponentTest();
  // Which row each step was drawn in, so a row keeps its key as the line grows (`groupToolSteps`).
  const rowIds = useRef(new Map<string, string>());
  const { messages, plain } = lineMessages(lineId, steps);
  const visible: VisibleChatItem[] = oneCardPerArtifact(
    dropRepeatedAppCards(toVisibleChatItems(messages, isComponent)),
  );
  const items = groupToolSteps(visible, isDrawn, rowIds.current);
  if (items.length === 0) return null;
  const mended = mendedSends(visible);
  const recovered = recoveredSteps(visible, running);
  const last = items.at(-1);
  const answered = (item: TranscriptItem | undefined) =>
    item?.kind === "tools"
      ? item.steps.every((step) => step.result !== undefined)
      : item?.kind === "tool" && item.result !== undefined;
  /*
   * Every step answered and nothing said yet: the Bot is working out its next move, and the line of
   * steps says so itself, as in a conversation of one (`thinkingInLine`).
   */
  const thinking =
    running &&
    !spoke &&
    last?.kind === "tools" &&
    answered(last) &&
    !last.steps.every(isSubtaskCall) &&
    drawnAsSteps(last.steps, isDrawn, { folds: true, openAmongRows: false })
      ? "Thinking"
      : undefined;
  return (
    <PendingCardsElsewhere.Provider value={true}>
      <div className="flex w-full flex-col gap-3" data-slot="turn-steps">
        {items.map((item, index) => {
          if (item.kind !== "tool" && item.kind !== "tools") return null;
          const rowSteps = item.kind === "tools" ? item.steps : [item];
          const [first] = rowSteps;
          return (
            <ToolRow
              active={running && index === items.length - 1}
              folds={item.kind === "tools"}
              id={item.id}
              inFlight={running}
              key={item.id}
              // Nothing here carries a task on in this conversation: an app card's "carry on" would
              // send to a conversation of one.
              latest={false}
              recovered={recovered}
              spokeAfter={spoke}
              steps={rowSteps}
              // A step drawn by its name alone is the line of work it always was, not a card.
              workAlone={
                (rowSteps.length === 1 && plain.has(first?.id ?? "")) ||
                mended.has(first?.id ?? "")
              }
              {...(thinking && index === items.length - 1 ? { thinking } : {})}
            />
          );
        })}
        {/* Steps all answered, no line of steps to say it, and nothing said yet. */}
        {running && !spoke && !thinking && answered(last) ? (
          <p
            className="tool-line-running text-sm text-muted-foreground"
            role="status"
          >
            Thinking
          </p>
        ) : null}
      </div>
    </PendingCardsElsewhere.Provider>
  );
}

/**
 * The files a line's steps draw as cards themselves (a file sent from the Bot's computer, a picture
 * it made), by the address the card opens: a line that lists its files too (`GroupMessage.files`)
 * draws each of these once, as its step's card, and only the rest under its words.
 */
export function stepFileUrls(steps: readonly LineStep[]): Set<string> {
  const urls = new Set<string>();
  for (const step of steps) {
    if (!wholeCall(step) || step.result === undefined) continue;
    if (step.name === GENERATE_IMAGE_TOOL) {
      const made = parseGenerateImageResult(step.result);
      if (made?.ok) urls.add(made.image.url);
      continue;
    }
    if (!isSendFileTool(step.name)) continue;
    const file = sentFileOf(readOutcome(step.result));
    if (file) urls.add(file.url);
  }
  return urls;
}
