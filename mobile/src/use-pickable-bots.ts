import { useMemo } from "react";
import type { OrderedBot } from "./bot-order";
import { inPickerOrder } from "./bot-order";
import { queries } from "./queries";
import { useListedBots } from "./use-listed-bots";
import { useLoad } from "./use-load";

/**
 * THE BOTS A PERSON PICKS FROM, everywhere the phone offers a choice of Bot: Home's "to" and its @, the main chat's
 * @, New chat, and adding a Bot to a shared conversation. One rule for all of them:
 *
 * - the Bots a list draws ({@link useListedBots}): none the person hid, and not the coordinator's in the new design;
 * - in the person's own order, as the Bots tab lists them, where this OpenBot keeps one (`personalOrder`), else
 *   pinned, then the latest ({@link inPickerOrder}).
 *
 * Each picker used to filter and order for itself, so the same person saw their Bots in a different order on each
 * screen, and a Bot they hid in one. Undefined until the Bots are read (and the coordinator, in the new design).
 */
export function usePickableBots<
  T extends OrderedBot & { hidden?: boolean | null },
>(
  bots: readonly T[] | undefined,
  offer: { on: boolean; personalOrder: boolean },
  signedIn: boolean,
): T[] | undefined {
  const listed = useListedBots(bots, offer.on, signedIn);
  const order = useLoad(
    queries.botOrder(),
    signedIn && offer.personalOrder,
  ).data;
  return useMemo(
    () =>
      listed ? inPickerOrder(listed, order, offer.personalOrder) : undefined,
    [listed, order, offer.personalOrder],
  );
}
