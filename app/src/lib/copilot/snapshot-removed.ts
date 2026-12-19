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
  // An agent whose snapshots `snapshotsKeepNewer` applies says what each took away here.
  const hear = (ids: readonly string[]) => {
    for (const id of ids) removed.add(id);
  };
  const told = removalListeners.get(agent) ?? new Set();
  told.add(hear);
  removalListeners.set(agent, told);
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
  return () => {
    told.delete(hear);
    unsubscribe();
  };
}

/** Who hears what each snapshot took away, for an agent `snapshotsKeepNewer` applies them on. */
const removalListeners = new WeakMap<
  object,
  Set<(ids: readonly string[]) => void>
>();

type SnapshotMessage = Message & {
  subagentRunId?: string | null;
  toolCallId?: string;
  toolCalls?: readonly { id: string }[];
  activityType?: string;
};

/** The activity kinds a snapshot says it is the whole of (AG-UI's client metadata), as it reads it. */
function authoritativeActivityTypes(event: {
  metadata?: unknown;
}): readonly string[] | null | undefined {
  const metadata = event.metadata as Record<string, unknown> | undefined;
  if (!metadata || !Object.hasOwn(metadata, "@ag-ui/client")) return undefined;
  const ours = metadata["@ag-ui/client"];
  if (!ours || typeof ours !== "object" || Array.isArray(ours)) return [];
  if (!Object.hasOwn(ours, "authoritativeActivityTypes")) return undefined;
  const types = (ours as { authoritativeActivityTypes?: unknown })
    .authoritativeActivityTypes;
  if (types === null) return null;
  return Array.isArray(types) && types.every((one) => typeof one === "string")
    ? types
    : [];
}

/**
 * The messages after a MESSAGES_SNAPSHOT, as AG-UI's client applies one (docs.ag-ui.com/concepts/
 * events, MessagesSnapshot: entries it repeats replace the client's copies, ones it leaves out are
 * removed, new ones are added), with one difference: it takes away only what its own run made.
 * Messages there were when that run started (`before`) and that it leaves out stay, after the message
 * they followed. What it carries is in its order, and a copy it holds of a message under another id
 * (the same step's answer, the same calls) takes that message's place. With the ids it took away.
 *
 * WHY. A snapshot is a run's word on its own messages, not on the conversation before it. FOUND ON
 * CANDIDATE 5 (GD51-claude, 12 Dec 2026): the server carries each approval a person decides on in a
 * run of its own, from the conversation as it stood when that card was asked, and a Bot connected
 * over AG-UI ends each step with a snapshot of that input and what it added. Six cards allowed at
 * once, the page drew the conversation as it stood at the first card ("plan 1 of 4", an early step in
 * progress, the cards gone, "Thinking") for twenty seconds over everything that came after it. Only
 * on Claude: the Claude engine ends every turn with a snapshot that restates the turn whole
 * (agent-claude-sdk/src/adapter.py, `_keep_reasoning`); the LangGraph engine sends none. Claude Code
 * resumes a session by appending to the conversation it has, tool calls and results kept
 * (code.claude.com/docs/en/sessions, read 12 Dec 2026), and so does this, for every Bot.
 */
