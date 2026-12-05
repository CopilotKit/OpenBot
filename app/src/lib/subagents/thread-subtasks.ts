import { SUBAGENT_TOOL } from "@openbot/shared/subagent";
import { useSyncExternalStore } from "react";
import type { VisibleChatItem } from "@/components/channels/chat-messages";
import { isPersonSentMessage } from "@/components/channels/transcript-turns";

type ToolItem = Extract<VisibleChatItem, { kind: "tool" }>;

/*
 * The subtasks a conversation's transcript is drawing, for the view that opens one of them.
 *
 * A subtask's own facts (what it was asked, whether it has finished, its answer) are in the
 * conversation's call and its result, which only the conversation has: the subagent's own thread
 * says what it did, never whether it is still doing it. The transcript hands them over through this
 * store as it draws them, as it hands a task's Details pane its work (`thread-work.ts`), so the view
 * never reads the conversation a second time and follows the call as it changes.
 */

/** One subtask as its conversation draws it. */
export type ThreadSubtask = {
  /** The `run_subagent` call, with its result once it has one. */
  call: ToolItem;
  /** Its turn is the one in flight, so without a result it is still running. */
  inFlight: boolean;
};

/** The subtask calls among a transcript's items, each saying whether its turn is in flight. */
export function subtasksOf(
  items: readonly VisibleChatItem[],
  busy: boolean,
): ThreadSubtask[] {
  const turnStart = items.findLastIndex(
    (item) =>
      (item.kind === "text" && isPersonSentMessage(item.role, item.text)) ||
      item.kind === "attachments",
  );
  return items.flatMap((item, index) =>
    item.kind === "tool" && item.toolCall.function.name === SUBAGENT_TOOL
      ? [{ call: item, inFlight: busy && index > turnStart }]
      : [],
  );
}

const published = new Map<string, readonly ThreadSubtask[]>();
const signatures = new Map<string, string>();
const listeners = new Set<() => void>();

/** What tells two drawings of a thread's subtasks apart: which calls, their answers, their turn. */
function signature(subtasks: readonly ThreadSubtask[]): string {
  return JSON.stringify(
    subtasks.map(({ call, inFlight }) => [
      call.toolCall.id,
      call.toolCall.function.arguments,
      call.result === undefined ? null : String(call.result),
      inFlight,
    ]),
  );
}

/** Say which subtasks a thread's transcript draws now. */
export function publishThreadSubtasks(
  threadId: string,
  next: readonly ThreadSubtask[],
): void {
  const said = signature(next);
  if (signatures.get(threadId) === said) return;
  signatures.set(threadId, said);
  published.set(threadId, next);
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

const NONE: readonly ThreadSubtask[] = [];

/**
 * One subtask of a conversation, kept current while its transcript is drawn. Undefined until the
 * transcript has drawn it: while the conversation's history is still on its way, say.
 */
export function useThreadSubtask(
  threadId: string | undefined,
  toolCallId: string,
): ThreadSubtask | undefined {
  const subtasks = useSyncExternalStore(
    subscribe,
    () => (threadId ? published.get(threadId) : undefined) ?? NONE,
  );
  return subtasks.find((one) => one.call.toolCall.id === toolCallId);
}
