/**
 * Read again when the screen comes back into view: for what no event on the socket covers (memory, skills, apps,
 * rules), which can change elsewhere, on the web app or another phone. Not the first time it shows: it has just read
 * then. Never on a timer.
 */
import { useFocusEffect } from "expo-router";
import { useCallback, useRef } from "react";

export function useFocusRefresh(...refreshes: (() => Promise<unknown>)[]) {
  const latest = useRef(refreshes);
  latest.current = refreshes;
  const shown = useRef(false);
  useFocusEffect(
    useCallback(() => {
      if (!shown.current) {
        shown.current = true;
        return;
      }
      for (const refresh of latest.current) void refresh();
    }, []),
  );
}
