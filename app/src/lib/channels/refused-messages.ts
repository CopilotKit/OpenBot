import type { Message } from "@ag-ui/core";
import { personalMemory } from "@/lib/personal-memory";

/**
 * The messages refused in this tab before they ran, whole: their words, a skill they started with,
 * and their files, which are kept as references to what was uploaded.
 *
 * Sending one again must send all of it. The server's own record of a refused turn keeps the words
 * only (`listRefusedTurns`), so a message known only from there is never offered: a file would go
 * missing without a word.
 *
 * In memory only, never in the browser's storage: these are a person's words, and storage outlives
 * their sign-out on a computer others use. Signing out loads a new page, which starts with none. It
 * outlives a trip to Settings to fix the connection, which is where the fix usually is. After a
 * reload the person sends the message again themselves.
 *
 * Kept as the person's own (`personalMemory`): a refused turn can be seen in a shared conversation,
 * and sending it again sends it as whoever is signed in, so only its own person finds it here.
 */
const refused = personalMemory<Message>("openbot:refused:");

export function keepRefusedMessage(message: Message): void {
  refused.set(message.id, message);
}

export function refusedMessageKept(id: string): Message | undefined {
  return refused.get(id);
}
