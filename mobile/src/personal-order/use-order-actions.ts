/**
 * The person's changes to their own Bot order, from the Bots tab: each shown at once (./rail-order.ts says what it
 * would give), sent to the server, and then drawn as the server answers it, since its answer is the whole order. A
 * refusal puts the order back as it was and says why. Each change is announced to a screen reader in a few words,
 * as the design asks.
 *
 * Changes made one after another while the first is still on its way each draw their own result; only the newest
 * answer is drawn, so the list never jumps back to an older one and nothing moves twice.
 */
import { useCallback, useRef, useState } from "react";
import { AccessibilityInfo } from "react-native";
import { ApiError, ORGANIZATION_ID } from "../api";
import type {
  BotGroup,
  BotOrder,
  PlaceBotInOrderRequest,
  UpdateBotGroupRequest,
} from "../api/generated/model";
import {
  createBotGroup,
  deleteBotGroup,
  placeBotInOrder,
  updateBotGroup,
} from "../api/generated/personal-order/personal-order";
import { KINDS } from "../queries";
import { queryClient, readAgain } from "../query-client";
import { BOT_ORDER_KEY } from "./queries";
import {
  applyGroupMove,
  applyGroupRemove,
  applyPlace,
  botMoveMessage,
  groupMoveMessage,
  groups,
  membershipRequests,
  readOrder,
} from "./rail-order";

/** Say a change out loud to a screen reader. Nothing is shown. */
export function announce(message: string) {
  if (message) AccessibilityInfo.announceForAccessibility(message);
}

/** The server's words for a refusal, or ours when it gave none. */
function said(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback;
}

/** What the group sheet is told when the server refuses a group: inline under the name, or in general. */
export type GroupRefusal = { field?: "name"; message: string };

/** The codes the server refuses a group's name or count with (409). */
const NAME_TAKEN = "BOT_GROUP_NAME_TAKEN";
const GROUP_LIMIT = "BOT_GROUP_LIMIT";

function groupRefusal(error: unknown): GroupRefusal {
  if (error instanceof ApiError && error.code === NAME_TAKEN)
    return {
      field: "name",
      message: "You already have a group with this name.",
    };
  if (error instanceof ApiError && error.code === GROUP_LIMIT)
    return { message: said(error, "You have as many groups as you can.") };
  return { message: said(error, "Couldn't save the group. Try again.") };
}

/** The order the tab shows now. */
const current = () =>
  queryClient.getQueryData<BotOrder>(BOT_ORDER_KEY) ?? { entries: [] };
/** Show an order: the shown result of a change, the server's answer, or what was there before a refusal. */
const draw = (order: BotOrder) =>
  queryClient.setQueryData<BotOrder>(BOT_ORDER_KEY, readOrder(order));

