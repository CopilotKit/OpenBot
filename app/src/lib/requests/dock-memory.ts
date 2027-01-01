import { localStore } from "@openbot/shared/browser-storage";
import { signedInPersonId } from "@/lib/auth/signed-in-person";
import { currentOrganizationId } from "@/lib/organizations/current";

/**
 * The request each conversation showed in the decision dock, kept in this browser for the person, so
 * a conversation opened again opens on it. Never written until the organization and the person are
 * known: it is theirs. (Later is the server's, per version; a reply begun to a request is a draft of
 * its own, `replyDraftKey`.)
 *
 * With it, `seen`: when the newest request the dock had counted then was raised. Opening the chat
 * again, a request it asked after that was asked while the person was away, and comes first
 * (dock-order.ts); one they had counted already leaves the dock on what it showed (R45, R46).
 */

const SELECTED = "openbot:dock-selected:";
const REPLY = "request-reply:";

export type DockMemory = { id: string; seen: number | null };

function key(conversationId: string): string | undefined {
  const organization = currentOrganizationId();
  const person = signedInPersonId();
  if (!organization || !person) return undefined;
  return `${SELECTED}${encodeURIComponent(organization)}:${encodeURIComponent(person)}:${encodeURIComponent(conversationId)}`;
}

/** What was kept: JSON now; a bare id from an earlier build, with nothing said of what it had counted. */
function parse(kept: string | null): DockMemory | null {
  if (!kept) return null;
  if (!kept.startsWith("{")) return { id: kept, seen: null };
  try {
    const value = JSON.parse(kept) as { id?: unknown; seen?: unknown };
    return typeof value.id === "string"
      ? {
          id: value.id,
          seen: typeof value.seen === "number" ? value.seen : null,
        }
      : null;
  } catch {
    return null;
  }
}

/** What `conversationId` showed the last time it was open here. */
export function rememberedSelection(conversationId: string): DockMemory | null {
  const name = key(conversationId);
  if (!name) return null;
  try {
    return parse(localStore().getItem(name));
  } catch {
    return null;
  }
}

export function rememberSelection(
  conversationId: string,
  id: string | null,
  seen: number | null = null,
) {
  const name = key(conversationId);
  if (!name) return;
  try {
    if (id === null) {
      localStore().removeItem(name);
      return;
    }
    const value = JSON.stringify({ id, seen });
    // Written only when it changes: a render that keeps it writes nothing.
    if (localStore().getItem(name) === value) return;
    localStore().setItem(name, value);
  } catch {
    /* Storage full or turned off: the dock opens on the newest request. */
  }
}

/** When the newest of the requests the dock counts was raised: what `seen` keeps. */
export function newestCounted(
  items: readonly { id: string; at: number }[],
  counted: ReadonlySet<string>,
): number | null {
  let newest: number | null = null;
  for (const item of items)
    if (counted.has(item.id) && (newest === null || item.at > newest))
      newest = item.at;
  return newest;
}

/**
 * Where the composer keeps a reply begun to one version of a request, apart from the conversation's
 * own draft: a changed request is a new decision, and words written to the old one are never sent to
 * it.
 */
export const replyDraftKey = (
  botId: string,
  requestId: string,
  version: number,
) => `${REPLY}${botId}:${requestId}@${version}`;

/** Whether a composer's draft is a reply to a request (`replyDraftKey`). */
export const isReplyDraftKey = (draftKey: string) => draftKey.startsWith(REPLY);
