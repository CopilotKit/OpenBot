/**
 * Finding where a notification or a conversation lives, against this OpenBot (./where-it-lives.ts says why and how).
 * A conversation is asked of one organization by naming it in the address, so asking another of the person's
 * organizations moves nothing: the person keeps working where they were until the app switches.
 */
import { useEffect, useState } from "react";
import { ApiError, chooseOrganization, organizationChoices } from "./api";
import { getConversation } from "./api/generated/conversations/conversations";
import { type WhereDeps, whereConversationIs } from "./where-it-lives";

export const whereDeps: WhereDeps = {
  choices: organizationChoices,
  async holds(organizationId, channelId) {
    try {
      await getConversation(organizationId, channelId);
      return true;
    } catch (error) {
      if (error instanceof ApiError && error.status === 404) return false;
      throw error;
    }
  },
};

/**
 * A conversation the screen couldn't read (`lost`), from a notification, a link or a list read before it went: looked
 * for in the person's other organizations, and when one holds it the person works there from now on, so the screen
 * reads it again and shows it. Found in none, it was deleted: "gone", and the screen says so. Found where the person
 * already works (it came back, or the read failed for another reason), `readAgain` reads it again. Unable to ask
 * (offline), nothing is concluded and the screen shows its error as it is.
 */
export function useLostConversation(
  channelId: string,
  lost: boolean,
  readAgain: () => Promise<void>,
): "gone" | null {
  const [gone, setGone] = useState<string | null>(null);
  useEffect(() => {
    if (!lost || !channelId) return;
    let live = true;
    void whereConversationIs(channelId, whereDeps)
      .then(async (where) => {
        if (!live) return;
        if (where.kind === "gone") setGone(channelId);
        else if (where.kind === "elsewhere")
          await chooseOrganization(where.organizationId);
        else await readAgain();
      })
      .catch(() => undefined);
    return () => {
      live = false;
    };
  }, [channelId, lost, readAgain]);
  return gone !== null && gone === channelId ? "gone" : null;
}
