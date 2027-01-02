/**
 * A SUBTHREAD'S OWN CHANGES FROM ITS MENUS: rename, delete, leave, and move to another Bot. The phone's copy of the
 * web app's conversation mutations (app/src/lib/channels/mutations.ts) through the generated client, the same server
 * operations with the same answers:
 *
 * - Rename: updateConversation's title; an empty name gives it back to OpenBot to write. Only its starter may.
 * - Delete: deleteConversation. Where other people are in it, only the person leaves; they keep it.
 * - Leave: removeConversationMember with the person's own id, as the People sheet's Leave.
 * - Move to…: updateConversation's botId, with one key per pick, so a pick sent again is carried once.
 *
 * Each writes its answer into every list the phone holds at once (a deleted or left subthread leaves them), then reads
 * them again behind the screen. A refusal throws with the server's own words.
 */
import * as Crypto from "expo-crypto";
import { ORGANIZATION_ID } from "../api";
import {
  deleteConversation,
  updateConversation,
} from "../api/generated/conversations/conversations";
import type {
  ConversationResponse,
  ConversationSummary,
} from "../api/generated/model";
import { patchShowing } from "../newest-pages";
import { KINDS, queries } from "../queries";
import { queryClient, readAgain } from "../query-client";
import { removePerson } from "../shared-conversation/people";

type Items = { items: ConversationSummary[] };

/** The pages a held list keeps: a newest page (`{ items }`, ./newest-pages.ts) or pages read in turn (`{ pages }`). */
function pagesOf(held: unknown): Items[] {
  const pages = (held as { pages?: unknown } | undefined)?.pages;
  const all = Array.isArray(pages) ? pages : [held];
  return all.filter((page): page is Items =>
    Array.isArray((page as { items?: unknown } | undefined)?.items),
  );
}

/**
 * A subthread as the lists the phone holds have it, for what its bar menu offers (who started it, pinned, archived, a
 * task's): the conversation's own read doesn't carry those. Undefined when no list holds it.
 */
export function heldSummary(id: string): ConversationSummary | undefined {
  for (const [, held] of queryClient.getQueriesData<unknown>({
    queryKey: KINDS.conversations,
  }))
    for (const page of pagesOf(held)) {
      const found = page.items.find((item) => item?.id === id);
      if (found) return found;
    }
  return undefined;
}

/**
 * Write a change to one subthread, or take it out (`null`), in every list the phone holds: the lists on screen with the
 * older pages read by hand (so a deleted one is never kept as pushed down), and every page held.
 */
export function patchHeld(
  id: string,
  change: Partial<ConversationSummary> | null,
): void {
  const edit = (items: readonly ConversationSummary[]) =>
    change === null
      ? items.filter((one) => one.id !== id)
      : items.map((one) => (one.id === id ? { ...one, ...change } : one));
  patchShowing(KINDS.conversations, (items) =>
    edit(items as readonly ConversationSummary[]),
  );
  queryClient.setQueriesData<unknown>(
    { queryKey: KINDS.conversations },
    (held: unknown) => {
      if (
        !pagesOf(held).some((page) => page.items.some((one) => one.id === id))
      )
        return held;
      const pages = (held as { pages?: unknown[] }).pages;
      if (Array.isArray(pages))
        return {
          ...(held as object),
          pages: pages.map((page) =>
            Array.isArray((page as Partial<Items>).items)
              ? { ...(page as Items), items: edit((page as Items).items) }
              : page,
          ),
        };
      return { ...(held as Items), items: edit((held as Items).items) };
    },
  );
}

/** The lists and searches, read again behind the screen for what the server made of a change. */
function readListsAgain() {
  readAgain(
    [...KINDS.conversations, "list"],
    [...KINDS.conversations, "search"],
  );
}

/** Name a subthread, or clear the name (empty) so OpenBot writes it again. */
export async function renameSubthread(id: string, typed: string) {
  const name = typed.trim();
  await updateConversation(
    ORGANIZATION_ID,
    id,
    { title: name || null },
    { headers: { "Idempotency-Key": Crypto.randomUUID() } },
  );
  // A name given is what the row says from now on; a name cleared waits for the server's words.
  if (name) patchHeld(id, { summary: name });
  readListsAgain();
  readAgain(queries.conversation(id).queryKey);
}

/** Pin or unpin it, the person's own, from its bar's menu as from its row's. */
export async function pinSubthread(id: string, pinned: boolean) {
  const saved = await updateConversation(ORGANIZATION_ID, id, { pinned });
  patchHeld(id, { pinned: saved.pinned ?? pinned });
  readListsAgain();
}

/** Archive or unarchive it, the person's own: it stops no work and leaves every member in it. */
export async function archiveSubthread(id: string, archived: boolean) {
  const saved = await updateConversation(ORGANIZATION_ID, id, { archived });
  patchHeld(id, {
    archivedAt: saved.archived
      ? (saved.archivedAt ?? new Date().toISOString())
      : null,
  });
  readListsAgain();
}

/** Delete a subthread, as the person's: it leaves every list at once. */
export async function deleteSubthread(id: string) {
  await deleteConversation(ORGANIZATION_ID, id, undefined, {
    headers: { "Idempotency-Key": Crypto.randomUUID() },
  });
  patchHeld(id, null);
  readListsAgain();
}

/** Leave a group subthread somebody else started: the person's own member row goes, and so does the subthread. */
export async function leaveSubthread(id: string, me: string) {
  await removePerson(id, me);
  patchHeld(id, null);
  readListsAgain();
}

/**
 * Carry a subthread on with another Bot. `key` is the pick's, so the same pick sent again is answered as the first and
 * never carried twice. The conversation's screen takes its new Bot and thread from the answer at once.
 */
export async function moveSubthread(id: string, botId: string, key: string) {
  const changed = await updateConversation(
    ORGANIZATION_ID,
    id,
    { botId },
    { headers: { "Idempotency-Key": key } },
  );
  const { botIds, threadId, name } = changed;
  if (botIds && threadId) {
    queryClient.setQueryData<ConversationResponse>(
      queries.conversation(id).queryKey,
      (held) =>
        held && {
          ...held,
          conversation: {
            ...held.conversation,
            botIds,
            threadId,
            ...(name === undefined ? {} : { name }),
          },
        },
    );
    patchHeld(id, {
      botIds,
      threadId,
      ...(name === undefined ? {} : { name }),
    });
  }
  readListsAgain();
  readAgain(queries.conversation(id).queryKey);
  return changed;
}
