import type { Message } from "@ag-ui/core";
import type { AbstractAgent } from "@copilotkit/react-core/v2";

/**
 * The messages a run made and its own snapshot then took away: gone for good, so a read of the
 * stored thread that is a beat behind never puts them back.
 *
 * A MESSAGES_SNAPSHOT is the whole set of the roles it carries. "Entries it repeats replace the
 * client's copies, and ones it leaves out are removed" (docs.ag-ui.com/concepts/events,
 * MessagesSnapshot). AG-UI's client applies it so, and the store compacts a thread's events the same
 * way. But the store is read while it catches up, and a read taken part way through a run holds the
 * run as it stood then, the messages its snapshot later took away included.
 *
 * FOUND IN THE STOCK AG-UI CONFORMANCE SUITE, on LlamaIndex's AG-UI adapter: it streams its answer
 * under one id and ends the run with a snapshot holding the same words under a fresh one
 * (llama-index-protocols-ag-ui 0.5.0: agent.py's `resp_id = uuid4()` for the stream, utils.py's
 * `llama_index_message_to_ag_ui_message` minting the reply's id). The streamed copy was gone from the
 * screen, as the snapshot says, until a read of the store taken half way through that stream brought
 * it back as a message the screen did not have: the answer, then a cut-off copy of it under it.
 *
 * Only a role the snapshot carries: one that carries none of a role "says nothing about that role
 * and the client keeps the messages it already has" (the same page).
 *
 * ONLY WHAT THE SAME RUN MADE. A join's snapshot is the gateway's thread, which can lag the store
 * (`mergeStoredMessages`), so what it leaves out may be newer than it, not removed. A run's own
 * snapshot, at its end, is that run's word on what it said.
 */
export function watchSnapshotRemovals(
  agent: AbstractAgent,
  removed: Set<string>,
): () => void {
  /** The messages there were when the run started: none of them is this run's to take away. */
  let before: ReadonlySet<string> = new Set(agent.messages.map(({ id }) => id));
  const { unsubscribe } = agent.subscribe({
    onRunStartedEvent: ({ messages }) => {
      before = new Set(messages.map(({ id }) => id));
    },
    onMessagesSnapshotEvent: ({ event, messages }) => {
      const kept = new Set(event.messages.map(({ id }) => id));
      // A snapshot that carries none of a role says nothing about that role's messages.
      const roles = new Set<string>(event.messages.map(({ role }) => role));
      for (const message of messages) {
        if (!roles.has(message.role)) continue;
        if (!kept.has(message.id) && !before.has(message.id))
          removed.add(message.id);
      }
    },
  });
  return unsubscribe;
}

/**
 * The messages of the current turn a snapshot dropped, to be put back.
 *
 * A snapshot is the whole conversation as the store compacted it, and the compaction can lose the
 * turn it ends: a tool call that starts inside a text message still open, naming no parent, is
 * stored as the call alone, and the snapshot that ends the run carries neither the person's
 * message nor the words around the call. Applied as it stands, it replaces everything the agent
 * holds, so the run that carries the call's result back is sent a thread with no question in it
 * and the Bot answers nothing, with no error anywhere. The screen held the whole turn until the
 * snapshot arrived, so what it dropped of that turn is put back where it was.
 *
 * ONLY THE CURRENT TURN: from the person's newest message on. Older messages a snapshot leaves
 * out are its word on the history (a summary standing in for them, a reply handed back under a
 * fresh id), and putting those back would undo it. Nor is a message put back that the snapshot
 * carries another way: the same words under a fresh id, a call under the store's
 * `assistant-<call>` id, a result for a call it already answers.
 */
export function snapshotDroppedTurn(
  held: readonly Message[],
  snapshot: readonly Message[],
): Message[] {
  const turnAt = held.findLastIndex((message) => message.role === "user");
  if (turnAt === -1) return [];
  const keptIds = new Set(snapshot.map((message) => message.id));
  const keptCalls = new Set(
    snapshot.flatMap((message) =>
      message.role === "assistant"
        ? (message.toolCalls ?? []).map((call) => call.id)
        : [],
    ),
  );
  const keptWords = new Set(
    snapshot.flatMap((message) =>
      typeof message.content === "string" && message.content !== ""
        ? [`${message.role}\n${message.content}`]
        : [],
    ),
  );
  return held.slice(turnAt).filter((message) => {
    if (keptIds.has(message.id)) return false;
    if (
      typeof message.content === "string" &&
      message.content !== "" &&
      keptWords.has(`${message.role}\n${message.content}`)
    )
      return false;
    if (
      message.role === "assistant" &&
      message.toolCalls?.length &&
      message.toolCalls.every((call) => keptCalls.has(call.id))
    )
      return false;
    if (message.role === "tool" && keptCalls.has(message.toolCallId))
      return false;
    return true;
  });
}

/**
 * `messages` with `dropped` put back where they were held: each before the first message that
 * followed it then, by id or by the call it carries (`assistant-<call>` for the call's own id).
 * A dropped message nothing followed goes last. The same array when there is nothing to put back,
 * or everything dropped is already there.
 */
export function withDroppedTurnRestored(
  messages: readonly Message[],
  dropped: readonly Message[],
  held: readonly Message[],
): Message[] {
  const present = new Set(messages.map((message) => message.id));
  const missing = dropped.filter((message) => !present.has(message.id));
  if (missing.length === 0) return messages as Message[];
  const heldAt = new Map(held.map((message, at) => [message.id, at]));
  const positionOf = (message: Message): number => {
    const at = heldAt.get(message.id);
    if (at !== undefined) return at;
    if (message.role === "assistant")
      for (const call of message.toolCalls ?? []) {
        const callAt = heldAt.get(call.id);
        if (callAt !== undefined) return callAt;
      }
    return -1;
  };
  const restored: Message[] = [];
  let next = 0;
  for (const message of messages) {
    const at = positionOf(message);
    // A message the screen never held (the Bot's role, its granted tools) sat before the turn.
    while (next < missing.length && at !== -1) {
      const droppedAt = heldAt.get(missing[next]?.id ?? "") ?? -1;
      if (droppedAt > at) break;
      const put = missing[next];
      if (put) restored.push(put);
      next += 1;
    }
    restored.push(message);
  }
  for (; next < missing.length; next += 1) {
    const put = missing[next];
    if (put) restored.push(put);
  }
  return restored;
}

/**
 * Keep the current turn whole through a run's snapshot (`snapshotDroppedTurn`): what the snapshot
 * dropped of it is put back as the run ends, so the screen keeps it and the run carrying a call's
 * result back is sent the question it answers. Checked again as the next run starts, in case the
 * snapshot landed after the run it ended.
 */
export function keepTurnThroughSnapshot(agent: AbstractAgent): () => void {
  let dropped: Message[] = [];
  let held: readonly Message[] = [];
  const restore = (messages: readonly Message[]) => {
    if (dropped.length === 0) return undefined;
    const restored = withDroppedTurnRestored(messages, dropped, held);
    return restored === messages ? undefined : { messages: restored };
  };
  const { unsubscribe } = agent.subscribe({
    onMessagesSnapshotEvent: ({ event, messages }) => {
      held = messages;
      dropped = snapshotDroppedTurn(messages, event.messages);
    },
    onRunFinishedEvent: ({ messages }) => restore(messages),
    onRunErrorEvent: ({ messages }) => restore(messages),
    onRunInitialized: ({ messages }) => restore(messages),
  });
  return unsubscribe;
}
