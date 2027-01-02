import { sessionStore } from "@openbot/shared/browser-storage";
import { useCallback, useSyncExternalStore } from "react";
import { keptByThePage } from "@/lib/page-memory";
import { personalMemory } from "@/lib/personal-memory";
import type { QueuedMessage } from "./queue";

/**
 * WHAT IS QUEUED IN EACH CONVERSATION, KEPT BY THE CONVERSATION AND NOT BY THE SCREEN SHOWING IT.
 *
 * The queue used to be state in the conversation's view, so switching to another Bot unmounted it
 * and took the queued messages with it, while the turn they were waiting for went on in this tab
 * (`turns-finished-away.ts`): the person came back to the Bot still working and their message gone.
 * Found by Jordan on 2026-12-08. Claude Code moves a session's queued messages with it when it goes
 * to the background and sends them there; Codex keeps them on the thread (`codex queue --thread`);
 * Open WebUI keeps a chat's queue by chat id and sends it when the chat is open again. So the queue
 * is kept here, by conversation, for as long as this tab lives.
 *
 * KEPT AS THE PERSON'S OWN, in memory as in storage: under the person and the organization, as well
 * as the conversation (`personalMemory`). A conversation can be shared, and a tab signed out of and
 * into by someone else: kept by conversation alone, the next person to open it in this tab was shown
 * what the last one had queued there, and it went with their next turn, as theirs. Nothing is kept
 * while the person is unknown.
 *
 * And for a reload of this tab: written to `sessionStorage` under the same key, and read back only
 * when the page was reloaded. `sessionStorage` is per tab, which is the reach of
 * a turn here, but the browser copies it into a duplicated tab, and a queue read there would be sent
 * twice.
 *
 * Every attachment on a queued message is uploaded already (`canSendDraft` refuses to park one that
 * is not), so its source is a URL and the whole entry is plain JSON.
 */

const PREFIX = "openbot:queued:";
const EMPTY: readonly QueuedMessage[] = [];

/** Each person's queues, by conversation key. */
const queues = personalMemory<readonly QueuedMessage[]>(PREFIX);
/** Who is drawing a conversation's queue: screens, not anyone's words, so by conversation key. */
const listeners = new Map<string, Set<() => void>>();
/** The person's conversation keys whose queue was read back from storage once already, or had nothing to read. */
const read = personalMemory<true>(PREFIX);
/** Conversations open on screen now, each counted per view showing it. */
const onScreen = new Map<string, number>();

const reloaded = (() => {
  try {
    const entry = performance.getEntriesByType("navigation")[0] as
      | PerformanceNavigationTiming
      | undefined;
    return entry?.type === "reload";
  } catch {
    return false;
  }
})();

function storageKey(key: string): string | undefined {
  return queues.keyFor(key);
}

function fromStorage(key: string): readonly QueuedMessage[] {
  const stored = storageKey(key);
  if (!stored) return EMPTY;
  try {
    const raw = sessionStore().getItem(stored);
    if (!raw) return EMPTY;
    // Not a reload: what is there was copied from another tab, whose queue it is.
    if (!reloaded) {
      sessionStore().removeItem(stored);
      return EMPTY;
    }
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) && parsed.every(isQueuedMessage)
      ? parsed
      : EMPTY;
  } catch {
    return EMPTY;
  }
}

function isQueuedMessage(value: unknown): value is QueuedMessage {
  if (typeof value !== "object" || value === null) return false;
  const message = value as Partial<QueuedMessage>;
  return (
    typeof message.id === "string" &&
    typeof message.text === "string" &&
    Array.isArray(message.commandIds) &&
    Array.isArray(message.attachments)
  );
}

/**
 * The name a conversation's queue is kept under: the screen that queues into it and anything that
 * asks what waits in it (Hand back, `useMainChatView`) name it the same way.
 */
export function conversationQueueKey(conversationId: string): string {
  return `conversation:${conversationId}`;
}

/** How many messages wait in this queue now, kept current as it changes. */
export function useQueuedCount(key: string): number {
  return useSyncExternalStore(
    useCallback(
      (changed: () => void) => onQueuedInChanged(key, changed),
      [key],
    ),
    () => queuedIn(key).length,
  );
}

/** What is queued in this conversation now, in the order it goes. The same array until it changes. */
export function queuedIn(key: string): readonly QueuedMessage[] {
  const held = queues.get(key);
  if (held) return held;
  if (!read.get(key) && read.set(key, true)) {
    const restored = fromStorage(key);
    if (restored.length > 0) {
      queues.set(key, restored);
      return restored;
    }
  }
  return EMPTY;
}

/** Replace this conversation's queue, and tell whoever is drawing it. */
export function setQueuedIn(
  key: string,
  queue: readonly QueuedMessage[],
  { keep = true }: { keep?: boolean } = {},
): void {
  if (queue === queuedIn(key)) return;
  if (queue.length === 0) queues.delete(key);
  else queues.set(key, queue);
  if (keep) {
    const stored = storageKey(key);
    if (stored) {
      read.set(key, true);
      try {
        if (queue.length === 0) sessionStore().removeItem(stored);
        else sessionStore().setItem(stored, JSON.stringify(queue));
      } catch {
        // Without storage the queue lasts as long as the page, as it does on a switch.
      }
    }
  }
  for (const listener of [...(listeners.get(key) ?? [])]) listener();
}

/** Whether a reload of this tab would find this conversation's queue as it is now. */
export function queueSaved(key: string): boolean {
  const stored = storageKey(key);
  if (!stored) return false;
  try {
    return (
      (sessionStore().getItem(stored) ?? "[]") === JSON.stringify(queuedIn(key))
    );
  } catch {
    return false;
  }
}

