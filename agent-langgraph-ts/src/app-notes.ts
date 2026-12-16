/**
 * OpenBot's own notes in the person's role, as this engine's LangChain messages carry them.
 *
 * The rule is shared (shared/app-note.ts): a user-role message is an app note, never the person
 * speaking, when its metadata, its OpenBot id or its `<system-reminder>`-wrapped text says so. Here it
 * reads a LangChain message (a `human` one: its id, `additional_kwargs`, and text), and builds the
 * notes this engine adds itself with every mark the message type carries: the text wrapped, the id
 * where it has one, the metadata in `additional_kwargs`, which no provider's converter sends.
 */
import { type BaseMessage, HumanMessage } from "@langchain/core/messages";
import {
  type AppNoteKind,
  appNoteMetadata,
  appNoteText,
  isPersonMessage,
} from "../../shared/app-note.ts";

/** A LangChain message as the shared rule reads an AG-UI one. */
function asRead(message: BaseMessage): {
  role: string;
  id?: string;
  metadata: Record<string, unknown>;
  content: unknown;
} {
  const kwargs = (message.additional_kwargs ?? {}) as Record<string, unknown>;
  const nested =
    kwargs.metadata && typeof kwargs.metadata === "object"
      ? (kwargs.metadata as Record<string, unknown>)
      : {};
  const type = message.getType();
  return {
    role: type === "human" ? "user" : type,
    ...(message.id ? { id: message.id } : {}),
    metadata: { ...kwargs, ...nested },
    content: message.content,
  };
}

/** Whether a message is the person's own words: a `human` message that is no app note. */
export function isPersonTurn(message: BaseMessage): boolean {
  return isPersonMessage(asRead(message));
}

/** A note this engine adds in the person's role, with every mark it can carry. */
export function appNoteMessage(input: {
  kind: AppNoteKind;
  text: string;
  id?: string;
}): HumanMessage {
  return new HumanMessage({
    ...(input.id ? { id: input.id } : {}),
    content: appNoteText(input.text),
    additional_kwargs: appNoteMetadata(input.kind),
  });
}
