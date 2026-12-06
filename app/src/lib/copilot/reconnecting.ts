import { type AbstractAgent, EventType } from "@copilotkit/react-core/v2";
import { useEffect, useState } from "react";

/**
 * Whether the Bot is waiting to try a dropped model call again, as its run says it is.
 *
 * A model connection that drops mid-turn is tried again by the Bot itself, with a wait between
 * tries, and the turn carries on. While it waits, the run says so in plain AG-UI, so any Bot can,
 * built in or connected (api/asyncapi.yaml, `AgUiEvent`):
 *
 * - `CUSTOM` named `openbot.reconnecting`, `{ attempt, attempts, retryInMs }`, once per wait;
 * - `CUSTOM` named `openbot.reconnected`, `{}`, when the call it tried again starts answering.
 *
 * The wait also ends on anything else the run says: words, a tool call, reasoning, a step, its end.
 * Each of those means the Bot is past the wait, whether or not `openbot.reconnected` came first.
 * And it ends with the run, however the run ends, so a turn that stops never leaves it standing.
 *
 * Only the person's live line reads this (`ChatTranscript`'s `reconnecting`). If the Bot runs out
 * of tries, the run ends with its error and the turn's usual notice says so, Carry on and all.
 */
export const RECONNECTING_EVENT = "openbot.reconnecting";
export const RECONNECTED_EVENT = "openbot.reconnected";

/** A CUSTOM event's name, when it has one. */
function customName(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const { type, name } = event as { type?: unknown; name?: unknown };
  if (type !== EventType.CUSTOM) return null;
  return typeof name === "string" ? name : "";
}

/**
 * Tells `setReconnecting` when one agent's run starts and stops waiting to reconnect. Returns the
 * function that stops watching, which also says it is no longer waiting.
 */
export function watchReconnecting(
  agent: Pick<AbstractAgent, "subscribe">,
  setReconnecting: (reconnecting: boolean) => void,
): () => void {
  // Only a change is passed on: a reply streams many events a second, and each would set it again.
  let waiting = false;
  const set = (next: boolean) => {
    if (next === waiting) return;
    waiting = next;
    setReconnecting(next);
  };
  const subscription = agent.subscribe({
    onRunInitialized: () => set(false),
    onEvent: ({ event }) => {
      const name = customName(event);
      if (name === null) set(false);
      else if (name === RECONNECTING_EVENT) set(true);
      else if (name === RECONNECTED_EVENT) set(false);
      // Any other CUSTOM event is about something else, and changes nothing here.
    },
    onRunFinalized: () => set(false),
    onRunFailed: () => set(false),
  });
  return () => {
    subscription.unsubscribe();
    set(false);
  };
}

/** Whether this agent's run is waiting to reconnect to its model now. See `watchReconnecting`. */
export function useReconnecting(
  agent: Pick<AbstractAgent, "subscribe">,
): boolean {
  const [reconnecting, setReconnecting] = useState(false);
  useEffect(() => watchReconnecting(agent, setReconnecting), [agent]);
  return reconnecting;
}
