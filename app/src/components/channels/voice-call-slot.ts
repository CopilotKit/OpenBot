import {
  createContext,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { VoiceSession } from "@/lib/voice/session";

/**
 * WHERE A CONVERSATION'S CALL MEETS ITS HEAD, in the new design. The design puts Call in the
 * conversation's head and never in the message box's Send ("Call never replaces Send"), and the live
 * call's controls take Call's place there (prototype `#startCall`, `#voicePanel`). The call itself
 * stays with the chat that runs it (`useVoiceCall` in channel-chat.tsx, which needs the chat's
 * agent); the chat publishes what the head needs here, and the head draws it.
 *
 * A small store rather than state: the chat writes it when the call's facts change, and only the head
 * reads it, so a change never redraws the conversation's screen around it. The call's own state (its
 * clock, who is speaking) is read from its session directly.
 */

/** What the message box knows of the call. */
export type ComposerCall = {
  active: boolean;
  supported: boolean;
  onStart(): void;
  /** The conversation's head carries Call: Send stays Send, and the box offers no Call of its own. */
  inHeader?: boolean;
  /** Dictation started or ended, for the head's Call. */
  onDictating?: (on: boolean) => void;
};

/** What the head needs of the call, as the chat publishes it. */
export type HeaderCall = {
  session: VoiceSession;
  /** Whether this browser can call (a microphone, a secure connection). */
  supported: boolean;
  /** Start the call, or show the one on. */
  open: () => void;
  /** The Bot called, for the call's words, and its orb. */
  name: string;
  seed: string | null;
  finish: string | null | undefined;
  /** The Bot is working on something, said while the call waits. */
  taskRunning: boolean;
};

export type CallSlotState = {
  /** The chat's call, or null while no chat with a call is on screen. */
  call: HeaderCall | null;
  /** Dictation is on in the message box: no call until it finishes. */
  dictating: boolean;
};

export type CallSlot = {
  get: () => CallSlotState;
  publish: (call: HeaderCall | null) => void;
  dictating: (on: boolean) => void;
  subscribe: (listener: () => void) => () => void;
};

const EMPTY: CallSlotState = { call: null, dictating: false };

export function createCallSlot(): CallSlot {
  let current = EMPTY;
  const listeners = new Set<() => void>();
  const change = (next: CallSlotState) => {
    current = next;
    for (const listener of listeners) listener();
  };
  return {
    get: () => current,
    publish: (call) => {
      if (call === null && current.call === null) return;
      change({ ...current, call });
    },
    dictating: (on) => {
      if (current.dictating !== on) change({ ...current, dictating: on });
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

/** Provided by a conversation's screen that draws Call in its head; null everywhere else. */
export const VoiceCallSlot = createContext<CallSlot | null>(null);

/** One slot for the life of the screen. */
export function useNewCallSlot(): CallSlot {
  const [slot] = useState(createCallSlot);
  return slot;
}

const noSlot = () => () => {};
const empty = () => EMPTY;

/**
 * Start the chat's call once it is published, when `asked` (a new subthread's Call, `?call`): once,
 * and only where this browser can call. Nothing happens where calls are off, as Call isn't drawn.
 */
export function useStartCallWhenAsked(slot: CallSlot | null, asked: boolean) {
  const [wanted, setWanted] = useState(asked);
  const { call } = useCallSlot(slot);
  useEffect(() => {
    if (!wanted || !call) return;
    setWanted(false);
    if (call.supported) call.open();
  }, [wanted, call]);
}

/**
 * THE ONE RULE FOR WHETHER A HEAD HAS CALL: the chat's call, published while the server offers calls
 * (`useVoiceCall`'s `available`, the deployment's `voice`), withdrawn when it doesn't and when the chat
 * leaves. A server with no voice provider set up (VOICE_PROVIDER, VOICE_MODEL, VOICE_API_KEY) offers
 * none, so no head draws Call there: text messaging is the whole conversation, as the design asks of
 * an "unsupported deployment". Every head that draws Call reads it from here.
 */
export function usePublishCall(
  slot: CallSlot | null,
  call: {
    available: boolean;
    session: VoiceSession;
    supported: boolean;
    open: () => void;
  },
  bot: Pick<HeaderCall, "name" | "seed" | "finish" | "taskRunning">,
): void {
  const open = useRef(call.open);
  open.current = call.open;
  const { available, session, supported } = call;
  const { name, seed, finish, taskRunning } = bot;
  useEffect(() => {
    if (!slot) return;
    slot.publish(
      available
        ? {
            session,
            supported,
            open: () => open.current(),
            name,
            seed,
            finish,
            taskRunning,
          }
        : null,
    );
  }, [slot, available, session, supported, name, seed, finish, taskRunning]);
  useEffect(() => () => slot?.publish(null), [slot]);
}

/** What the chat published, or nothing. */
export function useCallSlot(slot: CallSlot | null): CallSlotState {
  return useSyncExternalStore(
    slot?.subscribe ?? noSlot,
    slot?.get ?? empty,
    empty,
  );
}
