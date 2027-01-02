/**
 * A shared conversation's rules and words, the web app's (app/src/components/channels/group-chat.tsx,
 * app/src/lib/groups.ts, app/src/lib/shared-conversations/wire.ts), kept here apart from the screen so a test holds
 * them without a phone:
 *
 * - the membership lines the server writes into the transcript (a `system` line with an `event`), read into the event
 *   the web app and the phone both say in one set of words (shared-copy/membership-words.ts, from shared/);
 * - what a message sends: the Bots it names with @ (`botIds`) and the people it mentions (`mentions`);
 * - whether what is typed answers the person's own open question;
 * - the line over the box while others type, a Bot's line in each state, and the refusals in the person's words.
 *
 * Typed from the generated client, so a rename in the API description fails the typecheck here.
 */
import type {
  ConversationMessage,
  SendConversationMessageRequest,
} from "../api/generated/model";
import { personSaid } from "../shared-copy/conversation-names";
import {
  type MembershipEvent,
  type MembershipNames,
  membershipRuns as runsOf,
} from "../shared-copy/membership-words";

/** Who the phone can name: the reader, and the people and Bots in the conversation now, by id. */
export type Names = MembershipNames;

/** A transcript line's membership event, when it is a system line of a shared conversation. */
export function membershipEventOf(
  message: ConversationMessage,
): MembershipEvent | null {
  if (message.role !== "system") return null;
  const event = message.event;
  return {
    action: event?.action ?? "",
    ...(event?.actorId ? { actorId: event.actorId } : {}),
    ...(event?.personId ? { personId: event.personId } : {}),
    ...(event?.botId ? { botId: event.botId } : {}),
    ...(event?.startedFrom ? { startedFrom: event.startedFrom } : {}),
    text: message.text,
  };
}

/** The most people one message may mention, and the most Bots it may name, as the API takes them. */
export const MAX_MENTIONS = 20;

/**
 * The phone's transcript lines grouped into membership runs (shared-copy/membership-words.ts), by the first line's
 * id. Lines given oldest first.
 */
export function membershipRuns(
  messages: readonly ConversationMessage[],
): Map<string, MembershipEvent[]> {
  return runsOf(
    messages.map((message) => ({
      id: message.id,
      event: membershipEventOf(message),
    })),
  );
}

/** What the line above the box says while others type, or null when nobody else is. */
export function typingLine(names: readonly string[]): string | null {
  if (names.length === 0) return null;
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  return "Several people are typing…";
}

/** What a draft names: the Bots and the people it @-mentions, in the order written. */
export type Named = { botIds: readonly string[]; personIds: readonly string[] };

/**
 * What a message in a shared conversation sends: every Bot the person named with @, in the order written, and none
 * for a message that names none; and the people it mentions, whom the server notifies.
 */
export function sharedSendBody(
  id: string,
  text: string,
  named: Named,
  /**
   * The files it carries, in the order attached: sent only where the server takes them
   * (getDeployment's sharedConversationAttachments), at most {@link MAX_FILES}.
   */
  attachmentIds: readonly string[] = [],
): SendConversationMessageRequest {
  const botIds = [...new Set(named.botIds)].slice(0, MAX_MENTIONS);
  const mentions = [...new Set(named.personIds)].slice(0, MAX_MENTIONS);
  const files = [...new Set(attachmentIds)].slice(0, MAX_FILES);
  return {
    id,
    text,
    ...(botIds.length ? { botIds } : { botId: null }),
    ...(mentions.length ? { mentions } : {}),
    ...(files.length ? { attachmentIds: files } : {}),
  };
}

/** The most files one message carries, as the API takes them. */
export const MAX_FILES = 8;

/**
 * A shared conversation alone with one Bot: the person and that Bot, nobody else. There the server answers whatever
 * is sent as that Bot would in a one-to-one chat; once someone else is here, a Bot answers only when named.
 */
export function aloneWithOneBot(
  peopleIds: readonly string[],
  bots: number,
  me: string | undefined,
): boolean {
  return bots === 1 && peopleIds.every((id) => id === me);
}

/** Whether a send owes a reply, so the screen reads as working at once: alone with one Bot, or naming a Bot. */
export function owesReply(alone: boolean, named: Named): boolean {
  return alone || named.botIds.length > 0;
}

/**
 * The people and Bots a draft names: each one picked from the @ list whose "@Name" is still in the words, in the order
 * written. Words that read like a mention but weren't picked name nobody, as the web app's chips do.
 */
export function namedIn(
  text: string,
  picked: readonly { kind: "bot" | "person"; id: string; name: string }[],
): Named {
  const found = picked
    .map((one) => ({ one, at: text.indexOf(`@${one.name}`) }))
    .filter((hit) => hit.at !== -1)
    .sort((a, b) => a.at - b.at);
  const ids = (kind: "bot" | "person") => [
    ...new Set(
      found.filter((hit) => hit.one.kind === kind).map((hit) => hit.one.id),
    ),
  ];
  return { botIds: ids("bot"), personIds: ids("person") };
}

/**
 * What is being @-typed at the end of the words: the text after an "@" that starts a word, up to the end, or null
 * when the words don't end in one. Names can hold spaces ("General Assistant"), so the query runs to the end; past
 * {@link MENTION_QUERY_MAX} characters it is taken as words, not a name.
 */
