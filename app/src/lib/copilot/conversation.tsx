import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import { CarryOnGroup, type Resume } from "./carry-on-group";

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

/** The conversation's own id, for what its components record against it (an app's audit entry). */
const ConversationIdContext = createContext<string | undefined>(undefined);

export function ConversationProvider({
  ask,
  resume = null,
  id,
  children,
}: {
  /** The conversation's id, as the API names a conversation. */
  id?: string;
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
  children: ReactNode;
}) {
  // One for the life of the conversation, whatever `ask` is from render to render.
  const [carryOn] = useState(() => new CarryOnGroup());
  // Read when a card carries on, which is after this render; the latest is the one to use.
  carryOn.resume = resume;
  // Keep context identity stable across unrelated composer renders.
  const value = useMemo(() => (ask ? { ask, carryOn } : null), [ask, carryOn]);
  return (
    <ConversationIdContext.Provider value={id}>
      <ConversationContext.Provider value={value}>
        {children}
      </ConversationContext.Provider>
    </ConversationIdContext.Provider>
  );
}

/** The conversation this component is drawn in, if it is drawn in one. */
export function useConversation(): Conversation | null {
  return useContext(ConversationContext);
}

/** The id of the conversation this component is drawn in, when it is drawn in one. */
export function useConversationId(): string | undefined {
  return useContext(ConversationIdContext);
}
