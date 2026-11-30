import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { AppState } from "react-native";
import {
  onOrganizationChosen,
  organizationChosenTimes,
} from "./organization-chosen";

/**
 * Read something a screen shows, again every ten seconds while the app is in front, and at once when the person
 * picks another organization to work in (./organization-chosen.ts).
 *
 * What was read belongs to the organization it was read in. After a pick it is dropped before the new one's is
 * asked for, so no screen shows one organization's conversations under another's name, and an answer still on its
 * way from the old one is not kept. `keep` is for what is the person's own whichever organization they work in
 * (the list of their organizations): it is read again, and what is on screen stays until the answer is in.
 */
export function useLoad<T>(
  load: () => Promise<T>,
  enabled = true,
  { keep = false }: { keep?: boolean } = {},
) {
  const [data, setData] = useState<T>();
  const [error, setError] = useState<string>();
  const [pending, setPending] = useState(false);
  const chosen = useSyncExternalStore(
    onOrganizationChosen,
    organizationChosenTimes,
    organizationChosenTimes,
  );
  const refresh = useCallback(async () => {
    const asked = organizationChosenTimes();
    setPending(true);
    try {
      const value = await load();
      // The person works in another organization since this was asked: the answer is the other one's.
      if (asked !== organizationChosenTimes()) return;
      setData(value);
      setError(undefined);
    } catch (failure) {
      if (asked !== organizationChosenTimes()) return;
      setError(
        failure instanceof Error
          ? failure.message
          : "Could not load this screen.",
      );
    } finally {
      setPending(false);
    }
  }, [load]);
  const shown = useRef(chosen);
  useEffect(() => {
    if (!enabled) {
      setData(undefined);
      setError(undefined);
      return;
    }
    if (shown.current !== chosen) {
      shown.current = chosen;
      if (!keep) {
        setData(undefined);
        setError(undefined);
      }
    }
    void refresh();
    const timer = setInterval(() => {
      if (AppState.currentState === "active") void refresh();
    }, 10_000);
    return () => clearInterval(timer);
  }, [enabled, refresh, chosen, keep]);
  return { data, error, pending, refresh };
}
