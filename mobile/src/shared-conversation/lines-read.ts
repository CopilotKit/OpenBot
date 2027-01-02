/**
 * A shared conversation's lines as its screen reads them (./use-shared.ts `useSharedLines`): the newest page, then only
 * what is new (../newest-messages.ts), read again whole once somebody who was in it is in it no more.
 *
 * A read of only what is new answers nothing about the lines before it, so what those lines said of who wrote them
 * stayed as it was read: a person who since deleted their account kept the id a fresh load no longer gives (it reads
 * their lines with no sender), and the open screen said "Someone who left" where a reload said "Deleted user". The
 * held lines remember who was in it when they were read (`readWith`); whoever left, was taken out or deleted their
 * account, the next read reads the newest page whole (`someoneLeft`, the rule the web app's group read keeps too).
 */
import type { ConversationMember } from "../api/generated/model";
import { type MessagesPage, readNewestPage } from "../newest-messages";
import { someoneLeft } from "../shared-copy/conversation-names";

/** The lines held, with who was in the conversation (people and Bots, by id) when they were read. */
export type LinesPage = MessagesPage & { readWith?: readonly string[] };

/** Who is in it, by id, or undefined before the members are read. */
export function memberIds(
  members: readonly ConversationMember[] | undefined,
): string[] | undefined {
  return members?.map((member) => member.id);
}

/** Whether the members read now show somebody gone since `held` was read. */
export function linesOutOfDate(
  held: LinesPage | undefined,
  members: readonly ConversationMember[] | undefined,
): boolean {
  const now = memberIds(members);
  return (
    held?.readWith !== undefined &&
    now !== undefined &&
    someoneLeft(held.readWith, now)
  );
}

/** The lines, given what is held of them and who is in it now, as read. */
export async function readSharedLines(
  channelId: string,
  limit: number,
  held: LinesPage | undefined,
  members: readonly ConversationMember[] | undefined,
): Promise<LinesPage> {
  const page = await readNewestPage(
    channelId,
    { limit },
    linesOutOfDate(held, members) ? undefined : held,
  );
  const readWith = memberIds(members) ?? held?.readWith;
  return readWith ? { ...page, readWith } : page;
}
