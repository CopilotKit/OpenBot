import { useEffect, useRef, useSyncExternalStore } from "react";
import { keptByThePage } from "@/lib/page-memory";

/**
 * STOP IS REACHABLE FROM EVERY SURFACE THAT COVERS THE MESSAGE BOX WHILE A RUN IS LIVE.
 *
 * FOUND ON 1.5: on a phone the Computer panel fills the screen, and the full-size screen covers the page at any width,
 * so a person watching the Bot's computer saw "In use" and Take control, and no way to stop the run without closing
 * what they were watching first. OpenAI's agent lets a person "interrupt, take over the browser, or stop tasks at any
 * point" (openai.com/index/introducing-chatgpt-agent, 17 July 2025); Manus keeps the person able to "stop, edit, or
 * redirect your task at any time" while they can take over its computer (help.manus.im, article 11711218); Claude
 * Code's Esc interrupts at any prompt.
 *
 * ONE STOP. The conversation says here, while a run is live, the Stop its own message box offers (`stopTask` in
 * channel-chat.tsx), and the surfaces over it press that same Stop: it goes the one way every Stop goes, to the
 * server's person's Stop, for a built-in Bot and a Bot connected over plain AG-UI alike. Nothing here stops anything
 * by itself. Once the run is over the conversation says so, and Stop goes from every surface at once.
 */

/** A conversation's Stop while a run in it is live: the Bot whose computer it works on, and the box's own Stop. */
export type LiveStop = { botId: string; stop: () => void };

/** Live Stops by conversation. */
const live = new Map<string, LiveStop>();
const listeners = new Set<() => void>();
/** Changes whenever `live` does, so a surface reads a new answer only then. */
let version = 0;

function told() {
  version += 1;
  for (const listener of listeners) listener();
}

// Ids and the box's own Stop, no words; a page forgotten (a sign-out, a test's page) offers no Stop it had.
keptByThePage(() => {
  if (live.size === 0) return;
  live.clear();
  told();
});

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Says a conversation's run is live, with its Stop, or (null) that it is not. */
export function sayLiveStop(conversationId: string, stop: LiveStop | null) {
  const had = live.get(conversationId);
  if (stop === null) {
    if (!had) return;
    live.delete(conversationId);
  } else {
    if (had && had.botId === stop.botId && had.stop === stop.stop) return;
    live.set(conversationId, stop);
  }
  told();
}

/**
 * The Stop for a surface showing `botId`'s computer: the conversation it was opened from where that is known and live,
 * else the one conversation on the page whose run works on this computer. Two live conversations on one computer and
 * no way to tell which: none, rather than stopping the wrong one.
 */
export function liveStopFor(
  botId: string,
  conversationId?: string | null,
): (() => void) | null {
  if (conversationId) {
    const named = live.get(conversationId);
    if (named?.botId === botId) return named.stop;
  }
  const onThisComputer = [...live.values()].filter(
    (entry) => entry.botId === botId,
  );
  return onThisComputer.length === 1 ? (onThisComputer[0]?.stop ?? null) : null;
}

/** {@link liveStopFor}, drawn again whenever a conversation's run starts or ends. */
export function useLiveStop(
  botId: string | undefined,
  conversationId?: string | null,
): (() => void) | null {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  return botId ? liveStopFor(botId, conversationId) : null;
}

/**
 * For the conversation: says its Stop while `stoppable` (what draws the box's own Stop), for the Bot whose computer
 * its run works on. Taken back when the run is over, the Bot changes or the conversation leaves the page.
 */
export function useSayLiveStop(
  conversationId: string,
  botId: string | undefined,
  stoppable: boolean,
  stop: () => void,
) {
  const latest = useRef(stop);
  latest.current = stop;
  // One function for the conversation's life: the box's Stop as of the last draw.
  const stable = useRef(() => latest.current());
  useEffect(() => {
    if (!stoppable || !botId) return;
    sayLiveStop(conversationId, { botId, stop: stable.current });
    return () => sayLiveStop(conversationId, null);
  }, [conversationId, botId, stoppable]);
}
