import { localStore } from "@openbot/shared/browser-storage";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  createConversationThread,
  getConversationThread,
} from "@/lib/api/generated/conversations/conversations";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { newId } from "../new-id";

/**
 * The thread the direct Bot chat talks in.
 *
 * Two things it has to be. Minted by this deployment, so the conversation says where it came from
 * in a project that may hold more than one. And the same one tomorrow, because a chat that takes a
 * new thread on every load has no history to come back to.
 *
 * Kept per Bot: the chat is bound to one Bot at a time, and two Bots sharing a thread would read
 * each other's conversation.
 *
 * "Tomorrow" is a promise this module cannot keep on its own, though. The id survives in
 * `localStorage` forever, but Intelligence is free to forget the thread behind it — expiry,
 * environment reset, a wiped dev database. Remembering an id nobody upstream recognises does not
 * fail loudly: every send just opens a new, empty thread under the old id, and the chat answers as
 * if nothing had ever been said, with no error on screen to explain why. So before this hook hands
 * out a remembered id, it asks Intelligence whether that id still means something, and only keeps
 * pretending the history is there when the answer says it is.
 *
 * OPENING THE CHAT WRITES NOTHING. With no thread remembered (or the remembered one gone) the chat
 * opens empty and ready, and the thread is named as the first message goes, before it is sent
 * (`ensureThread`), as ChatGPT and Claude make a conversation when its first message is sent rather
 * than when a new chat opens. A thread minted as the page opened was a write nobody asked for, made
 * again on every visit to a Bot nobody then spoke to.
 */

const KEY = "openbot.bot-thread";

/** The one place the storage key is built, so the getter and the setter can never drift apart. */
export function botThreadKey(agentId: string): string {
  return `${KEY}.${agentId}`;
}

function remembered(agentId: string): string | null {
  try {
    return localStore().getItem(botThreadKey(agentId));
  } catch {
    // Storage can be unavailable or full. A thread for this visit is better than no chat at all.
    return null;
  }
}

function remember(agentId: string, threadId: string): void {
  try {
    localStore().setItem(botThreadKey(agentId), threadId);
  } catch {
    // As above: the conversation still works, it just will not be here next time.
  }
}

/** Forgets the Bot's thread, so the next visit opens a new conversation. */
function forget(agentId: string): void {
  try {
    localStore().removeItem(botThreadKey(agentId));
  } catch {
    // As above: at worst the next visit asks about a thread that is gone, and opens empty.
  }
}

/** A thread's id, and the id live updates about it carry when the server said one. */
type Minted = { threadId: string; liveThreadId: string | undefined };

async function mint(): Promise<Minted | null> {
  try {
    const made = await createConversationThread(organizationId(), {
      "Idempotency-Key": idempotencyKey(),
    });
    return typeof made.threadId === "string"
      ? { threadId: made.threadId, liveThreadId: liveIdOf(made) }
      : null;
  } catch {
    return null;
  }
}

/** The id live updates carry for a thread, when the answer about it names one. */
function liveIdOf(answer: { liveThreadId?: unknown }): string | undefined {
  return typeof answer.liveThreadId === "string" && answer.liveThreadId
    ? answer.liveThreadId
    : undefined;
}

/**
 * Whether Intelligence still has a remembered thread, and whether the question could even be put
 * to it. Those are separate facts: a 404 on this route means no reader is configured on this
 * deployment at all, which says nothing about the thread and must not be read as bad news, while a
 * 400 or a 502 (or the request simply throwing) means the question was asked and failed to get a
 * clean answer.
 */
