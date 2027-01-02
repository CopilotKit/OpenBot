import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * STOP IS REACHABLE FROM EVERY SCREEN THAT COVERS THE MESSAGE BOX WHILE A RUN IS LIVE, as the web app keeps it
 * (app/src/lib/computers/live-stop.ts). The Bot's computer opens over the conversation, and the person watching it
 * had Take control and no way to stop the run without going back first. OpenAI's agent lets a person "interrupt,
 * take over the browser, or stop tasks at any point" (openai.com/index/introducing-chatgpt-agent, 17 July 2025).
 *
 * ONE STOP. The conversation says here, while its run is live, the Stop its own message box offers (`stop` in
 * app/conversation.tsx, which goes to `stopConversationRun`, the server's one person's Stop), and the computer screen
 * pushed over it presses that same Stop. Once the run is over the conversation says so, and Stop goes.
 */

/** A conversation's Stop while a run in it is live: the Bot whose computer it works on, and the box's own Stop. */
export type LiveStop = {
  botId: string;
  stop: () => void;
  /** The runs asked to stop are ending: Stop waits. */
  stopping: boolean;
};

const live = new Map<string, LiveStop>();
const listeners = new Set<() => void>();
let version = 0;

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
    if (
      had &&
      had.botId === stop.botId &&
      had.stop === stop.stop &&
      had.stopping === stop.stopping
    )
      return;
    live.set(conversationId, stop);
  }
  version += 1;
  for (const listener of listeners) listener();
}

/**
 * The Stop for the computer screen of `botId`: the one conversation under it whose run works on that computer. Two
 * live conversations on one computer and no way to tell which: none, rather than stopping the wrong one.
 */
export function useLiveStop(botId: string): LiveStop | null {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => version,
  );
  const onThisComputer = [...live.values()].filter(
    (entry) => entry.botId === botId,
  );
  return onThisComputer.length === 1 ? (onThisComputer[0] ?? null) : null;
}

/** For the conversation: says its Stop while it offers one, for its Bot, and takes it back once it doesn't. */
export function useSayLiveStop(
  conversationId: string | undefined,
  botId: string | undefined,
  offered: { stopping: boolean } | null,
  stop: () => void,
) {
  const latest = useRef(stop);
  latest.current = stop;
  const stable = useRef(() => latest.current());
  const on = offered !== null;
  const stopping = offered?.stopping === true;
  useEffect(() => {
    if (!on || !conversationId || !botId) return;
    sayLiveStop(conversationId, { botId, stop: stable.current, stopping });
  }, [conversationId, botId, on, stopping]);
  useEffect(() => {
    if (!on || !conversationId || !botId) return;
    return () => sayLiveStop(conversationId, null);
  }, [conversationId, botId, on]);
}
