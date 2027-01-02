import type { Message } from "@ag-ui/core";
import type { Attachment } from "@copilotkit/react-core/v2";
import type { FirstTaskRun } from "@/lib/onboarding/first-task";
import { personalMemory } from "@/lib/personal-memory";
import { keepFirstMessage, keepUnsent } from "./composer/kept-first-message";

/**
 * What a transcript shows while a brand-new channel is still joining.
 *
 * NOT DECIDED ON `messages.length`: the runtime replaces its messages wholesale, so the seed would
 * be dropped on the first assistant token with the person's own turn already gone. A role rather
 * than an id, because the agent's copy and the restored copy each mint their own.
 */
export function transcriptMessages(
  messages: readonly Message[],
  seed: Message | null,
): readonly Message[] {
  if (seed === null) {
    return messages;
  }
  if (messages.some((message) => message.role === "user")) {
    return messages;
  }
  return [seed, ...messages];
}

/** The person's message, in the shape the transcript and the agent both take. */
export function seedMessage(text: string, id: string): Message {
  return { id, role: "user", content: text };
}

/**
 * The message a channel was created by, waiting for the screen that will send it.
 *
 * A module-level map rather than router state because `HistoryState` is an empty interface and
 * typing a value into it means augmenting `@tanstack/history`, which is not a dependency of this
 * app. It also earns something router state would not give: taking is destructive, so a component
 * that mounts twice cannot send the same message twice.
 *
 * Not persisted itself: a reload finds nothing here, and must never send it again. What a reload
 * needs is kept apart, until the server has the message (`kept-first-message.ts`): a page that died
 * before sending it gives the words back to the conversation's message box, not to a send.
 */
export type FirstMessage = {
  /**
   * The words, with a `/` skill still at their start as `/<command>`: the server finds the skill
   * there and gives the Bot its instructions, for the first message as for every later one.
   */
  text: string;
  /**
   * The files the first message carries, already stored in the new channel (`uploadHeldFiles`),
   * so it is sent with them as any later message would be.
   */
  attachments: readonly Attachment[];
  /**
   * The message's id, where its run already started with the conversation (`lib/copilot/first-run.ts`):
   * the screen sends it as that message, so its run is the one that started.
   */
  id?: string;
  firstTaskRun?: FirstTaskRun;
};

// The person's words: theirs alone (`personalMemory`), and forgotten with the page when they sign out.
const firstMessages = personalMemory<FirstMessage>("openbot:first-message:");

/** Hand a new conversation's first message to its screen. Answers whether the browser keeps it too. */
export function stashFirstMessage(
  channelId: string,
  text: string,
  attachments: readonly Attachment[] = [],
  id?: string,
  firstTaskRun?: FirstTaskRun,
): boolean {
  firstMessages.set(channelId, {
    text,
    attachments,
    ...(id === undefined ? {} : { id }),
    ...(firstTaskRun ? { firstTaskRun } : {}),
  });
  /*
   * Its run already started with the conversation: kept under its id, as every message on its way is
   * (`keepUnsent`), so a page reloaded before the thread shows it can tell it arrived after all.
   * Otherwise kept as a first message, until the screen sends it under an id of its own.
   */
  return id === undefined
    ? keepFirstMessage(channelId, text, attachments)
    : keepUnsent(channelId, text, attachments, id);
}

/** Read the pending first message and forget it. Null for a channel opened any other way. */
export function takeFirstMessage(channelId: string): FirstMessage | null {
  const message = firstMessages.get(channelId) ?? null;
  firstMessages.delete(channelId);
  return message;
}

/**
 * What the transcript draws: the agent's messages, or, while a conversation opened again still
 * reads its history, what it showed the last time it was open (`lib/copilot/kept-transcripts.ts`).
 * `fromKept` is whether that picture is up, which is not a loading transcript.
 */
export function shownTranscript({
  live,
  kept,
  loading,
}: {
  live: readonly Message[];
  kept: readonly Message[] | null;
  loading: boolean;
}): { messages: readonly Message[]; fromKept: boolean } {
  return loading && kept !== null
    ? { messages: kept, fromKept: true }
    : { messages: live, fromKept: false };
}
