import { attachmentUrl as storedAttachmentUrl } from "@openbot/shared/attachments";
import { FIRST_RUN_WAITS_MS, threadReady } from "@openbot/shared/live-join";
import {
  type PersonInConversation,
  type RowOffers,
  rowOffers,
} from "@openbot/shared/people-actions";
import {
  mutationOptions,
  type QueryClient,
  queryOptions,
} from "@tanstack/react-query";
import type { ReactNode } from "react";
import {
  addConversationBot,
  addConversationMember,
  createConversation,
  createConversationJoinToken,
  decideConversationApproval,
  getConversationRunStatus,
  listConversationMembers,
  listConversationMessages,
  listConversationWaits,
  removeConversationBot,
  removeConversationMember,
  respondToConversationQuestion,
  sendConversationMessage,
  setConversationOwner,
  sharePrivateAnswer,
  stopConversationTurn,
} from "@/lib/api/generated/conversations/conversations";
import type {
  Approval,
  ConversationMember,
  ConversationMessage,
  FormerConversationMember,
  Question,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import {
  type AgentChannel,
  channelKeys,
  channelOf,
} from "@/lib/channels/queries";
import { ClientError } from "@/lib/client";
import type { SentFile } from "@/lib/computers/sent-file";
import { drawnCardsHeaders } from "@/lib/copilot/drawn-cards";
import { deploymentKeys } from "@/lib/deployment/queries";
import { inBackground } from "@/lib/in-background";
import { failureSaid } from "@/lib/load-failure";
import { organizationSignal } from "@/lib/organizations/current";
import { HeldForRequestError, heldForSent } from "@/lib/requests/held-for";
import {
  type MembershipEvent,
  membershipEventOf,
  mentionsBody,
} from "@/lib/shared-conversations/wire";

/** A key for one write, so a retry of it is recognised as the same write. */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/**
 * How many lines a group conversation opens with, and how many more each older page brings as the
 * person scrolls back. It used to open with its newest 200 and nothing older could be reached.
 */
export const GROUP_PAGE = 100;

/** How long the members read with the transcript are used before they are read again. */
const MEMBERS_FRESH_MS = 60_000;

/** Every page of a list, in order. A group's people and Bots are few; this reads them all. */
async function everyMember(
  channelId: string,
  signal: AbortSignal,
): Promise<ConversationMember[]> {
  signal.throwIfAborted();
  const members: ConversationMember[] = [];
  let cursor: string | undefined;
  do {
    const page = await listConversationMembers(
      organizationId(),
      channelId,
      { limit: 100, ...(cursor ? { cursor } : {}) },
      { signal, fallback: "This group conversation could not be loaded." },
    );
    // A page already in flight can finish after a switch. Its cursor belongs to the old group.
    signal.throwIfAborted();
    members.push(...page.members);
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return members;
}

/** A membership line's event, for the spread above: nothing on an ordinary line. */
function withEvent(event: MembershipEvent | null): { event?: MembershipEvent } {
  return event ? { event } : {};
}

/** A line as the API answers it, in the names the transcript draws. */
function groupMessageOf(
  channelId: string,
  message: ConversationMessage,
): GroupMessage {
  return {
    id: message.id,
    channelId,
    ownerUserId: message.personId ?? "",
    agentId: message.botId,
    text: message.text,
    status: message.status,
    createdAt: message.createdAt ?? "",
    ...(message.reason === undefined ? {} : { reason: message.reason }),
    ...(message.declined ? { declined: true } : {}),
    ...(message.stoppedBy ? { stoppedBy: message.stoppedBy } : {}),
    ...(message.askedBy ? { askedBy: message.askedBy } : {}),
    ...withEvent(membershipEventOf(message)),
    ...(message.answeredBy === undefined
      ? {}
      : { answeredBy: message.answeredBy }),
    ...(message.consent === undefined ? {} : { consent: message.consent }),
    ...(message.runId ? { runId: message.runId } : {}),
    ...(message.private
      ? {
          private: {
            personId: message.private.personId,
            state: message.private.state,
            ...(message.private.apps?.length
              ? { apps: [...message.private.apps] }
              : {}),
            ...(message.private.connectApp
              ? { connectApp: { ...message.private.connectApp } }
              : {}),
          },
        }
      : {}),
    ...(message.steps?.length
      ? {
          steps: message.steps.map((step) => ({
            name: step.name,
            ...(step.id ? { id: step.id } : {}),
            ...(step.arguments === undefined
              ? {}
              : { arguments: step.arguments }),
            ...(step.result === undefined ? {} : { result: step.result }),
            ...(step.cut ? { cut: true as const } : {}),
          })),
        }
      : {}),
    ...(message.files?.length
      ? {
          files: message.files.map((file) => ({
            attachmentId: file.id,
            name: file.name,
            mimeType: file.mimeType,
            sizeBytes: file.sizeBytes,
            url: storedAttachmentUrl(file.id),
          })),
        }
      : {}),
  };
}

/** One tool call a Bot's line made, as the API answers it (`ConversationStep`). */
export type GroupStep = {
  name: string;
  id?: string;
  arguments?: string;
  result?: string;
  /** Its arguments or answer were too long to keep whole: drawn as its plain line, never its card. */
  cut?: true;
};

/** One line of a group conversation: a person's message (`agentId` null) or one Bot's reply. */
export type GroupMessage = {
  id: string;
  channelId: string;
  /** Who sent it, for a person's line; whose run it was, for a Bot's. */
  ownerUserId: string;
  agentId: string | null;
  text: string;
  /**
   * `queued`, `running`, `waiting`, `completed` or `failed`. The list can grow: a status this app
   * doesn't know draws the line as a plain reply.
   */
  status: string;
  createdAt: string;
  /** Why a waiting Bot is waiting, when it is, in words for the person reading. */
  reason?: string;
  /** A failed reply its person chose not to share: a choice, drawn as a notice and not an error. */
  declined?: true;
  /** On a stopped reply in a shared conversation: who stopped it. */
  stoppedBy?: string;
  /**
   * On a Bot's reply in a shared conversation: the person who asked it, the only one who may stop
   * it or answer what it waits on. Absent from an older server, where whose run it was stands in.
   */
  askedBy?: string;
  /** A line the server wrote about who joined, was added, was taken out or left. */
  event?: MembershipEvent;
  /** For an answer relayed from another Bot through `message_bot`: which Bot answered. */
  answeredBy?: string;
  /** A Team Bot asking the person whose turn it was to use their own account. */
  consent?: { botId: string; serverId: string };
  /**
   * The files a Bot sent from its computer with this reply, each drawn as its card; on a person's
   * message in a shared conversation, the files they attached.
   */
  files?: SentFile[];
  /** Written here as it was sent, and not read back from the server yet. */
  sending?: true;
  /** A shared conversation's Bot line once it has started: the run it is, to follow it live. */
  runId?: string;
  /**
   * The tools a Bot's line used, in order, with each call's id, arguments and answer, drawn as a
   * conversation of one draws them (`BotTurnSteps`). An older server sends the names alone.
   */
  steps?: GroupStep[];
  /**
   * A Bot's reply from one person's own apps (their own inbox, say), in a shared conversation: theirs
   * alone until they share it. For anyone else the server sends no words, only whose it is and
   * whether it was kept or shared.
   */
  private?: {
    personId: string;
    /** `held`, `kept` or `shared`; the list can grow, and an unknown state is drawn as held. */
    state: string;
    /** The apps it used, by name, as everyone may see them. */
    apps?: string[];
    /** The app the person still has to connect, sent to them alone. */
    connectApp?: { appId: string; title: string };
  };
};
export type GroupPerson = {
  userId: string;
  email: string;
  name: string | null;
  /** Made the group; the one who may take others out of it. */
  creator: boolean;
  /**
   * Bot Admin: what they may do in a shared conversation they came into through a Bot's audience,
   * `read` (read only) or `read_reply`. Absent for everyone else, who may post as always.
   */
  access?: string;
  /**
   * `pending`: added to a shared conversation before they signed in to the organization. They see
   * nothing of it yet, count toward its people, and are taken out by their id like anyone else.
   * Absent for a member, and from a server before pending people. A value this app doesn't know
   * reads as a member, as the API says.
   */
  status?: "pending";
};
export type GroupBot = {
  id: string;
  name: string;
  /**
   * What its orb is drawn from, as the members list says it for everyone in it, so a Bot the reader
   * can't use elsewhere is drawn in its own colours. Absent from a server before it.
   */
  avatarSeed?: string;
  finish?: string | null;
};
/** Somebody the lines name who is no longer in the conversation. */
export type FormerPerson = {
  userId: string;
  name: string | null;
  email: string;
};
/**
 * Who the lines held name and who is no longer in it (the pages' `formerMembers`), so the transcript
 * names them as it names everyone still in it: never "Someone who left".
 */
export type FormerMembers = { people: FormerPerson[]; bots: GroupBot[] };
export type GroupConversation = {
  bots: GroupBot[];
  people: GroupPerson[];
  /** Who the lines held name that is no longer in it. Absent when nobody, and from an older server. */
  former?: FormerMembers;
  /** The lines held, oldest first: the newest page, and the older pages the person scrolled back to. */
  messages: GroupMessage[];
  /** Where the next older page starts (the list's `nextCursor`), or null when the first line is held. */
  olderCursor: string | null;
  /** When the members were read; read again past {@link MEMBERS_FRESH_MS}, or when 0. */
  membersReadAt: number;
};

export const groupKeys = {
  detail: (channelId: string) => ["groups", channelId] as const,
  older: (channelId: string) => ["groups", channelId, "older"] as const,
  waits: (channelId: string) => ["groups", channelId, "waits"] as const,
};

/**
 * The line a read of what is new asks after (`after`): the newest one before the first line still
 * able to change (a reply queued, running or waiting), or the newest when none can. One written here
 * and not read back yet is never it: the server doesn't hold it. Undefined when nothing held is
 * settled, so the newest page is read.
 */
export function settledAnchor(
  messages: readonly GroupMessage[],
): GroupMessage | undefined {
  const read = messages.filter((message) => !message.sending);
  const open = read.findIndex(
    (message) => message.status !== "completed" && message.status !== "failed",
  );
  return open === -1 ? read.at(-1) : read[open - 1];
}

/**
 * What is new put onto the lines held: every line up to the anchor as it was, then what the server
 * said follows it, then a line written here that the server hasn't sent back yet.
 */
export function withNewLines(
  held: readonly GroupMessage[],
  anchorId: string,
  newer: readonly GroupMessage[],
): GroupMessage[] | undefined {
  const at = held.findIndex((message) => message.id === anchorId);
  if (at === -1) return undefined;
  const kept = held.slice(0, at + 1);
  /*
   * Only what really follows: a server from before `after` answers its newest page whatever is
   * asked, and a line held already up to the anchor is never drawn twice.
   */
  const keptIds = new Set(kept.map((message) => message.id));
  const following = newer.filter((message) => !keptIds.has(message.id));
  const ids = new Set(following.map((message) => message.id));
  return [
    ...kept,
    ...following,
    ...held
      .slice(at + 1)
      .filter((message) => message.sending && !ids.has(message.id)),
  ];
}

/** The group's Bots and people, as the transcript names them, read now. */
function membersOf(members: ConversationMember[]) {
  return {
    bots: members
      .filter((member) => member.kind === "bot")
      .map((member) => ({
        id: member.id,
        name: member.name ?? "",
        ...(member.avatarSeed ? { avatarSeed: member.avatarSeed } : {}),
        ...(member.finish ? { finish: member.finish } : {}),
      })),
    people: members
      .filter((member) => member.kind === "person")
      .map((member) => ({
        userId: member.id,
        email: member.email ?? "",
        name: member.name,
        creator: member.creator ?? false,
        ...(member.access ? { access: member.access } : {}),
        ...(member.status === "pending" ? { status: "pending" as const } : {}),
      })),
    membersReadAt: Date.now(),
  };
}

/**
 * Whether the conversation holds the message `messageId`: a send whose answer was lost may have been
 * stored anyway, and is settled by its id before it is said as not sent (`settleUnsent`), and a failed
 * start is checked so before it is discarded (`startGroupWith`). A message just sent is among the
 * newest few lines, so one short page is read. A verdict about this moment, so no cache: it throws
 * when the read fails, and the caller decides.
 */
export async function holdsMessage(
  channelId: string,
  messageId: string,
  signal?: AbortSignal,
): Promise<boolean> {
  signal?.throwIfAborted();
  const page = await listConversationMessages(
    organizationId(),
    channelId,
    { limit: 20 },
    {
      fallback: "Couldn't read this conversation.",
      ...(signal ? { signal } : {}),
    },
  );
  signal?.throwIfAborted();
  return page.messages.some((message) => message.id === messageId);
}

/**
 * The conversation's newest page of lines, read now: each line's id and who said it (a person's line
 * is the "user"'s). Null when the read failed. For a message the browser kept until the server had it
 * (kept-first-message.ts), read again once the page that sent it let go.
 */
export async function readNewestLines(
  channelId: string,
): Promise<{ id: string; role: string }[] | null> {
  try {
    const page = await readLines(channelId, { limit: GROUP_PAGE });
    return page.messages.map((message) => ({
      id: message.id,
      role: message.agentId === null ? "user" : "assistant",
    }));
  } catch {
    return null;
  }
}

/**
 * WHETHER THE SERVER HAS ONE LINE OF THE CONVERSATION, BY ITS ID, for a kept message not in the page
 * the conversation read (a conversation carried on past it). One read, `after` the id with a page of
 * one and `reportAfter`: the server answers either way and says whether it found the line. True or
 * false only on that answer; "unproven" from a server that says nothing of `after`; null when it
 * couldn't be asked now, to be asked again by the next page (channels/message-held.ts, the same rule).
 */
export async function groupHasMessage(
  channelId: string,
  messageId: string,
): Promise<boolean | "unproven" | null> {
  try {
    const page = await listConversationMessages(
      organizationId(),
      channelId,
      { limit: 1, after: messageId, reportAfter: true },
      { fallback: "Couldn't read this conversation." },
    );
    return page.after?.messageId === messageId ? page.after.found : "unproven";
  } catch {
    return null;
  }
}

/** One page of lines as the API answers it, newest first, made oldest first. */
async function readLines(
  channelId: string,
  query: { limit: number; after?: string; cursor?: string },
  signal?: AbortSignal,
) {
  const page = await listConversationMessages(
    organizationId(),
    channelId,
    // A line gone since it was held answers the newest page, said as not found, never a 400.
    query.after !== undefined ? { ...query, reportAfter: true } : query,
    {
      fallback: "This group conversation could not be loaded.",
      ...(signal ? { signal } : {}),
    },
  );
  return {
    // The API answers newest first. The transcript reads oldest first.
    messages: page.messages
      .map((message) => groupMessageOf(channelId, message))
      .reverse(),
    nextCursor: page.nextCursor ?? null,
    former: formerOf(page.formerMembers),
    /** The server didn't hold the line read after: this is the newest page, read without it. */
    afterMissing: page.after?.found === false,
  };
}

/** A page's `formerMembers`, as the transcript names them. */
function formerOf(
  members: readonly FormerConversationMember[] | undefined,
): FormerMembers {
  const people: FormerPerson[] = [];
  const bots: GroupBot[] = [];
  for (const member of members ?? []) {
    if (member.kind === "person")
      people.push({
        userId: member.id,
        name: member.name,
        email: member.email ?? "",
      });
    else
      bots.push({
        id: member.id,
        name: member.name ?? "",
        ...(member.avatarSeed ? { avatarSeed: member.avatarSeed } : {}),
        ...(member.finish ? { finish: member.finish } : {}),
      });
  }
  return { people, bots };
}

/**
 * Who the lines held name that left, from every page read: what is held, then what a page just read
 * says, which is newer. Undefined when nobody, so a conversation nobody left holds nothing extra.
 */
export function withFormer(
  ...reads: (FormerMembers | undefined)[]
): FormerMembers | undefined {
  const people = new Map<string, FormerPerson>();
  const bots = new Map<string, GroupBot>();
  for (const read of reads) {
    for (const person of read?.people ?? []) people.set(person.userId, person);
    for (const bot of read?.bots ?? []) bots.set(bot.id, bot);
  }
  if (people.size === 0 && bots.size === 0) return undefined;
  return { people: [...people.values()], bots: [...bots.values()] };
}

/**
 * Every person a transcript can name, by id: who left it first, then who is in it now, who win (one
 * who left and came back is a member again). The names the transcript and its membership lines read.
 */
export function namedPeople(
  group: Pick<GroupConversation, "people" | "former"> | undefined,
): Map<string, string> {
  return new Map([
    ...(group?.former?.people ?? []).map(
      (person) => [person.userId, person.name || person.email] as const,
    ),
    ...(group?.people ?? []).map(
      (person) => [person.userId, person.name || person.email] as const,
    ),
  ]);
}

/** Every Bot a transcript can name, by id: those taken out first, then those in it now. */
export function namedBots(
  group: Pick<GroupConversation, "bots" | "former"> | undefined,
  bots: readonly GroupBot[] = group?.bots ?? [],
): Map<string, string> {
  return new Map([
    ...(group?.former?.bots ?? []).map((bot) => [bot.id, bot.name] as const),
    ...bots.map((bot) => [bot.id, bot.name] as const),
  ]);
}

/**
 * The shared transcript. Bot turns run on the server with nobody's browser attached, so while a turn
 * is owed an answer the page reads it every second and a half, up to a deadline
 * ({@link streamingReply}), and stops once every Bot has spoken. Otherwise the conversation's own
 * events read it again (`useChannelEvents`).
 *
 * A PAGE AT A TIME, AND ONLY WHAT IS NEW AFTER THAT. It opens with the newest {@link GROUP_PAGE}
 * lines, and older pages come as the person scrolls back ({@link loadOlderGroupLinesMutationOptions}).
 * Every read after the first asks only for what follows the newest line that can no longer change
 * (`after`, {@link settledAnchor}), so a reply streaming in is read on its own every second and a half,
 * not the transcript again. The members, which seldom change, are read with it once a minute, and
 * again at once after somebody is added or taken out. Where more is new than one page holds, the
 * newest page is read again from the start, so nothing in between is left out unsaid.
 */
export function groupQueryOptions(
  channelId: string,
  {
    shared = false,
    streamed,
  }: {
    shared?: boolean;
    /** The running lines followed live right now (useSharedTurnStreams): no refresh for those. */
    streamed?: () => ReadonlySet<string>;
  } = {},
) {
  const key = groupKeys.detail(channelId);
  return queryOptions({
    queryKey: key,
    /*
     * THE READ THAT SEES A REPLY END READS THE MEMBERS TOO. Reads stop once nothing is streaming, and
     * the ones made while a reply streamed skip the members; but a Bot's turn can change who is in
     * the group (any Bot, connected over AG-UI included, adds or takes out someone by asking OpenBot's
     * settings tools). Found in the settings MCP v4 end-to-end run: a Bot took someone out and the
     * header still said "2 people" until the page was opened again.
     */
    queryFn: async (context): Promise<GroupConversation> => {
      const held = context.client.getQueryData<GroupConversation>(key);
      const read = await readGroup(context);
      if (
        held &&
        streamingReply(held) &&
        !streamingReply(read) &&
        read.membersReadAt === held.membersReadAt
      )
        return {
          ...read,
          ...membersOf(await everyMember(channelId, context.signal)),
        };
      return read;
    },
    // Gone for the person (taken out, or deleted): the reply it held is no longer theirs to follow.
    refetchInterval: (query) =>
      !goneFor(query.state.error) &&
      streamingReply(query.state.data, Date.now(), shared, streamed?.())
        ? 1_500
        : false,
  });

  async function readGroup({
    client,
    signal,
  }: {
    client: QueryClient;
    signal: AbortSignal;
  }): Promise<GroupConversation> {
    const held = client.getQueryData<GroupConversation>(key);
    const anchor = held ? settledAnchor(held.messages) : undefined;
    /*
     * Read with every read but the ones a streaming reply makes every second and a half, and with
     * those too once a minute, or as soon as a line comes from somebody the members don't name.
     */
    const membersStale =
      !held ||
      !streamingReply(held) ||
      Date.now() - held.membersReadAt > MEMBERS_FRESH_MS;
    const [members, newer] = await Promise.all([
      membersStale ? everyMember(channelId, signal) : undefined,
      anchor
        ? readLines(
            channelId,
            { limit: GROUP_PAGE, after: anchor.id },
            signal,
          ).catch(() => undefined)
        : undefined,
    ]);
    // A cancelled delta must not fall through to a fresh transcript in the next organization.
    signal.throwIfAborted();
    // Older pages may have come in while this was read: what is new goes onto what is held now.
    const now = client.getQueryData<GroupConversation>(key) ?? held;
    const people = members
      ? membersOf(members)
      : {
          bots: now?.bots ?? [],
          people: now?.people ?? [],
          membersReadAt: now?.membersReadAt ?? 0,
        };
    if (
      now &&
      anchor &&
      newer &&
      !newer.afterMissing &&
      newer.nextCursor === null
    ) {
      const messages = withNewLines(now.messages, anchor.id, newer.messages);
      if (messages) {
        const named = new Set(people.people.map((person) => person.userId));
        const stranger = newer.messages.some(
          (line) =>
            line.agentId === null &&
            line.ownerUserId !== "" &&
            !named.has(line.ownerUserId),
        );
        const former = withFormer(now.former, newer.former);
        if (!members && stranger) {
          const everyone = await everyMember(channelId, signal);
          return {
            ...membersOf(everyone),
            messages,
            olderCursor: now.olderCursor,
            ...(former ? { former } : {}),
          };
        }
        return {
          ...people,
          messages,
          olderCursor: now.olderCursor,
          ...(former ? { former } : {}),
        };
      }
    }
    // The newest page, from the start: the first read, or one whose new lines don't meet what is held.
    // A server that no longer held the anchor answered that page already.
    const newest = newer?.afterMissing
      ? newer
      : await readLines(channelId, { limit: GROUP_PAGE }, signal);
    const former = withFormer(newest.former);
    return {
      ...people,
      messages: newest.messages,
      olderCursor: newest.nextCursor,
      ...(former ? { former } : {}),
    };
  }
}

/**
 * The page of lines before the oldest held, put in front of them as the person scrolls back to the
 * top. Nothing when the first line is held already. A line held already is not added twice.
 */
export function loadOlderGroupLinesMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  const key = groupKeys.detail(channelId);
  // These pages are read by a mutation. Cancelling the transcript query leaves them in flight,
  // and returning to the same group can give a new window exactly the same older cursor.
  const signal = organizationSignal();
  return mutationOptions({
    mutationKey: groupKeys.older(channelId),
    mutationFn: async () => {
      signal.throwIfAborted();
      const cursor =
        queryClient.getQueryData<GroupConversation>(key)?.olderCursor;
      if (!cursor) return;
      const older = await readLines(
        channelId,
        { limit: GROUP_PAGE, cursor },
        signal,
      );
      signal.throwIfAborted();
      queryClient.setQueryData<GroupConversation>(key, (now) => {
        // The window was read again from its newest page meanwhile: this page no longer meets it.
        if (!now || now.olderCursor !== cursor) return now;
        const ids = new Set(now.messages.map((message) => message.id));
        const former = withFormer(older.former, now.former);
        return {
          ...now,
          messages: [
            ...older.messages.filter((message) => !ids.has(message.id)),
            ...now.messages,
          ],
          olderCursor: older.nextCursor,
          ...(former ? { former } : {}),
        };
      });
    },
  });
}

/**
 * How long after a Bot's reply began its words are still read as they stream. The server ends a turn
 * it runs at five minutes; this allows twice that. A reply still running after it is one the server
 * gave up on, and reading it every second and a half for ever (as before) only cost requests.
 */
export const GROUP_STREAM_MS = 10 * 60_000;

/**
 * Whether a turn is owed an answer now, so the transcript is read again every second and a half: a
 * reply queued or running, begun within {@link GROUP_STREAM_MS}, or the person's last line not yet
 * answered (`awaitingFirstReply`, bounded the same way). A reply that says it is running past the
 * deadline is one the server gave up on; it used to be read for as long as it said so, for good.
 *
 * A running line in `streamed` is not one: its words reach the page as they come, from its run on the
 * gateway (useSharedTurnStreams), and its turn frame reads the transcript again when it ends.
 */
export function streamingReply(
  data: GroupConversation | undefined,
  now = Date.now(),
  shared = false,
  streamed: ReadonlySet<string> = new Set(),
): boolean {
  return (
    (data?.messages.some(
      (message) =>
        ((message.status === "running" && !streamed.has(message.id)) ||
          message.status === "queued") &&
        now - Date.parse(message.createdAt) < GROUP_STREAM_MS,
    ) ??
      false) ||
    awaitingFirstReply(data, now, shared)
  );
}

/**
 * The last line is still a person's: the server has queued it but no Bot has started yet. Bounded,
 * so a turn the server gave up on before any Bot started does not poll for ever. The transcript
 * draws "Thinking" under that line for as long as this holds (`group-chat.tsx`).
 *
 * Never in a shared conversation: a Bot answers there only when named, and its line is queued with
 * the message, so a person's line that is still the last one is one nobody was asked to answer.
 */
export function awaitingFirstReply(
  data: GroupConversation | undefined,
  now = Date.now(),
  shared = false,
) {
  const last = data?.messages.at(-1);
  return (
    !shared &&
    last !== undefined &&
    last.agentId === null &&
    now - Date.parse(last.createdAt) < GROUP_STREAM_MS
  );
}

export function sendGroupMessageMutationOptions(
  queryClient: QueryClient,
  channelId: string,
  signal?: AbortSignal,
) {
  // A message in an existing conversation can stop waiting when the person leaves.
  // Starting a group settles its first send separately, before deciding whether to discard it.
  const visit = signal ?? organizationSignal();
  return mutationOptions({
    mutationFn: async (input: {
      id: string;
      text: string;
      agentId: string | null;
      /** In a shared conversation, every Bot the person named; sent in place of one botId. */
      agentIds?: string[];
      /** In a shared conversation, the people the message @-mentions, whom the server notifies. */
      personIds?: string[];
      /**
       * In a shared conversation where the server takes them (`sharedConversationAttachments`), the
       * files the message carries: each uploaded to the conversation by the box and not yet sent.
       * Drawn on the message as it goes, under the ids the server keeps them under.
       */
      files?: SentFile[];
    }) => {
      signal?.throwIfAborted();
      const attachmentIds = input.files?.map((file) => file.attachmentId);
      const carried = attachmentIds?.length ? { attachmentIds } : {};
      const sent = await sendConversationMessage(
        organizationId(),
        channelId,
        input.agentIds && input.agentIds.length > 0
          ? {
              id: input.id,
              text: input.text,
              botIds: input.agentIds,
              ...mentionsBody(input.personIds),
              ...carried,
            }
          : {
              id: input.id,
              text: input.text,
              botId: input.agentId,
              ...mentionsBody(input.personIds),
              ...carried,
            },
        once(),
        {
          fallback: "Your message could not be sent to the group.",
          ...(signal ? { signal } : {}),
          // The cards this app draws, for the turns the server starts (lib/copilot/drawn-cards.ts).
          headers: drawnCardsHeaders(queryClient),
        },
      );
      signal?.throwIfAborted();
      /*
       * Held for a request waiting on the person (lib/requests/held-for.ts): not posted, so it is
       * taken off again below and its words go back in the box, while the request comes forward.
       */
      const held = heldForSent(sent);
      if (held) throw new HeldForRequestError(held);
    },
    /*
     * THE MESSAGE IS IN THE TRANSCRIPT FROM THE MOMENT IT IS SENT, as Claude and ChatGPT draw a sent
     * message, and "Thinking" with it (`awaitingFirstReply`). It used to appear only once the server
     * had taken it and the transcript had been read again: two round trips after Send, with the box
     * already empty. Written here under the id the server stores it under, so the line read back
     * takes its place without a move (TanStack Query's optimistic update through the cache).
     */
    onMutate: async (input) => {
      if (visit.aborted) return;
      const key = groupKeys.detail(channelId);
      await queryClient.cancelQueries({ queryKey: key });
      if (visit.aborted) return;
      const before = queryClient.getQueryData<GroupConversation>(key);
      if (before)
        queryClient.setQueryData<GroupConversation>(key, {
          ...before,
          messages: [
            ...before.messages,
            {
              id: input.id,
              channelId,
              ownerUserId:
                queryClient.getQueryData<AuthenticatedUser>(
                  authKeys.currentUser(),
                )?.id ?? "",
              agentId: null,
              text: input.text,
              status: "completed",
              createdAt: new Date().toISOString(),
              sending: true,
              ...(input.files?.length ? { files: input.files } : {}),
            },
          ],
        });
    },
    /*
     * Not sent: taken off again, and only it, so a read that landed meanwhile keeps what it brought.
     * Its words go back in the box, with why above it.
     */
    onError: (error, input) => {
      if (visit.aborted) return;
      queryClient.setQueryData<GroupConversation>(
        groupKeys.detail(channelId),
        (now) =>
          now && {
            ...now,
            messages: now.messages.filter(
              (line) => line.id !== input.id || !line.sending,
            ),
          },
      );
      noteSharedRefusal(queryClient, error);
    },
    // Read again behind the screen, which already shows the message (`in-background.ts`).
    onSettled: () => {
      if (visit.aborted) return;
      inBackground(
        queryClient.invalidateQueries({
          queryKey: groupKeys.detail(channelId),
        }),
      );
    },
  });
}

/**
 * The group's members changed: its next read reads them again, not only what is new.
 *
 * EVERY WRITE TO WHO IS IN IT CALLS THIS, a person's or a Bot's, added or taken out, and the owner
 * handed over. The reads made while a reply streams skip the members, so a write that only asked for
 * a read again left its list as it was until the reply ended: found on staging, a Bot added to a
 * fresh group while its first Bot was still thinking, and neither the People panel nor the head
 * count showed it until the page was opened again.
 *
 * AND SO DOES SOMEBODY ELSE'S: the conversation's events say when who is in it changed
 * (`membersChanged`, use-channel-events.ts), whoever changed it, a person or a Bot's tool, so every
 * other member's list and head count follow at once too.
 */
export function membersChanged(queryClient: QueryClient, channelId: string) {
  queryClient.setQueryData<GroupConversation>(
    groupKeys.detail(channelId),
    (now) => now && { ...now, membersReadAt: 0 },
  );
}

/** Start a group; the Bots answer in the order given. */
export function createGroupMutationOptions(
  queryClient: QueryClient,
  signal = organizationSignal(),
) {
  return mutationOptions({
    mutationFn: async (
      variables: string[] | { agentIds: string[]; key?: string },
    ): Promise<AgentChannel> => {
      // The write's own key, where a try again must get the group the first try made (`startTry`).
      const { agentIds, key } = Array.isArray(variables)
        ? { agentIds: variables, key: undefined }
        : variables;
      signal.throwIfAborted();
      const made = await createConversation(
        organizationId(),
        { botIds: agentIds, group: true },
        key ? { "Idempotency-Key": key } : once(),
        { signal, fallback: "The group could not be started." },
      );
      signal.throwIfAborted();
      return channelOf(made.conversation);
    },
    /*
     * Not waited for. A returned invalidation holds the mutation until every conversation list is
     * read again (TanStack Query waits on what `onSuccess` returns), and the group's first message
     * was sent only after that: a round trip, or a long list's every page, between Send and the Bots
     * starting. The lists catch up beside the send.
     */
    onSuccess: (made) => {
      if (signal.aborted) return;
      queryClient.setQueryData(channelKeys.detail(made.id), made);
      inBackground(
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}

/** The writes that add a person to one group, and those that take one out, read by its list. */
export const groupMemberWriteKeys = {
  add: (channelId: string) => ["groups", channelId, "add"] as const,
  remove: (channelId: string) => ["groups", channelId, "remove"] as const,
};

/** A person being added, as the typeahead found them. */
export type GroupPersonToAdd = {
  userId: string;
  email: string;
  name: string | null;
};

/**
 * Add a person who has signed in here to a group this person is in.
 *
 * IN THE LIST FROM THE PRESS, AND SAID TO BE ON THE WAY until the server has added them: the row is
 * drawn at once (TanStack Query's optimistic update through the cache) and its line says "Adding…"
 * while the write is out (`groupMemberWriteKeys.add`), so nobody reads them as in the group before
 * the server says so. A refusal takes that row out again, and only it, and the dialog says why. The
 * group is read again behind the screen either way.
 */
export function addGroupMemberMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  const key = groupKeys.detail(channelId);
  return mutationOptions({
    mutationKey: groupMemberWriteKeys.add(channelId),
    mutationFn: async (person: GroupPersonToAdd): Promise<AddedPerson> => {
      const added = await addConversationMember(
        organizationId(),
        channelId,
        { email: person.email },
        once(),
        { fallback: "That person could not be added." },
      );
      return {
        personId: added.personId,
        pending: added.status === "pending",
      };
    },
    /*
     * Their row takes the id the server gave them, and says they haven't signed in yet when they were
     * added as pending: somebody added by address alone was drawn under that address until now.
     */
    onSuccess: (added, person) => {
      queryClient.setQueryData<GroupConversation>(
        key,
        (now) =>
          now && {
            ...now,
            people: now.people.map((one) =>
              one.userId === person.userId
                ? {
                    ...one,
                    userId: added.personId,
                    ...(added.pending ? { status: "pending" as const } : {}),
                  }
                : one,
            ),
          },
      );
    },
    onMutate: async (person) => {
      await queryClient.cancelQueries({ queryKey: key });
      queryClient.setQueryData<GroupConversation>(
        key,
        (now) =>
          now &&
          (now.people.some((one) => one.userId === person.userId)
            ? now
            : {
                ...now,
                people: [...now.people, { ...person, creator: false }],
              }),
      );
    },
    onError: (error, person) => {
      queryClient.setQueryData<GroupConversation>(
        key,
        (now) =>
          now && {
            ...now,
            people: now.people.filter((one) => one.userId !== person.userId),
          },
      );
      noteSharedRefusal(queryClient, error);
    },
    // Read again once the last add in flight is settled, so a read can't take a later one's row away.
    onSettled: () => {
      if (
        queryClient.isMutating({
          mutationKey: groupMemberWriteKeys.add(channelId),
        }) === 1
      ) {
        // The members are read again with it, not only what is new.
        membersChanged(queryClient, channelId);
        inBackground(
          queryClient.invalidateQueries({ queryKey: key }),
          queryClient.invalidateQueries({ queryKey: channelKeys.all }),
        );
      }
    },
  });
}

/** What the server answered for a person added: their id, and whether they join at first sign-in. */
export type AddedPerson = { personId: string; pending: boolean };

/** At most this many people are in one shared conversation, pending people included. */
export const SHARED_PEOPLE_MAX = 50;

/**
 * Make somebody else in a shared conversation its owner: they take others out and stay while others
 * are in it, and the person who owned it may leave. Only the owner may; everyone in it then reads a
 * line saying who made whom the owner.
 *
 * THE OWNER MOVES ON THE SERVER'S ANSWER, never before: until then the person pressing still owns
 * it. The answer names the owner, so the list marks them at once, and the members, the transcript
 * (which carries the new line) and the conversation lists are read again behind the screen.
 */
export function setConversationOwnerMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  const key = groupKeys.detail(channelId);
  return mutationOptions({
    mutationFn: async (personId: string): Promise<string> =>
      (
        await setConversationOwner(
          organizationId(),
          channelId,
          { personId },
          once(),
          { fallback: "The owner could not be changed." },
        )
      ).personId,
    onSuccess: (owner) => {
      queryClient.setQueryData<GroupConversation>(
        key,
        (now) =>
          now && {
            ...now,
            people: now.people.map((one) => ({
              ...one,
              creator: one.userId === owner,
            })),
          },
      );
    },
    onError: (error) => noteSharedRefusal(queryClient, error),
    onSettled: () => {
      membersChanged(queryClient, channelId);
      inBackground(
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}

/**
 * Leave a group, or (its creator) take someone else out of it.
 *
 * STILL IN THE LIST UNTIL THE SERVER HAS TAKEN THEM OUT: until then they still read the whole
 * conversation, so their row stays, its button waiting (`groupMemberWriteKeys.remove`). They leave
 * the list on the server's answer, and the group and the conversation lists are read again behind
 * the screen. A refusal leaves the row as it was, and the dialog says why.
 */
export function removeGroupMemberMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  const key = groupKeys.detail(channelId);
  return mutationOptions({
    mutationKey: groupMemberWriteKeys.remove(channelId),
    mutationFn: async (userId: string) => {
      await removeConversationMember(
        organizationId(),
        channelId,
        userId,
        once(),
        { fallback: "That person could not be removed." },
      );
    },
    onSuccess: (_done, userId) => {
      queryClient.setQueryData<GroupConversation>(
        key,
        (now) =>
          now && {
            ...now,
            people: now.people.filter((one) => one.userId !== userId),
          },
      );
    },
    onSettled: () => {
      membersChanged(queryClient, channelId);
      inBackground(
        queryClient.invalidateQueries({ queryKey: key }),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}

/**
 * A shared conversation started with its Bots and its people, as the person's To: holds them.
 * `startedFrom` names the group or conversation it was started from, which stays as it was: the new
 * one copies none of what was said there.
 */
export function createSharedConversationMutationOptions(
  queryClient: QueryClient,
  signal = organizationSignal(),
) {
  return mutationOptions({
    mutationFn: async (input: {
      agentIds: string[];
      people: string[];
      startedFrom?: string;
      /** The write's own key, where a try again must get the conversation the first try made. */
      key?: string;
    }): Promise<AgentChannel> => {
      signal.throwIfAborted();
      const made = await createConversation(
        organizationId(),
        {
          botIds: input.agentIds,
          shared: true,
          people: input.people,
          ...(input.startedFrom ? { startedFrom: input.startedFrom } : {}),
        },
        input.key ? { "Idempotency-Key": input.key } : once(),
        { signal, fallback: "The shared conversation could not be started." },
      );
      signal.throwIfAborted();
      return channelOf(made.conversation);
    },
    onSuccess: () => {
      if (!signal.aborted)
        return queryClient.invalidateQueries({ queryKey: channelKeys.all });
    },
    // Refused as not offered: the person's offer is read again, so the screens stop offering it.
    onError: (error) => {
      if (!signal.aborted) noteSharedRefusal(queryClient, error);
    },
  });
}

/** The server refuses a shared conversation's operation to a person it isn't offered to. */
export const SHARED_CONVERSATIONS_OFF = "SHARED_CONVERSATIONS_OFF";
/** The server refuses to start with, or add, a person it doesn't offer shared conversations to. */
export const SHARED_CONVERSATION_PERSON_UNAVAILABLE =
  "SHARED_CONVERSATION_PERSON_UNAVAILABLE";
/** Only the person who asked a Bot may stop that turn, answer its question or approve its action. */
export const CONVERSATION_ONLY_ASKER = "CONVERSATION_ONLY_ASKER";
/**
 * Bot Admin: someone who may only read a shared conversation (its Bot's sharing gives them Read)
 * asked to post, reply, add someone or answer a Bot in it.
 */
export const CONVERSATION_READ_ONLY = "CONVERSATION_READ_ONLY";
/** A shared conversation already holds {@link SHARED_PEOPLE_MAX} people, pending ones included. */
export const CONVERSATION_PEOPLE_LIMIT = "CONVERSATION_PEOPLE_LIMIT";

/** Whether a member's access lets them only read: anything but `read_reply` that is set. */
export function readOnlyMember(
  person: Pick<GroupPerson, "access"> | undefined,
): boolean {
  return person?.access !== undefined && person.access !== "read_reply";
}

/**
 * What a shared conversation's row offers the reader (`me`): Leave, Remove and Make owner, only where the server
 * would do it. The rule is shared/people-actions.ts, the phone's too; this reads the web's people into it (the owner
 * is `creator`, pending is `status`).
 */
export function sharedRowOffers(
  person: GroupPerson,
  people: readonly GroupPerson[],
  me: string | undefined,
): RowOffers {
  return rowOffers(inConversation(person), people.map(inConversation), me);
}

/**
 * What a row offers in any conversation with people in it: a shared conversation's rule
 * ({@link sharedRowOffers}), or a plain group's as every release has drawn it, where whoever started
 * it takes others out, everyone else may leave, and nobody is made the owner.
 */
export function groupRowOffers(
  person: GroupPerson,
  people: readonly GroupPerson[],
  me: string | undefined,
  shared: boolean,
): RowOffers {
  if (shared) return sharedRowOffers(person, people, me);
  const reader = people.find((one) => one.userId === me);
  if (me === undefined || !reader)
    return { leave: false, remove: false, makeOwner: false };
  return person.userId === me
    ? { leave: !reader.creator, remove: false, makeOwner: false }
    : { leave: false, remove: reader.creator, makeOwner: false };
}

function inConversation(person: GroupPerson): PersonInConversation {
  return {
    id: person.userId,
    owner: person.creator === true,
    pending: person.status === "pending",
    ...(person.access ? { access: person.access } : {}),
  };
}

/**
 * A shared conversation's failure in the person's words, by the server's code, never its bare
 * refusal: the refusals that mean "not offered" are a state the person can act on, not an error.
 */
export function sharedFailureSaid(
  error: { readonly message: string } | null | undefined,
): ReactNode {
  return sharedRefusalSaid(error) ?? failureSaid(error);
}

/**
 * A shared conversation's own sentence for a refusal of its own, by the server's code; undefined for
 * anything else. A send's failure says these where the send-refusal table has none (`unsentSaid`).
 */
export function sharedRefusalSaid(error: unknown): string | undefined {
  if (!(error instanceof ClientError)) return undefined;
  if (error.code === SHARED_CONVERSATION_PERSON_UNAVAILABLE)
    return "Shared conversations aren't available to that person yet.";
  if (error.code === SHARED_CONVERSATIONS_OFF)
    return "Shared conversations aren't available to you right now.";
  if (error.code === CONVERSATION_ONLY_ASKER)
    return "Only the person who asked that Bot can do this.";
  if (error.code === CONVERSATION_READ_ONLY)
    return "You can read this conversation, but not post in it.";
  if (error.code === CONVERSATION_PEOPLE_LIMIT)
    return `A conversation holds at most ${SHARED_PEOPLE_MAX} people. Nobody was added.`;
  return undefined;
}

/** A conversation's request answered not found: the person was taken out of it, or it went away. */
function goneFor(error: unknown): boolean {
  return error instanceof ClientError && error.status === 404;
}

/*
 * TAKEN OUT WHILE IT WAS OPEN. A request the open conversation makes in the background (saying
 * the person has it open, saying they are typing) answered "not found": they were taken out of it,
 * or it was deleted. Its transcript is read again, which answers the same, and the screen says they
 * no longer have access, as Slack and Teams do at once, rather than going on showing what was read
 * before. Found in the shared conversations end-to-end run: Ines was taken out with the
 * conversation open, and her page kept showing it.
 */
export function readAgainIfGone(
  queryClient: QueryClient,
  channelId: string,
  error: unknown,
): void {
  if (goneFor(error))
    inBackground(
      queryClient.invalidateQueries({
        queryKey: groupKeys.detail(channelId),
        exact: true,
      }),
    );
}

/**
 * After a refusal as not offered, read the person's offer again so nothing offers it any more.
 *
 * After a refusal as read only, read the conversation's members again (and the conversation): the
 * person's level was lowered while it was open, so the box gives way to the read-only line at
 * once, for every write that can be refused so (a message, an answer, a Stop, adding someone),
 * rather than each refusal being a fresh error under a box that keeps offering to send.
 */
export function noteSharedRefusal(queryClient: QueryClient, error: unknown) {
  if (!(error instanceof ClientError)) return;
  if (error.code === SHARED_CONVERSATIONS_OFF)
    inBackground(
      queryClient.invalidateQueries({
        queryKey: [...deploymentKeys.all, "shared-conversations"],
      }),
    );
  if (error.code === CONVERSATION_READ_ONLY) {
    queryClient.setQueriesData<GroupConversation>(
      { queryKey: ["groups"] },
      (now) =>
        now && typeof now === "object" && "membersReadAt" in now
          ? { ...now, membersReadAt: 0 }
          : now,
    );
    inBackground(
      queryClient.invalidateQueries({ queryKey: ["groups"] }),
      queryClient.invalidateQueries({ queryKey: channelKeys.all }),
    );
  }
}

/** What a member needs to follow one Bot's running turn in a shared conversation on the gateway. */
export type SharedTurnJoin = {
  joinToken: string;
  clientUrl: string;
  topic: string;
};

/** A Bot's first run here hadn't begun after every wait: its turn grows by the transcript's reads. */
export class TurnNotStartedError extends Error {
  constructor() {
    super("This Bot's turn hasn't started yet.");
    this.name = "TurnNotStartedError";
  }
}

/**
 * A join token for one Bot's thread in a shared conversation (createConversationJoinToken with
 * `botId`). Asked for afresh for every connection: a token opens one socket. Asked for only once the
 * Bot's thread has a run (getConversationRunStatus with `botId`, shared/live-join.ts): a first
 * turn's line is running a moment before its run begins, and a token asked for then was refused
 * (409) and the turn never followed live (SEEN IN REAL USE). `waits` between reads
 * of the status, short in a test.
 */
export function joinSharedTurnMutationOptions(
  channelId: string,
  waits: readonly number[] = FIRST_RUN_WAITS_MS,
) {
  return mutationOptions({
    mutationFn: async (botId: string): Promise<SharedTurnJoin> => {
      const ready = await threadReady(
        () => getConversationRunStatus(organizationId(), channelId, { botId }),
        waits,
      );
      if (!ready) throw new TurnNotStartedError();
      const joined = await createConversationJoinToken(
        organizationId(),
        channelId,
        once(),
        { botId },
        { fallback: "Couldn't follow this reply live." },
      );
      return {
        joinToken: joined.joinToken,
        clientUrl: joined.realtime.clientUrl,
        topic: joined.realtime.topic,
      };
    },
  });
}

/** Everything a write to a shared conversation changes: its transcript and what it waits for. */
const settleShared = (queryClient: QueryClient, channelId: string) =>
  Promise.all([
    queryClient.invalidateQueries({ queryKey: groupKeys.detail(channelId) }),
    queryClient.invalidateQueries({ queryKey: groupKeys.waits(channelId) }),
  ]);

/**
 * Stop a Bot's turn, or cancel one still waiting for its Bot. A turn that has just ended is not an
 * error: the next read shows it finished.
 */
export function stopTurnMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (messageId: string): Promise<void> => {
      try {
        await stopConversationTurn(
          organizationId(),
          channelId,
          messageId,
          once(),
          { fallback: "That reply could not be stopped." },
        );
      } catch (error) {
        if (
          error instanceof ClientError &&
          error.code === "CONVERSATION_TURN_OVER"
        )
          return;
        throw error;
      }
    },
    onSettled: () => settleShared(queryClient, channelId),
    onError: (error) => noteSharedRefusal(queryClient, error),
  });
}

/**
 * Share with the chat, or Keep to me, on an answer from the person's own apps: theirs to decide,
 * and only theirs (the server refuses anyone else, CONVERSATION_ONLY_ASKER). The line the server
 * answers is written into the transcript at once, so the buttons go as the press lands.
 */
export function sharePrivateAnswerMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (variables: {
      messageId: string;
      decision: "share" | "keep";
    }): Promise<GroupMessage> =>
      groupMessageOf(
        channelId,
        await sharePrivateAnswer(
          organizationId(),
          channelId,
          variables.messageId,
          { decision: variables.decision },
          once(),
          { fallback: "That answer could not be shared." },
        ),
      ),
    onSuccess: (line) => {
      queryClient.setQueryData<GroupConversation>(
        groupKeys.detail(channelId),
        (held) =>
          held && {
            ...held,
            messages: held.messages.map((message) =>
              message.id === line.id ? line : message,
            ),
          },
      );
      inBackground(settleShared(queryClient, channelId));
    },
    onError: (error) => noteSharedRefusal(queryClient, error),
  });
}

/** Add a Bot the person may use. Everyone in the conversation can ask it from then on. */
export function addGroupBotMutationOptions(
  queryClient: QueryClient,
  channelId: string,
  signal?: AbortSignal,
) {
  const visit = signal ?? organizationSignal();
  return mutationOptions({
    mutationFn: async (botId: string) => {
      signal?.throwIfAborted();
      await addConversationBot(organizationId(), channelId, { botId }, once(), {
        ...(signal ? { signal } : {}),
        fallback: "That Bot could not be added.",
      });
      signal?.throwIfAborted();
    },
    onError: (error) => {
      if (!visit.aborted) noteSharedRefusal(queryClient, error);
    },
    onSettled: () => {
      if (visit.aborted) return;
      return botsChanged(queryClient, channelId);
    },
  });
}

/** A Bot added or taken out: the members are read again with the transcript, running reply or not. */
function botsChanged(queryClient: QueryClient, channelId: string) {
  membersChanged(queryClient, channelId);
  return Promise.all([
    settleShared(queryClient, channelId),
    queryClient.invalidateQueries({ queryKey: channelKeys.detail(channelId) }),
  ]);
}

/** Take a Bot out: the person who started the conversation, or the Bot's owner. */
export function removeGroupBotMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (botId: string) => {
      await removeConversationBot(organizationId(), channelId, botId, once(), {
        fallback: "That Bot could not be taken out.",
      });
    },
    onError: (error) => noteSharedRefusal(queryClient, error),
    onSettled: () => botsChanged(queryClient, channelId),
  });
}

/**
 * A question or an approval a shared conversation's Bot waits on, as anyone in it reads it.
 * `askedFor` is the person who asked the Bot: only they can answer or decide it.
 */
export type SharedWait = {
  kind: string;
  messageId: string | null;
  botId: string;
  askedFor: string;
  question?: Question;
  approval?: Approval;
};

/** What a shared conversation's Bots wait for, read again while its transcript is `live`. */
export function sharedWaitsQueryOptions(channelId: string, live = false) {
  return queryOptions({
    queryKey: groupKeys.waits(channelId),
    queryFn: async ({ signal }): Promise<SharedWait[]> => {
      const page = await listConversationWaits(
        organizationId(),
        channelId,
        { limit: 100 },
        {
          signal,
          fallback: "What this conversation waits for could not be loaded.",
        },
      );
      return page.waits as SharedWait[];
    },
    refetchInterval: live ? 1_500 : false,
  });
}

/**
 * Answer a Bot's question in a shared conversation, as the person who asked that Bot. Answered
 * already (another tab of theirs got there first) is not an error: the next read shows it answered.
 */
export function respondSharedQuestionMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (input: { questionId: string; response: string }) => {
      await alreadyAnsweredIsDone(
        respondToConversationQuestion(
          organizationId(),
          channelId,
          input.questionId,
          { response: input.response },
          once(),
          { fallback: "Your answer could not be sent." },
        ),
      );
    },
    onSettled: () => settleShared(queryClient, channelId),
    onError: (error) => noteSharedRefusal(queryClient, error),
  });
}

/**
 * Allow once, or refuse, what a Bot holds for approval in a shared conversation, as the person who
 * asked that Bot. Decided already is not an error, as for an answer.
 */
export function decideSharedApprovalMutationOptions(
  queryClient: QueryClient,
  channelId: string,
) {
  return mutationOptions({
    mutationFn: async (input: {
      approvalId: string;
      decision: "allow" | "deny";
    }) => {
      await alreadyAnsweredIsDone(
        decideConversationApproval(
          organizationId(),
          channelId,
          input.approvalId,
          { decision: input.decision },
          once(),
          { fallback: "Your answer could not be sent." },
        ),
      );
    },
    onSettled: () => settleShared(queryClient, channelId),
    onError: (error) => noteSharedRefusal(queryClient, error),
  });
}

/** A wait someone already answered or decided reads as done: the next read shows it so. */
async function alreadyAnsweredIsDone(write: Promise<unknown>): Promise<void> {
  try {
    await write;
  } catch (error) {
    if (
      error instanceof ClientError &&
      error.code === "CONVERSATION_WAIT_ANSWERED"
    )
      return;
    throw error;
  }
}
