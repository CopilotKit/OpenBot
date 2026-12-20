import type { Message } from "@ag-ui/core";
import type { AbstractAgent } from "@copilotkit/react-core/v2";
import { useCallback, useSyncExternalStore } from "react";

/**
 * A JOIN THAT DRAWS THE THREAD AGAIN FROM ITS REPLAY NEVER TAKES THE CONVERSATION OFF THE SCREEN.
 *
 * Some joins can't resume from what the agent holds and draw the conversation again from the start
 * of the replay (`resumesFromWhatItHas` in kept-agents.ts): a thread the store holds under other ids,
 * or a Bot whose events carry no numbering, as a Bot connected over plain AG-UI sends them. The agent
 * is emptied there and filled again event by event. Drawn as it went, the screen lost every row at
 * once and got them back over as long as the replay took, while the Bot was still working: the
 * message area went blank, the thinking line with it, and then it all "flashed back" (found in
 * dogfooding, 20 Dec 2026, on a turn that thought for minutes and was joined again by the quiet
 * watch).
 *
 * So what the screen showed stays on it, as it was, while the agent fills again, and what the agent
 * has that the screen did not comes after it. Once the agent has caught up with what the screen
 * showed, or the conversation is at rest, the screen draws the agent's messages alone. As a chat that
 * resumes a stream rebuilds only the response it was interrupted in, and nothing else leaves the
 * screen (ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams, read 20 Dec 2026). The same for every
 * Bot, built-in or connected: it is the agent the screen draws that is watched, not any engine.
 */

const held = new WeakMap<AbstractAgent, readonly Message[]>();
const listeners = new WeakMap<AbstractAgent, Set<() => void>>();

function tell(agent: AbstractAgent) {
  for (const listener of listeners.get(agent) ?? []) listener();
}

/**
 * The redraw is over: the screen draws the agent's messages alone. Also for the screen to call once
 * the conversation is at rest, its turn over, for a thread that really is shorter now than what the
 * screen held (rewritten while the person was away): the agent never gets back to every turn held.
 */
export function endRedraw(agent: AbstractAgent): void {
  if (!held.delete(agent)) return;
  tell(agent);
}

/**
 * The agent is about to be emptied and drawn again from its replay: what it shows now is held on
 * screen. A redraw already going keeps the picture it held first.
 */
export function redrawFrom(
  agent: AbstractAgent,
  messages: readonly Message[],
): void {
  if (held.has(agent) || messages.length === 0) return;
  held.set(agent, messages);
  tell(agent);
}

const turns = (messages: readonly Message[]) =>
  messages.filter((message) => message.role === "user").map(({ id }) => id);

/** How far a message is drawn: a message filling in from its replay is drawn less far than it was. */
const drawn = (message: Message | undefined) =>
  message ? JSON.stringify(message).length : -1;

/**
 * Whether the agent has caught up with what the screen held: back to every turn held, in the order
 * they were held, and the turn going on drawn at least as far as it was. Not by count: a replay can
 * put back the turn going on before the turns it came after, and drawn so, the person's message left
 * the end of the conversation for its top. And not at the person's message: the line saying what the
 * Bot is doing comes after it, and drawn without it the turn lost that line until the replay got to
 * it.
 */
function caughtUp(now: readonly Message[], heldMessages: readonly Message[]) {
  const want = turns(heldMessages);
  const have = turns(now);
  if (!want.every((id, at) => have[at] === id)) return false;
  const last = heldMessages.findLastIndex((message) => message.role === "user");
  const byId = new Map(now.map((message) => [message.id, message]));
  return heldMessages
    .slice(last + 1)
    .every((message) => drawn(byId.get(message.id)) >= drawn(message));
}

/**
 * Watches `agent` for the end of a redraw: its messages back to every turn held. Not the end of a
 * run the agent hears: a join ends one each time it lets the thread go, and a replay carries the end
 * of every run before. The turn being over is the screen's to say (`endRedraw`).
 */
export function watchRedraws(agent: AbstractAgent): () => void {
  const subscription = agent.subscribe({
    onMessagesChanged: ({ messages }) => {
      const now = held.get(agent);
      if (now && caughtUp(messages, now)) endRedraw(agent);
    },
  });
  return () => {
    subscription.unsubscribe();
    endRedraw(agent);
  };
}

/**
 * What the screen draws while a redraw goes on: what it held, each message as it held it until the
 * agent's copy, filling in again from the start, has got at least as far (and from then on as the
 * agent has it, so the turn going on keeps streaming in), then what the agent has that it did not
 * hold.
 */
export function overHeld(
  heldMessages: readonly Message[],
  now: readonly Message[],
): Message[] {
  const fresh = new Map(now.map((message) => [message.id, message]));
  const was = new Set(heldMessages.map((message) => message.id));
  return [
    ...heldMessages.map((message) => {
      const again = fresh.get(message.id);
      return again && drawn(again) >= drawn(message) ? again : message;
    }),
    ...now.filter((message) => !was.has(message.id)),
  ];
}

/** What the screen holds while `agent` is drawn again from its replay: null when it isn't. */
export function useRedrawHeld(agent: AbstractAgent): readonly Message[] | null {
  const subscribe = useCallback(
    (listener: () => void) => {
      const set = listeners.get(agent) ?? new Set();
      set.add(listener);
      listeners.set(agent, set);
      return () => set.delete(listener);
    },
    [agent],
  );
  return useSyncExternalStore(
    subscribe,
    () => held.get(agent) ?? null,
    () => null,
  );
}
