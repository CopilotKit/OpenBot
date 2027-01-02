/**
 * THE MAIN CHAT'S WRITES: open a Bot's main chat, start a subthread from it, take a subthread over, hand it back. The
 * phone's copy of the web app's main-chat mutations, through the generated client.
 *
 * Each write carries its own Idempotency-Key, made once per press, so a retry of the same press (the request client
 * sends a write again after a renewed sign-in) is answered as the first, and a second press is a new write.
 */
import * as Crypto from "expo-crypto";
import { ApiError, ORGANIZATION_ID } from "../api";
import {
  addConversationBot,
  createSubthread,
  handBackConversation,
  openMainConversation,
  sendConversationMessage,
  takeOverConversation,
} from "../api/generated/conversations/conversations";
import type {
  Conversation,
  ConversationDriverChange,
  ConversationResponse,
  ConversationSummary,
  Deployment,
} from "../api/generated/model";
import { type HeldFile, holdFilesIn } from "../hold-files";
import { KINDS, queries } from "../queries";
import { queryClient, readAgain } from "../query-client";
import { redesignOffer } from "../redesign";
import { withBotTags } from "./bot-tags";
import { HAND_BACK_NOTE_MAX } from "./driver";
import type { SendScope } from "./send-scope";

/** A key for one write, so a retry of it is recognised as the same write. */
const once = () => ({ headers: { "Idempotency-Key": Crypto.randomUUID() } });

/** Whether this OpenBot gives the person a main chat per Bot, from the deployment the phone holds. */
export function mainChatsOffered(): boolean {
  return redesignOffer(
    queryClient.getQueryData<Deployment>(queries.deployment().queryKey),
  ).mainConversations;
}

/** Keep a conversation the server answered as the screen's own read of it, so it opens without asking again. */
function keep(conversation: Conversation) {
  queryClient.setQueryData<ConversationResponse>(
    queries.conversation(conversation.id).queryKey,
    { conversation },
  );
}

/**
 * The person's one main chat with a Bot: the same conversation from every app and device, started the first time.
 * A main chat started just now is new to the Chats list, which is read again.
 */
export async function openMainChat(botId: string): Promise<Conversation> {
  const { conversation, created } = await openMainConversation(
    ORGANIZATION_ID,
    botId,
    once(),
  );
  keep(conversation);
  if (created) readAgain([...KINDS.conversations, "list"]);
  return conversation;
}

/**
 * Start a subthread from a main chat, with its Bot and the other Bots tagged in the message that starts it. The person
 * drives it.
 */
export async function startSubthread(
  mainId: string,
  botIds: readonly string[],
  /** The write's own key, where a try again must find the subthread the first try started; else one for this press. */
  key?: string,
): Promise<Conversation> {
  const { conversation } = await createSubthread(
    ORGANIZATION_ID,
    mainId,
    botIds.length ? { botIds: [...botIds] } : {},
    key ? { headers: { "Idempotency-Key": key } } : once(),
  );
  keep(conversation);
  readAgain([...KINDS.conversations, "subthreads", mainId]);
  return conversation;
}

/**
 * THE FIRST MESSAGE OF A NEW SUBTHREAD, from the blank one New subthread opens (app/new-subthread.tsx): only now is the
 * subthread started from the Bot's main chat, and the message goes there, to the Bot. Nothing is made before the
 * person sends, so leaving a blank subthread leaves nothing behind, as the web app's New subthread (a blank chat made on
 * its first send). Answers the subthread, for the screen to open.
 *
 * `startKey` and `id` are made once per blank subthread and kept until it is made, so a try again after a dropped send
 * finds the subthread the first try started and is the same message.
 */
export async function sendNewSubthread({
  botId,
  mainId,
  text,
  id,
  startKey,
}: {
  botId: string;
  /** The Bot's main chat, where the screen knows it; else it is opened (started on first use). */
  mainId?: string;
  text: string;
  id: string;
  startKey: string;
}): Promise<string> {
  const main = mainId || (await openMainChat(botId)).id;
  const subthread = await startSubthread(main, [], startKey);
  await sendConversationMessage(ORGANIZATION_ID, subthread.id, {
    id,
    text,
    botId,
  });
  readAgain([...KINDS.conversations, subthread.id]);
  return subthread.id;
}

/**
 * SEND A MESSAGE THAT TAGS BOTS, as the line over the box said (the web app's main-chat send):
 * - in a main chat, it goes to the main chat's own Bot, which works with them and reports back there (`hand-off`);
 * - asked for on purpose (`new-subthread`), it starts a subthread with them and goes there;
 * - in a subthread, it adds the Bots not there yet, then goes to every Bot it names.
 * One Bot tagged answers alone; several answer in turn. The files going with it go where it goes (../hold-files.ts),
 * so a message that starts a subthread takes its files there. Answers the conversation it went to, for the screen to
 * open.
 */