/** Hear when this conversation's queue changes. */
export function onQueuedInChanged(
  key: string,
  listener: () => void,
): () => void {
  let forKey = listeners.get(key);
  if (!forKey) {
    forKey = new Set();
    listeners.set(key, forKey);
  }
  forKey.add(listener);
  return () => {
    forKey.delete(listener);
    if (forKey.size === 0) listeners.delete(key);
  };
}

/** A view of this conversation is on screen until the returned function is called. */
export function showingQueue(key: string): () => void {
  onScreen.set(key, (onScreen.get(key) ?? 0) + 1);
  let shown = true;
  return () => {
    if (!shown) return;
    shown = false;
    const left = (onScreen.get(key) ?? 1) - 1;
    if (left > 0) onScreen.set(key, left);
    else onScreen.delete(key);
  };
}

/**
 * WHAT LEFT THE QUEUE BECAUSE A STEP OF THE BOT'S READ IT, UNTIL THE CONVERSATION'S MESSAGES HOLD IT.
 *
 * A message handed to the Bot mid-turn (lib/channels/mid-turn.ts) leaves the queue once the server
 * says a step read it: it is in the conversation then, under `mid-turn-<id>`. The run streams it in
 * as the person's message, when this tab hears the run that read it. FOUND IN REAL USE (1 Jan 2027):
 * a person sent the same words twice at once in a conversation just started, the Bot read the second
 * at its next step, and the run this tab heard never carried it. It left the queue and was nowhere on
 * screen, with nothing said, until the conversation was opened again. So what the Bot read is drawn
 * as sent from here, by its id, until the conversation's messages hold that id, as Claude Code shows
 * a message typed while it works in the transcript where it was taken in. Never by its words: the
 * same words sent twice are two messages.
 *
 * WHERE IT WAS READ, NOT AT THE BOTTOM. It is drawn after the message that was last on screen when
 * it was read (`after`), so what is said after it stays after it. The conversation is read again
 * for it (`ConversationView`'s `onReadAgain`), which brings its true place. It is kept only while
 * the view that saw it read is open: a conversation opened again reads it from the conversation,
 * on the page that holds it, and never draws it at the bottom of another. The person's own words,
 * so kept as theirs (`personalMemory`), as the queue is.
 */
export type ReadByTheBot = {
  readonly message: QueuedMessage;
  /** The message it is drawn after: undefined until a view places it, null at the very start. */
  readonly after?: string | null;
};

const NONE_READ: readonly ReadByTheBot[] = [];
const readByTheBot = personalMemory<readonly ReadByTheBot[]>(
  "openbot:read-by-the-bot:",
);

function changedReadByTheBot(key: string, next: readonly ReadByTheBot[]): void {
  if (next.length === 0) readByTheBot.delete(key);
  else readByTheBot.set(key, next);
  for (const listener of [...(listeners.get(key) ?? [])]) listener();
}

/** These messages a step of the Bot's read: drawn as sent until the conversation's messages hold them. */
export function keepReadByTheBot(
  key: string,
  messages: readonly QueuedMessage[],
): void {
  if (messages.length === 0) return;
  const ids = new Set(messages.map((message) => message.id));
  const kept = readByTheBotIn(key).filter((read) => !ids.has(read.message.id));
  changedReadByTheBot(key, [
    ...kept,
    ...messages.map((message) => ({ message })),
  ]);
}

/** What the Bot read of this conversation's queue that its messages may not hold yet. The same array until it changes. */
export function readByTheBotIn(key: string): readonly ReadByTheBot[] {
  return readByTheBot.get(key) ?? NONE_READ;
}

/** Every one not placed yet is drawn after `after`, the message last on screen as it was read. */
export function placeReadByTheBot(key: string, after: string | null): void {
  const kept = readByTheBotIn(key);
  if (!kept.some((read) => read.after === undefined)) return;
  changedReadByTheBot(
    key,
    kept.map((read) =>
      read.after === undefined ? { message: read.message, after } : read,
    ),
  );
}

/** The conversation's messages hold these now: they are drawn from there. */
export function letGoReadByTheBot(key: string, ids: ReadonlySet<string>): void {
  const kept = readByTheBotIn(key);
  if (!kept.some((read) => ids.has(read.message.id))) return;
  changedReadByTheBot(
    key,
    kept.filter((read) => !ids.has(read.message.id)),
  );
}

/** The view that saw them read is closed: the conversation, read as it opens again, holds them. */
export function forgetReadByTheBot(key: string): void {
  if (readByTheBotIn(key).length === 0) return;
  changedReadByTheBot(key, NONE_READ);
}

/**
 * Every queue gone, as in a tab just opened. For tests that open the same conversation again and
 * mean a fresh start, since a queue now outlives the view that held it.
 */
export function forgetQueuedMessages(): void {
  queues.clear();
  readByTheBot.clear();
  read.clear();
  try {
    for (let index = sessionStore().length - 1; index >= 0; index -= 1) {
      const stored = sessionStore().key(index);
      if (stored?.startsWith(PREFIX)) sessionStore().removeItem(stored);
    }
  } catch {
    // No storage: nothing kept there.
  }
  for (const forKey of [...listeners.values()])
    for (const listener of [...forKey]) listener();
}
keptByThePage(forgetQueuedMessages);

/** Whether a view of this conversation is on screen, and so is the one to send its queue. */
export function queueShown(key: string): boolean {
  return (onScreen.get(key) ?? 0) > 0;
}
