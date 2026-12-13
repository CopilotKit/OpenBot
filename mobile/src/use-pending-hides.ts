import { useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { ORGANIZATION_ID } from "./api";
import { dismissCheckInItem } from "./api/generated/check-ins/check-ins";
import { createPendingHides, type PendingHides } from "./pending-hide";
import { KINDS } from "./queries";
import { readAgain } from "./query-client";

/**
 * A screen's hides with Undo (./pending-hide.ts): an item swiped away leaves the list at once and is sent once Undo has
 * gone, or when the screen goes. `listedIds` are the items the server lists now, so one it no longer lists stops being
 * kept off the list by the phone. A hide that fails is said with `onFailed` and the item comes back.
 */
export function usePendingHides(
  listedIds: readonly string[] | undefined,
  onFailed: (message: string) => void,
) {
  const said = useRef(onFailed);
  said.current = onFailed;
  const held = useRef<PendingHides | null>(null);
  held.current ??= createPendingHides(
    async (id) => {
      await dismissCheckInItem(ORGANIZATION_ID, id);
      readAgain(KINDS.needsYou);
    },
    (failure) =>
      said.current(
        failure instanceof Error
          ? failure.message
          : "Couldn't hide it. Try again.",
      ),
  );
  const hides = held.current;
  const state = useSyncExternalStore(
    hides.subscribe,
    hides.snapshot,
    hides.snapshot,
  );
  // Leaving the screen sends what waits: Undo is only offered while it shows.
  useEffect(() => () => hides.flush(), [hides]);
  const listedKey = listedIds?.join(",");
  useEffect(() => {
    if (listedKey !== undefined)
      hides.settled(new Set(listedKey ? listedKey.split(",") : []));
  }, [listedKey, hides]);
  const hidden = useMemo(() => new Set(state.hidden), [state.hidden]);
  return { hides, waiting: state.waiting, hidden };
}