async function checkKnown(threadId: string): Promise<{
  known: boolean | undefined;
  unavailable: boolean;
  liveThreadId?: string;
  /** What the check failed with, when it threw: a hold (a 503 that says when) is drawn calmly. */
  failed?: unknown;
}> {
  try {
    const status = await getConversationThread(organizationId(), threadId);
    if (typeof status.known !== "boolean") {
      // An answer that does not carry the shape this hook asked for is not an answer either.
      return { known: undefined, unavailable: true };
    }
    return {
      known: status.known,
      unavailable: false,
      liveThreadId: liveIdOf(status),
    };
  } catch (error) {
    // Not found is this deployment having no way to check, which is what an unconfigured reader
    // looks like. Behave exactly as this hook did before the check existed: nothing was learned,
    // nothing changes.
    if (error instanceof ClientError && error.status === 404)
      return { known: undefined, unavailable: false };
    // A 400 means the remembered id was not even a plausible thread id; a 502 means the check
    // itself failed to reach Intelligence. Either way there is no clean answer, and the safer
    // read is "unknown" rather than "gone" — see threadToUse for why.
    return { known: undefined, unavailable: true, failed: error };
  }
}

/**
 * Whether to keep the remembered thread id or start over, given what the check above learned.
 *
 * The two ways of not keeping it are not the same mistake. `known: false` is Intelligence saying,
 * plainly, that it has never heard of this id — replacing it loses nothing, because there was
 * never anything there to lose, and keeping it would only mean sending every message into a thread
 * that quietly reopens empty. `known: undefined` is the opposite kind of ignorance: the check
 * failed to get an answer at all, and discarding somebody's conversation on the strength of a
 * network blip is the worse mistake of the two. So only a provable "no" moves this to `"fresh"`;
 * an inconclusive check keeps what was remembered. No remembered id to keep is its own case: with
 * nothing to protect, there is nothing the check could have told us that would change the outcome.
 */
export function threadToUse(input: {
  remembered: string | null;
  known: boolean | undefined;
}): "remembered" | "fresh" {
  if (input.remembered === null) return "fresh";
  return input.known === false ? "fresh" : "remembered";
}

export type BotThread = {
  /**
   * Whether the chat can be drawn: false only while a remembered thread is being checked, since
   * drawing it then could show a conversation that turns out to be gone.
   */
  resolved: boolean;
  /**
   * The thread the conversation is in. `undefined` once resolved means a new conversation nothing
   * has been said in yet: the chat is drawn empty, and `ensureThread` names its thread as the first
   * message goes.
   */
  threadId: string | undefined;
  /**
   * Which conversation this is, changed when the person starts a new one: the page keys the chat on
   * it, so the new conversation is drawn afresh, while naming the thread on the first send keeps the
   * chat (and the message going out) as it is.
   */
  conversation: number;
  /**
   * The id live updates about this thread carry, when the server has said what it is. It is the
   * thread's own id in the organization `default`. Unknown, the chat listens for its own id, as
   * it always has (lib/copilot/live-thread-updates.ts).
   */
  liveThreadId: string | undefined;
  /**
   * `"unavailable"` means the check that guards a remembered thread failed to get a clean answer,
   * so this render is going ahead on a thread id that history may or may not still exist for and
   * nobody can currently say which. `"ready"` covers every case where that question was either
   * answered or never needed asking.
   */
  history: "ready" | "unavailable";
  /**
   * What the check failed with, while `history` is `"unavailable"` because it threw. OpenBot holding
   * off (moving the organization, its database briefly out of reach) is said calmly from it, not as
   * a failure (lib/load-failure.tsx).
   */
  historyError?: unknown;
  /**
   * Starts a new, empty conversation, independent of whatever was remembered. Nothing is made: like
   * opening the chat, its thread is named when its first message is sent.
   */
  startNew: () => void;
  /**
   * Names this conversation's thread, as its first message goes: mints one (once, however many sends
   * race to it), remembers it for this Bot and hands it out as `threadId`. Nothing when the
   * conversation already has one. Called from the send, never as the page opens.
   */
  ensureThread: () => void;
};

/**
 * The thread the direct Bot chat talks in, resolved once per `agentId` and re-verified on every
 * mount rather than trusted forever — see the module doc for why a remembered id can go stale.
 */