export function useOrderActions(nameOf: (botId: string) => string) {
  const [refusal, setRefusal] = useState<string | null>(null);
  // The newest change sent: only its answer is drawn.
  const latest = useRef(0);

  /**
   * Show `shown` at once, send the change, and draw the server's answer; on a refusal put back what was there. Resolves
   * to the order drawn after it, or null when it was refused.
   */
  const change = useCallback(
    async (
      shown: BotOrder,
      send: () => Promise<BotOrder>,
      failure: string,
    ): Promise<BotOrder | null> => {
      const before = current();
      const turn = ++latest.current;
      await queryClient.cancelQueries({ queryKey: BOT_ORDER_KEY });
      draw(shown);
      setRefusal(null);
      try {
        const answer = readOrder(await send());
        if (turn === latest.current) draw(answer);
        return answer;
      } catch (error) {
        if (turn === latest.current) draw(before);
        else readAgain(BOT_ORDER_KEY);
        setRefusal(said(error, failure));
        announce(failure);
        return null;
      }
    },
    [],
  );

  /** Put a Bot somewhere new: a drop, Move up or down, Move to group, Pin or Unpin. */
  const placeBot = useCallback(
    async (
      botId: string,
      request: PlaceBotInOrderRequest | null,
      words?: (before: BotOrder, after: BotOrder) => string,
    ) => {
      if (!request) return;
      const before = current();
      const after = await change(
        applyPlace(before, botId, request),
        () => placeBotInOrder(ORGANIZATION_ID, botId, request),
        `Couldn't move ${nameOf(botId)}.`,
      );
      if (!after) return;
      if (request.pinned !== undefined) readAgain([...KINDS.bots, "all"]);
      announce(
        words
          ? words(before, after)
          : botMoveMessage(before, after, botId, nameOf),
      );
    },
    [change, nameOf],
  );

  /** Pin or unpin a Bot, keeping it as near where it was as its new section allows. */
  const pinBot = useCallback(
    (botId: string, request: PlaceBotInOrderRequest | null) =>
      placeBot(botId, request, () =>
        request?.pinned
          ? `${nameOf(botId)} pinned`
          : `${nameOf(botId)} unpinned`,
      ),
    [placeBot, nameOf],
  );

  /** Move a group, fold or unfold it. */
  const changeGroup = useCallback(
    async (groupId: string, request: UpdateBotGroupRequest | null) => {
      if (!request) return;
      const group = groups(current()).find((g) => g.id === groupId);
      const after = await change(
        applyGroupMove(current(), groupId, request),
        async () =>
          (await updateBotGroup(ORGANIZATION_ID, groupId, request)).order,
        `Couldn't change ${group?.name ?? "the group"}.`,
      );
      if (!after || !group) return;
      if (request.after !== undefined || request.before !== undefined)
        announce(groupMoveMessage(after, groupId));
      else if (request.folded !== undefined)
        announce(`${group.name} ${request.folded ? "folded" : "unfolded"}`);
    },
    [change],
  );

  /** Remove a group: its Bots go back where it stood, and every Bot and chat stays. */
  const removeGroup = useCallback(
    async (group: BotGroup) => {
      const after = await change(
        applyGroupRemove(current(), group.id),
        () => deleteBotGroup(ORGANIZATION_ID, group.id),
        `Couldn't remove ${group.name}.`,
      );
      if (after) announce(`${group.name} removed`);
    },
    [change],
  );

  /**
   * Make a group of `botIds` named `name`, where the first of them stood. Not shown before the server answers: the
   * sheet waits, so a refused name is said beside the name. Resolves to the refusal, or null once it is made.
   */
  const createGroup = useCallback(
    async (name: string, botIds: string[]): Promise<GroupRefusal | null> => {
      const turn = ++latest.current;
      try {
        const made = await createBotGroup(ORGANIZATION_ID, {
          name: name.trim(),
          botIds,
        });
        if (turn === latest.current) draw(made.order);
        else readAgain(BOT_ORDER_KEY);
        announce(`${made.group.name} created`);
        return null;
      } catch (error) {
        return groupRefusal(error);
      }
    },
    [],
  );

  /**
   * Save a group's sheet: its name, then the Bots it holds, one move each (Bots taken out go right after it). Resolves
   * to the refusal, or null once it is saved.
   */
  const editGroup = useCallback(
    async (
      group: BotGroup,
      name: string,
      botIds: string[],
    ): Promise<GroupRefusal | null> => {
      const turn = ++latest.current;
      try {
        let order = current();
        if (name.trim() !== group.name)
          order = (
            await updateBotGroup(ORGANIZATION_ID, group.id, {
              name: name.trim(),
            })
          ).order;
        for (const move of membershipRequests(order, group.id, botIds))
          order = await placeBotInOrder(
            ORGANIZATION_ID,
            move.botId,
            move.request,
          );
        if (turn === latest.current) draw(order);
        else readAgain(BOT_ORDER_KEY);
        announce(`${name.trim()} updated`);
        return null;
      } catch (error) {
        // Part of it may have been saved: read what the server holds now.
        readAgain(BOT_ORDER_KEY);
        return groupRefusal(error);
      }
    },
    [],
  );

  return {
    placeBot,
    pinBot,
    changeGroup,
    removeGroup,
    createGroup,
    editGroup,
    refusal,
    clearRefusal: () => setRefusal(null),
  };
}
