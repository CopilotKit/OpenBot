import { useMemo } from "react";
import { coordinatorBotIds, listedBots } from "./coordinator";
import { queries } from "./queries";
import { useLoad } from "./use-load";

/**
 * The Bots a list of the person's Bots draws ({@link listedBots}), with the coordinator's Bot left out in the new design
 * (`redesign`). Undefined until the Bots are read and, in the new design, until getChiefOfStaff answers, so the
 * coordinator never shows for a moment and then goes. If getChiefOfStaff fails, nothing more is hidden: the list still
 * draws.
 */
export function useListedBots<
  T extends { id: string; hidden?: boolean | null },
>(
  bots: readonly T[] | undefined,
  redesign: boolean,
  signedIn: boolean,
): T[] | undefined {
  const chief = useLoad(queries.chiefOfStaff(), signedIn && redesign);
  const settled = !redesign || chief.data !== undefined || Boolean(chief.error);
  const state = chief.data;
  return useMemo(
    () =>
      bots && settled
        ? listedBots(bots, redesign, coordinatorBotIds(state?.chiefOfStaff))
        : undefined,
    [bots, settled, redesign, state],
  );
}