export function useBotThread(agentId: string): BotThread {
  const [threadId, setThreadId] = useState<string | undefined>(undefined);
  const [liveThreadId, setLiveThreadId] = useState<string | undefined>(
    undefined,
  );
  const [history, setHistory] = useState<"ready" | "unavailable">("ready");
  const [historyError, setHistoryError] = useState<unknown>(undefined);
  const [resolved, setResolved] = useState(false);
  const [conversation, setConversation] = useState(0);
  // Mirrors the effect's own `current` flag so `ensureThread` — which runs from the send, not from
  // the effect — can tell whether it is still safe to touch state: the agent may have changed or the
  // component may have unmounted while its mint was in flight.
  const mountedRef = useRef(true);
  // One mint per conversation, however many sends race to name its thread.
  const mintingRef = useRef(false);
  // The thread as the send sees it, without waiting for a render.
  const threadRef = useRef<string | undefined>(undefined);
  // Counts the conversations `startNew` began, so a mint for one left behind is not adopted.
  const conversationRef = useRef(0);
  // Set once `startNew` has taken over, so the mount-time check that is still in flight does not
  // then put back the remembered thread the person just left.
  const startedNewRef = useRef(false);

  useEffect(() => {
    let current = true;
    mountedRef.current = true;
    // A new agent resolves from scratch, so any earlier `startNew` no longer speaks for this one.
    startedNewRef.current = false;
    conversationRef.current += 1;
    mintingRef.current = false;
    threadRef.current = undefined;
    setResolved(false);
    setThreadId(undefined);
    setLiveThreadId(undefined);
    setHistory("ready");
    setHistoryError(undefined);

    const existing = remembered(agentId);
    if (!existing) {
      // Nothing remembered: a new conversation, empty and ready. Its thread is named as its first
      // message goes (`ensureThread`), never as the page opens.
      setResolved(true);
    } else {
      void checkKnown(existing).then((outcome) => {
        // `startedNewRef` as well as `current`: the agent may have changed (which `current` catches),
        // or the person may have pressed New conversation while this check was in flight, and a
        // check about the thread they just left must not put it back.
        if (!current || startedNewRef.current) return;
        const decision = threadToUse({
          remembered: existing,
          known: outcome.known,
        });
        if (decision === "remembered") {
          threadRef.current = existing;
          setLiveThreadId(outcome.liveThreadId);
          setThreadId(existing);
          setHistory(outcome.unavailable ? "unavailable" : "ready");
          setHistoryError(outcome.failed);
        } else {
          // Intelligence has never heard of it: a new conversation, named on its first send.
          forget(agentId);
        }
        setResolved(true);
      });
    }

    return () => {
      current = false;
      mountedRef.current = false;
    };
  }, [agentId]);

  /*
   * New conversation opens an empty one and makes nothing, as New chat does in ChatGPT and Claude:
   * its thread is named on its first send, like a chat opened with nothing remembered. Forgotten
   * here, so a reload before that send opens the new conversation too, not the one just left.
   */
  const startNew = useCallback(() => {
    // The check of the thread just left, still in flight, must not put it back.
    startedNewRef.current = true;
    // A mint already in flight was for the conversation just left (`ensureThread` checks this).
    conversationRef.current += 1;
    mintingRef.current = false;
    threadRef.current = undefined;
    forget(agentId);
    setConversation(conversationRef.current);
    setLiveThreadId(undefined);
    setThreadId(undefined);
    setResolved(true);
    setHistory("ready");
    setHistoryError(undefined);
  }, [agentId]);

  const ensureThread = useCallback(() => {
    if (threadRef.current !== undefined || mintingRef.current) return;
    mintingRef.current = true;
    const forConversation = conversationRef.current;
    void mint().then((minted) => {
      // Gone, or the person started another conversation while this was minted: not theirs now.
      if (!mountedRef.current || conversationRef.current !== forConversation)
        return;
      mintingRef.current = false;
      // Falling back to one made here keeps the send working when the deployment cannot be asked;
      // it is simply a thread nothing can later attribute, and so not one to come back to.
      const next = minted?.threadId ?? newId();
      if (minted) remember(agentId, minted.threadId);
      threadRef.current = next;
      // Together with the thread, so the chat never listens for one thread under another's id.
      setLiveThreadId(minted?.liveThreadId);
      setThreadId(next);
    });
  }, [agentId]);

  return {
    resolved,
    threadId,
    conversation,
    liveThreadId,
    history,
    historyError,
    startNew,
    ensureThread,
  };
}