export function mentionQuery(text: string): string | null {
  const at = text.lastIndexOf("@");
  if (at === -1) return null;
  if (at > 0 && !/\s/.test(text[at - 1] ?? "")) return null;
  const query = text.slice(at + 1);
  if (query.length > MENTION_QUERY_MAX || query.includes("\n")) return null;
  return query;
}
export const MENTION_QUERY_MAX = 30;

/** The words with the @ being typed replaced by the picked name, ready for more. */
export function withMention(text: string, name: string): string {
  const at = text.lastIndexOf("@");
  return `${at === -1 ? text : text.slice(0, at)}@${name} `;
}

/**
 * Whether what is typed answers the Bot's open question, which only its asker sees: a message that names nobody with
 * @ does; one that names a Bot or a person is a message to them, so the person can still talk to the room.
 */
export function answersQuestion(named: Named): boolean {
  return named.botIds.length === 0 && named.personIds.length === 0;
}

/** What an empty shared conversation says, under who is in it. */
export function emptyLine(alone: boolean, botName: string | undefined): string {
  return alone && botName
    ? `Say something to ${botName}. Once someone else is here, start with @ and its name to ask it.`
    : "Say something to everyone here. To ask a Bot, start with @ and its name.";
}

/**
 * The refusals a shared conversation's operations can meet, by the server's code. SHARED_CONVERSATIONS_OFF: the person
 * isn't offered them (./offered.ts reads their offer again).
 */
export const SHARED_CONVERSATIONS_OFF = "SHARED_CONVERSATIONS_OFF";
export const SHARED_CONVERSATION_PERSON_UNAVAILABLE =
  "SHARED_CONVERSATION_PERSON_UNAVAILABLE";
export const CONVERSATION_ONLY_ASKER = "CONVERSATION_ONLY_ASKER";
export const CONVERSATION_TURN_OVER = "CONVERSATION_TURN_OVER";
export const CONVERSATION_WAIT_ANSWERED = "CONVERSATION_WAIT_ANSWERED";

/**
 * What a refused write says has changed since it was read, as the web app's `noteSharedRefusal` (app/src/lib/groups.ts)
 * reads it again: the person's offer of shared conversations, for SHARED_CONVERSATIONS_OFF (./offered.ts reads it
 * again). The web app also reads a conversation's people again for CONVERSATION_READ_ONLY; the phone doesn't yet.
 */
export function sharedRefusalRereads(code: string | undefined): {
  offer: boolean;
  people: boolean;
} {
  return { offer: code === SHARED_CONVERSATIONS_OFF, people: false };
}

/**
 * A shared conversation's failure in the person's words, by the server's code: the refusals that mean "not offered"
 * are a state the person can act on, not an error. Anything else is the server's own words.
 */
export function sharedFailureSaid(
  code: string | undefined,
  message: string,
): string {
  if (code === SHARED_CONVERSATION_PERSON_UNAVAILABLE)
    return "Shared conversations aren't available to that person yet.";
  if (code === SHARED_CONVERSATIONS_OFF)
    return "Shared conversations aren't available to you right now.";
  if (code === CONVERSATION_ONLY_ASKER)
    return "Only the person who asked that Bot can do this.";
  return message;
}

/** The control a Bot's line offers, and only to the person who asked it: Cancel while queued, Stop while at work. */
export function botLineControl(
  status: string,
  mine: boolean,
): "Cancel" | "Stop" | null {
  if (!mine) return null;
  if (status === "queued") return "Cancel";
  if (status === "running" || status === "waiting") return "Stop";
  return null;
}

/**
 * What a Bot's line says in place of its words while it has none to show: queued, thinking, waiting (its own words for
 * the asker, whom it waits on for everyone else) or failed. Null when its words show.
 */
export function botLineNote(
  line: { status: string; text: string; reason?: string },
  shown: { mine: boolean; askedBy: string; hasWords: boolean },
): { text: string; tone: "muted" | "danger" } | null {
  if (line.status === "queued")
    return { text: "Waiting for its turn", tone: "muted" };
  if (line.status === "running" && !shown.hasWords)
    return { text: "Thinking", tone: "muted" };
  if (line.status === "waiting")
    return {
      text: shown.mine
        ? (line.reason ?? "Waiting for your answer.")
        : `Waiting on ${shown.askedBy}.`,
      tone: "muted",
    };
  if (line.status === "failed")
    return { text: line.text || "This Bot couldn't answer.", tone: "danger" };
  return null;
}

/** Who asked a Bot's line, as everyone reads it: "you", their name, or someone who left. */
export function askedBySaid(
  askedBy: string | undefined,
  who: Pick<Names, "me" | "people">,
): string {
  // The web app's words for it, from shared/conversation-names.ts.
  return personSaid(askedBy, who);
}

/** What everyone but its asker reads about a Bot's open question or approval. */
export function waitingOnSaid(
  bot: string,
  name: string,
  kind: "approval" | "question",
): string {
  return kind === "approval"
    ? `${bot} is waiting on ${name} to approve something.`
    : `${bot} is waiting on ${name} to answer.`;
}
