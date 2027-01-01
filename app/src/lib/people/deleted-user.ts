/**
 * A person who deleted their account, wherever something of theirs outlives them.
 *
 * What they said in conversations others are in, and what they did in an organization, stays: it
 * is the organization's. It no longer names them, as GitHub's ghost does. The server takes their
 * name off in one of two ways, and both read "Deleted user" here:
 *
 * - a message of theirs has no sender any more (its person is null);
 * - a record that said who did something says a pseudonym instead, `deleted-user:` and a hash that
 *   is the same for all of one person's rows (the audit trail, who asked, who granted).
 *
 * The words and the pseudonym rule live once in shared/conversation-names.ts, which OpenBot Mobile
 * reads too, so both apps name a deleted person alike.
 */
import { DELETED_USER } from "@openbot/shared/conversation-names";

export {
  DELETED_USER,
  isDeletedUser,
} from "@openbot/shared/conversation-names";

/**
 * The words a person is shown by where something they did or said is shown: their name, their
 * address when they have no name, and "Deleted user" when there is neither any more.
 */
export function personLabel(
  person: { name?: string | null; email?: string | null } | null | undefined,
): string {
  return person?.name?.trim() || person?.email?.trim() || DELETED_USER;
}
