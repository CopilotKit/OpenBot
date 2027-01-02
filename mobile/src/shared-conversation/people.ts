/**
 * A shared conversation's people and Bots, read and changed: the member list under the key the conversation screen
 * reads it by, so both screens share one copy; the organization's people found as a name is typed; and the writes that
 * add or take out a person or a Bot, hand it over to a new owner, and start a shared conversation, as the web app's (app/src/lib/groups.ts) make
 * them.
 *
 * Every write that a server not offering shared conversations to the person refuses tells ./offered.ts, so the screens
 * stop offering them (`noteSharedRefusal`).
 */
import { ApiError, everyPage, ORGANIZATION_ID } from "../api";
import {
  addConversationBot,
  addConversationMember,
  createConversation,
  listConversationMembers,
  removeConversationBot,
  removeConversationMember,
  setConversationOwner,
} from "../api/generated/conversations/conversations";
import type {
  ConversationMember,
  CreateConversationRequest,
  OrganizationMember,
} from "../api/generated/model";
import { listOrganizationMembers } from "../api/generated/organizations/organizations";
import { KINDS } from "../queries";
import { queryClient, readAgain } from "../query-client";
import { pressSaid } from "../unsent";
import { noteSharedRefusal } from "./offered";
import { PEOPLE_OFFERED } from "./people-rules";

/** Where a conversation's people and Bots are held: under the conversation, so its activity reads them again. */
export function membersKey(channelId: string) {
  return [...KINDS.conversations, channelId, "members"] as const;
}

/** Every person and Bot in a conversation, every page, as the conversation screen reads them. */
export function membersQuery(channelId: string) {
  return {
    queryKey: membersKey(channelId),
    queryFn: () =>
      everyPage(
        (page) => listConversationMembers(ORGANIZATION_ID, channelId, page),
        (page) => page.members,
      ),
  };
}

/**
 * The organization's people whose name or address matches what was typed, best first: the server's search, so nobody
 * outside it is found. One page of {@link PEOPLE_OFFERED}. Not a kind the socket names; what was found is kept a short
 * while, so the same search typed again is answered from it.
 */
export function peopleSearchQuery(search: string) {
  return {
    queryKey: ["organizationPeople", "search", search] as const,
    queryFn: async (): Promise<OrganizationMember[]> =>
      (
        await listOrganizationMembers(ORGANIZATION_ID, {
          ...(search ? { search } : {}),
          limit: PEOPLE_OFFERED,
        })
      ).members,
    staleTime: 30_000,
  };
}

/** A person being added, as the search found them. */
export type PersonToAdd = {
  userId: string;
  email: string;
  name: string | null;
};

/** How many adds are out for each conversation: it is read again once the last one is settled. */
const addsOut = new Map<string, number>();

/**
 * Add somebody to the conversation. IN THE LIST FROM THE PRESS: their row is drawn at once, and the screen says
 * "Adding…" on it until the server answers, so nobody reads them as in before the server says so. A refusal takes
 * that row out again, and only it. The members are read again once the last add out is settled, so one read can't
 * take a later add's row away.
 */
export async function addPerson(
  channelId: string,
  person: PersonToAdd,
): Promise<void> {
  const key = membersKey(channelId);
  addsOut.set(channelId, (addsOut.get(channelId) ?? 0) + 1);
  await queryClient.cancelQueries({ queryKey: key, exact: true });
  queryClient.setQueryData<ConversationMember[]>(key, (now) =>
    now && !now.some((one) => one.kind === "person" && one.id === person.userId)
      ? [
          ...now,
          {
            kind: "person",
            id: person.userId,
            name: person.name,
            email: person.email,
            creator: false,
          },
        ]
      : now,
  );
  try {
    await addConversationMember(ORGANIZATION_ID, channelId, {
      email: person.email,
    });
  } catch (error) {
    queryClient.setQueryData<ConversationMember[]>(key, (now) =>
      now?.filter(
        (one) => !(one.kind === "person" && one.id === person.userId),
      ),
    );
    noteSharedRefusal(error);
    throw error;
  } finally {
    const left = (addsOut.get(channelId) ?? 1) - 1;
    if (left > 0) addsOut.set(channelId, left);
    else {
      addsOut.delete(channelId);
      readAgain(key);
    }
  }
}

