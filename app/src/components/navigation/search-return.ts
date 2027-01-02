import { useRouter } from "@tanstack/react-router";
import { useEffect, useRef } from "react";
import type { SearchFilters } from "@/lib/search/queries";

/**
 * BACK TO THE SEARCH A RESULT WAS OPENED FROM. Opening a result saves the search (its words, its
 * filters, the highlighted row) on the history entry of the page it was opened over; browser Back
 * to that entry opens the search again as it was left, as a search engine's results page or a mail
 * app's search does. Saved in the entry's history state, not its address: each page owns its own
 * address and what it reads from it.
 */
export type SavedSearch = {
  text: string;
  filters: SearchFilters;
  /** Which result was opened, even when reached by touch without moving the highlight. */
  active: string;
  /** How many conversations Show more had revealed. */
  limit: number;
};

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The search this page was left for one of its results (search-return.ts). */
    openbotSearch?: SavedSearch;
  }
}

/**
 * Saves the search on the page's own history entry, just before a result opens a new one. The
 * router's own pending change is written first, so it never lands over this.
 */
export function useSaveSearchForBack() {
  const router = useRouter();
  return (saved: SavedSearch) => {
    router.history.flush();
    window.history.replaceState(
      { ...window.history.state, openbotSearch: saved },
      "",
    );
  };
}

/** Takes the saved search off the entry, so a reload or a later visit doesn't open it again. */
function forget() {
  const { openbotSearch: _, ...rest } = window.history.state ?? {};
  window.history.replaceState(rest, "");
}

/** Calls `onReturn` with the saved search when Back (or Forward) lands on an entry that has one. */
export function useSearchReturn(onReturn: (saved: SavedSearch) => void) {
  const router = useRouter();
  const handler = useRef(onReturn);
  handler.current = onReturn;
  useEffect(
    () =>
      router.history.subscribe(({ location, action }) => {
        if (action.type === "PUSH" || action.type === "REPLACE") return;
        const saved = location.state.openbotSearch;
        if (!saved) return;
        forget();
        handler.current(saved);
      }),
    [router],
  );
}
