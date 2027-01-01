import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import { type WorkDock, WorkDockProvider } from "@/lib/requests/drawn-once";
import { CarryOnGroup, type Resume } from "./carry-on-group";
import { LeftSaidUnderTurn } from "./left-said-under-turn";

/**
 * Lets transcript-rendered components add a user turn back into the containing conversation.
 */

type Conversation = {
  /** Submit a user turn from a transcript-rendered component. */
  ask: (text: string) => void;
  /** The app cards that carry this conversation's task on together. See `carry-on-group.ts`. */
  carryOn: CarryOnGroup;
};

const ConversationContext = createContext<Conversation | null>(null);

/** The id of the conversation a component is drawn in (its channel's, not its thread's). */
const ConversationIdContext = createContext<string | null>(null);

export function ConversationProvider({
  ask,
  resume = null,
  leftSaidUnderTurn = null,
  workDock = null,
  conversationId = null,
  children,
}: {
  /**
   * The conversation's id, as the API names it (its channel's): what a card reads the requests it
   * raised by (`WhichJobCard`). Null where it isn't known.
   */
  conversationId?: string | null;
  /**
   * Null while the conversation can't take a turn from what it draws: its components are then drawn
   * as they are outside a conversation, with nothing in them that adds a turn or carries one on.
   */
  ask: ((text: string) => void) | null;
  /**
   * The server carrying the Bot on once the apps its cards asked for are ready, with nothing sent in
   * the person's name (`Resume`). Absent, the cards carry on with a message, as before.
   */
  resume?: Resume | null;
  /** The call whose `left` sentence the turn's own notice says (left-said-under-turn.ts). */
  leftSaidUnderTurn?: string | null;
  /**
   * The conversation's decision dock, while it is in charge: what it waits on draws there only, and
   * a work item's menu reaches it (`drawn-once.ts`). Null where there is none.
   */
  workDock?: WorkDock | null;
  children: ReactNode;
}) {
  // One for the life of the conversation, whatever `ask` is from render to render.
  const [carryOn] = useState(() => new CarryOnGroup());
  // Read when a card carries on, which is after this render; the latest is the one to use.
  carryOn.resume = resume;
  // Keep context identity stable across unrelated composer renders.
  const value = useMemo(() => (ask ? { ask, carryOn } : null), [ask, carryOn]);
  return (
    <ConversationContext.Provider value={value}>
      <ConversationIdContext.Provider value={conversationId}>
        <LeftSaidUnderTurn.Provider value={leftSaidUnderTurn}>
          <WorkDockProvider value={workDock}>{children}</WorkDockProvider>
        </LeftSaidUnderTurn.Provider>
      </ConversationIdContext.Provider>
    </ConversationContext.Provider>
  );
}

/** The conversation this component is drawn in, if it is drawn in one. */
export function useConversation(): Conversation | null {
  return useContext(ConversationContext);
}

/** The id of the conversation this component is drawn in, or null where it isn't known. */
export function useConversationId(): string | null {
  return useContext(ConversationIdContext);
}