export async function sendTagged({
  scope,
  conversationId,
  members,
  text,
  id = Crypto.randomUUID(),
  files = [],
  onHeld,
  startKey,
  named = [],
}: {
  /** The Bots it can name, for writing each tagged one into the words by its id (`withBotTags`). */
  named?: readonly { id: string; name: string }[];
  scope: SendScope;
  /** The main chat or the subthread the message was typed in. */
  conversationId: string;
  /** The Bots already in it: not added again. */
  members: readonly string[];
  text: string;
  /** The message's own id, where a try again must be the same message; else a new one. */
  id?: string;
  /** The files going with it, wherever the server holds them now. */
  files?: readonly HeldFile[];
  /** Told each file as it is held where the message goes, so a try again doesn't upload it twice. */
  onHeld?: (files: HeldFile[]) => void;
  /** The key for starting the subthread, where a try again must find the one the first try started. */
  startKey?: string;
}): Promise<string> {
  const target =
    scope.action === "new-subthread"
      ? (await startSubthread(conversationId, scope.botIds, startKey)).id
      : conversationId;
  if (scope.action === "add")
    for (const botId of scope.botIds.filter((one) => !members.includes(one)))
      await addConversationBot(ORGANIZATION_ID, target, { botId }, once());
  if (files.length) await holdFilesIn(target, files, onHeld);
  // Handed off, it is the main chat's own Bot's to answer: no tagged Bot answers in its place.
  const only =
    scope.action !== "hand-off" && scope.botIds.length === 1
      ? scope.botIds[0]
      : undefined;
  await sendConversationMessage(ORGANIZATION_ID, target, {
    id,
    text: withBotTags(text, scope.botIds, named),
    ...(only ? { botId: only } : {}),
  });
  readAgain([...KINDS.conversations, target]);
  return target;
}

/** Who drives a subthread now, from the server's answer, on the phone's read of it, so the box locks or unlocks at once. */
function applyDriverChange(change: ConversationDriverChange) {
  queryClient.setQueryData<ConversationResponse>(
    queries.conversation(change.conversationId).queryKey,
    (held) =>
      held && {
        conversation: {
          ...held.conversation,
          driver: change.driver,
          tookOver: change.tookOver,
          run: change.run,
        },
      },
  );
}

/**
 * A refused change of driver reads the subthread again: somebody else (another device, the Bot finishing) moved it on,
 * and the bar shows who drives it now, not what the phone last read. The server's own words say why.
 */
function rereadOnRefusal(conversationId: string, error: unknown) {
  if (error instanceof ApiError && error.status === 409)
    readAgain([...KINDS.conversations, conversationId]);
}

/**
 * Take a subthread over from its Bot, naming the run the phone last read so an older read can't win. The Bot's turn
 * there stops, keeping what it already did. Nothing it asked is answered: an approval or a question stays open on its
 * own card.
 */
export async function takeOver(
  conversationId: string,
  expectedRun: number,
): Promise<ConversationDriverChange> {
  try {
    const change = await takeOverConversation(
      ORGANIZATION_ID,
      conversationId,
      { expectedRun },
      once(),
    );
    applyDriverChange(change);
    return change;
  } catch (error) {
    rereadOnRefusal(conversationId, error);
    throw error;
  }
}

/**
 * Hand a subthread the person took over back to its Bot, with what it should do next when they say. Refused while a
 * message they sent there still waits for the Bot's next step (HAND_BACK_BLOCKED).
 */
export async function handBack(
  conversationId: string,
  expectedRun: number,
  note?: string,
): Promise<ConversationDriverChange> {
  const said = note?.trim().slice(0, HAND_BACK_NOTE_MAX);
  try {
    const change = await handBackConversation(
      ORGANIZATION_ID,
      conversationId,
      { expectedRun, ...(said ? { note: said } : {}) },
      once(),
    );
    applyDriverChange(change);
    readAgain([...KINDS.conversations, conversationId]);
    return change;
  } catch (error) {
    rereadOnRefusal(conversationId, error);
    throw error;
  }
}

/** What a refused write says: the server's own words, else ours. */
export function refusalSaid(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/**
 * Where the person had read the conversation to when they last left it (`lastReadMessageId`), from the lists the phone
 * holds: the place the unread line goes when the chat opens. Null when no list holds it or the server doesn't say.
 */
export function readThroughOf(conversationId: string): string | null {
  for (const [, data] of queryClient.getQueriesData<unknown>({
    queryKey: KINDS.conversations,
  })) {
    const pages = (data as { pages?: unknown[] } | undefined)?.pages ?? [data];
    for (const page of pages) {
      const items = (page as { items?: unknown } | undefined)?.items;
      if (!Array.isArray(items)) continue;
      const found = items.find(
        (item: Partial<ConversationSummary>) => item?.id === conversationId,
      ) as Partial<ConversationSummary> | undefined;
      if (found && typeof found.lastReadMessageId === "string")
        return found.lastReadMessageId;
    }
  }
  return null;
}
