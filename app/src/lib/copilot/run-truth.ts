/**
 * WHAT THE SERVER SAYS OF A CONVERSATION'S RUN, HEARD OUTSIDE THE RUN'S OWN EVENTS.
 *
 * A run's events reach the page by a service that can stall without closing anything, so the page's
 * idea of the run can fall behind the server's. FOUND ON CANDIDATE 4, 12 DEC 2026: the service
 * stalled for five minutes, the server failed the runs it could not deliver, and the page went on
 * showing "Thinking". A message typed meanwhile was answered 409 "The Bot isn't working on anything
 * here", and the page let the answer go and kept the message "Queued" behind a turn that was over.
 *
 * Any request the server answers about the run is an answer about the run. Two are passed on here,
 * by conversation, to whatever watches that conversation's run (`watchQuietRun`):
 * - `serverSaysNoRun`: the server said no run of the person's is going, where the page had one going.
 *   The watch asks the server at once, as it does when its socket is found gone, and a run that is
 *   over ends the turn then, not a quiet period later.
 * - `runUnheard`: the server says a run is going, nothing of it has reached this page, and the socket
 *   it comes down has gone (`quiet-run.ts`; a quiet run on a healthy socket is a Bot thinking). The live
 *   line says "Reconnecting…" (`useRunUnheard`), the line Claude Code shows while it gets a call
 *   through again (`reconnecting.ts`), while the page joins the run again to resume its stream, as
 *   the AI SDK resumes a stalled one (ai-sdk.dev/docs/ai-sdk-ui/chatbot-resume-streams, read 12 Dec
 *   2026), until anything of the run arrives or the turn ends.
 */

import type { AbstractAgent } from "@copilotkit/react-core/v2";
import { useEffect, useState } from "react";
import { realtimeSocketOf } from "./realtime-trouble";
import type { Retrying } from "./reconnecting";

type Listener = () => void;

/** How often a page saying "Reconnecting…" looks for its stream's new socket open. */
const RECONNECTED_POLL_MS = 250;

const noRun = new Map<string, Set<Listener>>();
const unheard = new Map<string, Set<Listener>>();

function listen(
  table: Map<string, Set<Listener>>,
  conversationId: string,
  listener: Listener,
): () => void {
  const set = table.get(conversationId) ?? new Set<Listener>();
  set.add(listener);
  table.set(conversationId, set);
  return () => {
    set.delete(listener);
    if (set.size === 0 && table.get(conversationId) === set)
      table.delete(conversationId);
  };
}

function tell(table: Map<string, Set<Listener>>, conversationId: string) {
  for (const listener of [...(table.get(conversationId) ?? [])]) listener();
}

/** The server said no run of the person's is going in this conversation. */
export function serverSaysNoRun(conversationId: string): void {
  tell(noRun, conversationId);
}

/** Called each time the server says no run is going in this conversation. Returns how to stop. */
export function onServerSaysNoRun(
  conversationId: string,
  listener: Listener,
): () => void {
  return listen(noRun, conversationId, listener);
}

/** The server says a run is going in this conversation, and nothing of it has reached this page. */
export function runUnheard(conversationId: string): void {
  tell(unheard, conversationId);
}

/** Called each time a run going in this conversation is found unheard here. Returns how to stop. */
export function onRunUnheard(
  conversationId: string,
  listener: Listener,
): () => void {
  return listen(unheard, conversationId, listener);
}

/**
 * The wait to say on the live line while the server says this conversation's run is going and
 * nothing of it reaches the page: a wait with no countdown, said "Reconnecting…" as the Bot's own
 * retries are (`retryingLine`). From the moment it is found unheard until anything of a run arrives
 * on `agent`, or the conversation stops working (`working`). Null otherwise.
 */
export function useRunUnheard(
  conversationId: string,
  agent: Pick<AbstractAgent, "subscribe">,
  working: boolean,
): Retrying | null {
  const [since, setSince] = useState<Retrying | null>(null);
  useEffect(
    () =>
      onRunUnheard(conversationId, () =>
        setSince((shown) => shown ?? { receivedAt: Date.now() }),
      ),
    [conversationId],
  );
  useEffect(() => {
    // Not a join starting again, which brings nothing while the service is stalled: only an event.
    const hearing = agent.subscribe({ onEvent: () => setSince(null) });
    return () => hearing.unsubscribe();
  }, [agent]);
  /*
   * OR A SOCKET OF ITS OWN, OPEN: reconnected. The stream is back, and a Bot thinking on it says
   * "Thinking", not "Reconnecting…", until its next event. Replayed events the page already has are
   * passed over (`kept-agents.ts`), so a rejoin that brings only those would leave the line on
   * "Reconnecting…" over a stream that is back.
   */
  useEffect(() => {
    if (since === null) return;
    const dropped = realtimeSocketOf(agent);
    // exact-wait: reads this page's own socket object in memory, never the server
    const look = setInterval(() => {
      const now = realtimeSocketOf(agent);
      if (now && now !== dropped && now.isConnected()) setSince(null);
    }, RECONNECTED_POLL_MS);
    return () => clearInterval(look);
  }, [since, agent]);
  useEffect(() => {
    if (!working) setSince(null);
  }, [working]);
  return working ? since : null;
}