export function snapshotOver<M extends Message>(
  current: readonly M[],
  event: { messages: readonly Message[]; metadata?: unknown },
  before: ReadonlySet<string>,
): { messages: M[]; removed: string[] } {
  const incoming = (event.messages as SnapshotMessage[]).map((message) => {
    if (message.subagentRunId !== null) return message;
    const { subagentRunId: _none, ...rest } = message;
    return rest as SnapshotMessage;
  });
  const byId = new Map(incoming.map((message) => [message.id, message]));
  const byResult = new Map<string, SnapshotMessage>();
  const byCall = new Map<string, SnapshotMessage>();
  for (const message of incoming) {
    if (message.role === "tool" && message.toolCallId)
      byResult.set(message.toolCallId, message);
    if (message.role === "assistant")
      for (const call of message.toolCalls ?? []) byCall.set(call.id, message);
  }
  const twinOf = (message: SnapshotMessage): SnapshotMessage | undefined => {
    const same = byId.get(message.id);
    if (same) return same;
    if (message.role === "tool" && message.toolCallId)
      return byResult.get(message.toolCallId);
    const calls = message.role === "assistant" ? (message.toolCalls ?? []) : [];
    const [first] = calls;
    if (!first) return undefined;
    const holder = byCall.get(first.id);
    return holder && calls.every((call) => byCall.get(call.id) === holder)
      ? holder
      : undefined;
  };
  // As AG-UI's client: a snapshot that carries no activity or reasoning says nothing of them.
  const authoritative = authoritativeActivityTypes(event);
  const hasActivity = incoming.some((message) => message.role === "activity");
  const hasReasoning = incoming.some((message) => message.role === "reasoning");
  const saysNothingOf = (message: SnapshotMessage) =>
    (message.role === "activity" &&
      (authoritative
        ? !authoritative.includes(message.activityType ?? "")
        : authoritative !== null && !hasActivity)) ||
    (message.role === "reasoning" && !hasReasoning);
  /*
   * In the snapshot's order, as AG-UI's client puts what it carries. What it leaves out and is kept
   * stays after the message it followed on the screen, and what came before all of them first.
   */
  const shownFor = new Map<string, SnapshotMessage>();
  const keptAfter = new Map<string | null, SnapshotMessage[]>();
  const removed: string[] = [];
  let anchor: string | null = null;
  for (const message of current as readonly SnapshotMessage[]) {
    const twin = twinOf(message);
    if (twin) {
      if (!shownFor.has(twin.id))
        shownFor.set(
          twin.id,
          before.has(message.id) && cutShort(twin, message) ? message : twin,
        );
      anchor = twin.id;
      continue;
    }
    if (saysNothingOf(message) || before.has(message.id))
      keptAfter.set(anchor, [...(keptAfter.get(anchor) ?? []), message]);
    else removed.push(message.id);
  }
  const messages: SnapshotMessage[] = [...(keptAfter.get(null) ?? [])];
  const placed = new Set<string>();
  for (const message of incoming) {
    if (placed.has(message.id)) continue;
    placed.add(message.id);
    messages.push(
      shownFor.get(message.id) ?? message,
      ...(keptAfter.get(message.id) ?? []),
    );
  }
  return { messages: messages as unknown as M[], removed };
}

/**
 * Whether a snapshot's copy of a message from before its run holds less of it than the screen: the
 * start of its words, or fewer of its calls. An older picture of it, not a newer one.
 */
function cutShort(copy: SnapshotMessage, shown: SnapshotMessage): boolean {
  if (
    typeof copy.content === "string" &&
    typeof shown.content === "string" &&
    copy.content.length < shown.content.length &&
    shown.content.startsWith(copy.content)
  )
    return true;
  return (copy.toolCalls?.length ?? 0) < (shown.toolCalls?.length ?? 0);
}

/**
 * Apply every MESSAGES_SNAPSHOT `agent` hears as `snapshotOver` says, so a snapshot older than the
 * conversation on the screen never takes away what came after it, for every Bot: built in or
 * connected over AG-UI, each reaches the screen through this agent. What each took away is told to
 * `watchSnapshotRemovals`. Returns how to stop.
 */
export function snapshotsKeepNewer(agent: AbstractAgent): () => void {
  let before: ReadonlySet<string> = new Set(agent.messages.map(({ id }) => id));
  /*
   * A MESSAGE WHOSE STREAM NEVER ENDED IS NOT THE CONVERSATION BEFORE A RUN: it was cut off, and the
   * run that carries its turn on says it again. FOUND BY THE SERVER-KILLED JOURNEYS (13 Dec 2026): a
   * server killed while an answer streamed, the turn was carried on by the other server, and the page
   * joined that run, whose first snapshot held the conversation without the cut-off answer and then
   * streamed the whole answer again under a new id. Kept as "from before the run", the cut-off copy
   * stood above the whole answer, every paragraph twice. AG-UI's client takes it away, as the snapshot
   * says (docs.ag-ui.com/concepts/events, MessagesSnapshot); so does this, for a stream that never
   * ended only. A finished message from before the run is still never taken away.
   */
  const unfinished = new Set<string>();
  const { unsubscribe } = agent.subscribe({
    onRunStartedEvent: ({ messages }) => {
      before = new Set(
        messages.map(({ id }) => id).filter((id) => !unfinished.has(id)),
      );
    },
    onTextMessageStartEvent: ({ event }) => {
      unfinished.add(event.messageId);
    },
    onTextMessageEndEvent: ({ event }) => {
      unfinished.delete(event.messageId);
    },
    // A run that finished ended every stream it had: only a run cut off leaves one open.
    onRunFinishedEvent: () => {
      unfinished.clear();
    },
    onMessagesSnapshotEvent: ({ event, messages }) => {
      for (const message of event.messages) unfinished.delete(message.id);
      const after = snapshotOver(messages, event, before);
      for (const hear of removalListeners.get(agent) ?? []) hear(after.removed);
      return { messages: after.messages, stopPropagation: true };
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
