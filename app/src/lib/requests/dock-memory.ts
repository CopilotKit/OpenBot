import { localStore } from "@openbot/shared/browser-storage";
import { signedInPersonId } from "@/lib/auth/signed-in-person";
import { currentOrganizationId } from "@/lib/organizations/current";

/**
 * The request each conversation had selected in the decision dock, kept in this browser for the
 * person, so a conversation opened again opens on it. Never written until the organization and the
 * person are known: it is theirs. (Later is the server's, per version; a reply begun to a request is a
 * draft of its own, `replyDraftKey`.)
 */

const SELECTED = "openbot:dock-selected:";
const REPLY = "request-reply:";

function key(conversationId: string): string | undefined {
  const organization = currentOrganizationId();
  const person = signedInPersonId();
  if (!organization || !person) return undefined;
  return `${SELECTED}${encodeURIComponent(organization)}:${encodeURIComponent(person)}:${encodeURIComponent(conversationId)}`;
}

/** The request `conversationId` had selected the last time it was open here. */
export function rememberedSelection(conversationId: string): string | null {
  const name = key(conversationId);
  if (!name) return null;
  try {
    return localStore().getItem(name);
  } catch {
    return null;
  }
}

export function rememberSelection(conversationId: string, id: string | null) {
  const name = key(conversationId);
  if (!name) return;
  try {
    // Written only when the selection changes: a render that keeps it writes nothing.
    if (localStore().getItem(name) === id) return;
    if (id === null) localStore().removeItem(name);
    else localStore().setItem(name, id);
  } catch {
    /* Storage full or turned off: the dock opens on the newest request. */
  }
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
