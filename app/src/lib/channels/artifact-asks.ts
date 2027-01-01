import { useEffect, useRef, useSyncExternalStore } from "react";

/**
 * "MAKE THIS AN ARTIFACT" FROM OUTSIDE THE CONVERSATION'S TRANSCRIPT: the canvas in the side panel
 * (prototype `canvas()`'s after-list) asks the conversation on screen to send the person's ask, the
 * same press a drawn answer's own "Make this an artifact" is (`pressMakeArtifact` in
 * conversation-view.tsx). The ask goes to the Bot as the person's message, which any Bot answers with
 * the `artifact_create` it already holds, built-in or connected over AG-UI alike.
 *
 * The conversation that can send now registers itself (`useArtifactAsks`); none is registered while
 * its box is locked (read only, a Bot driving it), so the canvas offers nothing there.
 */

type Send = (ask: string) => void;

const senders = new Map<string, Send>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

/** Send `ask` in conversation `conversationId` as the person's message. False when it can't now. */
export function askForArtifact(conversationId: string, ask: string): boolean {
  const send = senders.get(conversationId);
  if (!send) return false;
  send(ask);
  return true;
}

/** The conversation's half: while `send` is given, asks for `conversationId` go to it. */
export function useArtifactAsks(
  conversationId: string | undefined,
  send: Send | null,
): void {
  const latest = useRef(send);
  latest.current = send;
  const sends = send !== null;
  useEffect(() => {
    if (conversationId === undefined || !sends) return;
    const own: Send = (ask) => latest.current?.(ask);
    senders.set(conversationId, own);
    changed();
    return () => {
      if (senders.get(conversationId) === own) senders.delete(conversationId);
      changed();
    };
  }, [conversationId, sends]);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Whether conversation `conversationId` can send an ask now: what offers "Make this an artifact". */
export function useTakesArtifactAsks(conversationId: string): boolean {
  return useSyncExternalStore(
    subscribe,
    () => senders.has(conversationId),
    () => false,
  );
}

/** The ask for the canvas's answer: by its heading when it has one, as a drawn answer's is. */
export function canvasArtifactAsk(title: string | undefined): string {
  return title
    ? `Make “${title}” an artifact.`
    : "Make what you drew in the canvas an artifact.";
}