/**
 * Leave, or (its starter) take somebody out. STILL IN THE LIST UNTIL THE SERVER HAS TAKEN THEM OUT: until then they
 * still read the whole conversation, so their row stays, its button waiting. They leave the list on the server's
 * answer, and the conversation's members and the Chats list are read again.
 */
export async function removePerson(
  channelId: string,
  userId: string,
): Promise<void> {
  const key = membersKey(channelId);
  try {
    await removeConversationMember(ORGANIZATION_ID, channelId, userId);
  } catch (error) {
    noteSharedRefusal(error);
    throw error;
  } finally {
    readAgain(key, [...KINDS.conversations, "list"]);
  }
  queryClient.setQueryData<ConversationMember[]>(key, (now) =>
    now?.filter((one) => !(one.kind === "person" && one.id === userId)),
  );
}

/**
 * Make somebody else in a shared conversation its owner, as the web app's `setConversationOwnerMutationOptions`
 * (app/src/lib/groups.ts) does: they take others out and stay while others are in it, and the person who owned it stays
 * as anyone else and may leave. Only the owner may; everyone in it then reads a line saying who made whom the owner.
 *
 * THE OWNER MOVES ON THE SERVER'S ANSWER, never before: until then the person pressing still owns it. The answer names
 * the owner, so the list marks them at once, and the conversation (its members and the transcript, which carries the
 * new line) and the Chats list are read again behind the screen, refused or not.
 */
export async function setOwner(
  channelId: string,
  personId: string,
): Promise<void> {
  try {
    const owner = await setConversationOwner(ORGANIZATION_ID, channelId, {
      personId,
    });
    queryClient.setQueryData<ConversationMember[]>(
      membersKey(channelId),
      (now) =>
        now?.map((one) =>
          one.kind === "person"
            ? { ...one, creator: one.id === owner.personId }
            : one,
        ),
    );
  } catch (error) {
    noteSharedRefusal(error);
    throw error;
  } finally {
    readAgain(
      [...KINDS.conversations, channelId],
      [...KINDS.conversations, "list"],
    );
  }
}

/** Bring in a Bot the person may use: everyone in the conversation can ask it from then on. */
export async function addBot(channelId: string, botId: string): Promise<void> {
  try {
    await addConversationBot(ORGANIZATION_ID, channelId, { botId });
  } catch (error) {
    noteSharedRefusal(error);
    throw error;
  } finally {
    readAgain(membersKey(channelId), [...KINDS.conversations, channelId]);
  }
}

/** Take a Bot out: the person who started the conversation, or the Bot's owner, while another Bot stays. */
export async function removeBot(
  channelId: string,
  botId: string,
): Promise<void> {
  try {
    await removeConversationBot(ORGANIZATION_ID, channelId, botId);
  } catch (error) {
    noteSharedRefusal(error);
    throw error;
  } finally {
    readAgain(membersKey(channelId), [...KINDS.conversations, channelId]);
  }
}

/**
 * Start a shared conversation with the Bots and people To: holds (`startPlan`'s body), from the conversation it was
 * started from when there is one, which stays as it is. Answers the new conversation's id; the Chats list is read
 * again.
 */
export async function startShared(
  body: CreateConversationRequest,
): Promise<string> {
  try {
    const { conversation } = await createConversation(ORGANIZATION_ID, body);
    readAgain([...KINDS.conversations, "list"]);
    return conversation.id;
  } catch (error) {
    noteSharedRefusal(error);
    throw error;
  }
}

/** A failure as the person reads it: an ApiError's code and words, or the words given for anything else. */
export function failureOf(
  error: unknown,
  fallback: string,
): { code?: string; message: string } {
  if (error instanceof ApiError)
    return {
      ...(error.code ? { code: error.code } : {}),
      message: pressSaid(error, fallback),
    };
  return { message: pressSaid(error, fallback) };
}
