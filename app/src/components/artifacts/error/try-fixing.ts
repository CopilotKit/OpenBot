import { useMemo } from "react";
import { useConversation } from "@/lib/copilot/conversation";

/** An error an artifact's page threw, as the bridge reports it. */
export type ArtifactRuntimeError = { message: string; stack?: string };

/** Send `message` to the Bot as a new message in the artifact's conversation. */
export type TryFixingSend = (message: string) => void | Promise<void>;

/** The error's text for the Bot: the stack when it already starts with the message, else both. */
export function errorText(error: ArtifactRuntimeError): string {
  const message = error.message.trim();
  const stack = error.stack?.trim();
  if (!stack) return message;
  if (stack.startsWith(message) || message === "") return stack;
  return `${message}\n${stack}`;
}

/** A code fence longer than any run of backticks in `text`, so the text can't close it. */
function fenceFor(text: string): string {
  const longest = Math.max(
    0,
    ...[...text.matchAll(/`+/g)].map((run) => run[0].length),
  );
  return "`".repeat(Math.max(3, longest + 1));
}

/**
 * The message Try fixing sends: which artifact and version, and the error and its stack in a code
 * block, asking the Bot to fix it. The id goes with it so the Bot can open the artifact with its
 * tools.
 */
export function tryFixingMessage({
  artifactId,
  title,
  version,
  error,
}: {
  artifactId: string;
  title?: string | undefined;
  version: number | null;
  error: ArtifactRuntimeError;
}): string {
  const named = title?.trim() ? `“${title.trim()}”` : "this artifact";
  const which = [
    version !== null ? `version ${version}` : null,
    `id ${artifactId}`,
  ]
    .filter(Boolean)
    .join(", ");
  const text = errorText(error);
  const fence = fenceFor(text);
  return [
    `Please fix ${named} (${which}). It shows this error when it runs:`,
    "",
    `${fence}text`,
    text,
    fence,
  ].join("\n");
}

/**
 * Try fixing through the conversation the notice is drawn in: the same way a card's button adds a
 * turn there (`useConversation().ask`), so the message is the person's own, sent as if typed. Null
 * when the notice is drawn outside a conversation, or while the conversation can't take a turn.
 */
export function useTryFixing(): TryFixingSend | null {
  const ask = useConversation()?.ask;
  return useMemo(() => (ask ? (message: string) => ask(message) : null), [ask]);
}
