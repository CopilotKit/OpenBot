import type { Attachment } from "@copilotkit/react-core/v2";
import { createContext, useContext } from "react";

/**
 * Sends words in this conversation as the person, exactly as typed ones are: at once while it is
 * free, queued while a turn is going (`ConversationView`). For a card drawn in the transcript that
 * offers to send something for the person.
 *
 * Answers the press for the words, or undefined while they are already being sent or waiting to be,
 * so two presses never send twice. Null outside a conversation, and where nothing can be sent.
 */
export type SendAsPerson = (
  text: string,
  resend?: Resend,
) => (() => void) | undefined;

/** A message sent again as itself rather than as new words, and what of it to put back if that fails. */
export type Resend = {
  attachments: Attachment[];
  send: () => Promise<unknown>;
};

export const SendAsPersonContext = createContext<SendAsPerson | null>(null);

export function useSendAsPerson(): SendAsPerson | null {
  return useContext(SendAsPersonContext);
}
