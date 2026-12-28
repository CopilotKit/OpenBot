import type { Message } from "@ag-ui/core";
import { sessionStore } from "@openbot/shared/browser-storage";

/**
 * The messages refused in this tab before they ran, whole: their words, a skill they started with,
 * and their files, which are kept as references to what was uploaded.
 *
 * Sending one again must send all of it. The server's own record of a refused turn keeps the words
 * only (`listRefusedTurns`), so a message known only from there is never offered: a file would go
 * missing without a word. Kept in the tab's storage because the fix is often on another page, or at
 * a provider that signs the person in and sends them back.
 */
const KEY = "openbot-refused-messages";
const KEPT = 10;

function read(): Message[] {
  try {
    const list: unknown = JSON.parse(sessionStore()?.getItem(KEY) ?? "[]");
    return Array.isArray(list)
      ? list.filter(
          (one): one is Message =>
            typeof one?.id === "string" && one.role === "user",
        )
      : [];
  } catch {
    return [];
  }
}

export function keepRefusedMessage(message: Message): void {
  const others = read().filter((one) => one.id !== message.id);
  try {
    sessionStore()?.setItem(
      KEY,
      JSON.stringify([message, ...others].slice(0, KEPT)),
    );
  } catch {
    // No room, or no storage: the person types it again, as before.
  }
}

export function refusedMessageKept(id: string): Message | undefined {
  return read().find((one) => one.id === id);
}
