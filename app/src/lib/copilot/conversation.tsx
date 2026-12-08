import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import { isHandoffConversation } from "@/lib/onboarding/starter-launch";
import { CarryOnGroup } from "./carry-on-group";

/**
 * Lets transcript-rendered components add a user turn back into the containing conversation.
 */

type Conversation = {
  /** Submit a user turn from a transcript-rendered component. */
  ask: (text: string) => void;
  /** The app cards that carry this conversation's task on together. See `carry-on-group.ts`. */
  carryOn: CarryOnGroup;
  isHandoff: boolean;
};

const ConversationContext = createContext<Conversation | null>(null);

export function ConversationProvider({
  ask,
  channelId,
  children,
}: {
  /**
   * Null while the conversation can't take a turn from what it draws: its components are then drawn
   * as they are outside a conversation, with nothing in them that adds a turn or carries one on.
   */
  ask: ((text: string) => void) | null;
  channelId?: string;
  children: ReactNode;
}) {
  // One for the life of the conversation, whatever `ask` is from render to render.
  const [carryOn] = useState(() => new CarryOnGroup());
  const isHandoff = isHandoffConversation(channelId);
  // Keep context identity stable across unrelated composer renders.
  const value = useMemo(
    () => (ask ? { ask, carryOn, isHandoff } : null),
    [ask, carryOn, isHandoff],
  );
  return (
    <ConversationContext.Provider value={value}>
      {children}
    </ConversationContext.Provider>
  );
}

/** The conversation this component is drawn in, if it is drawn in one. */
export function useConversation(): Conversation | null {
  return useContext(ConversationContext);
}
