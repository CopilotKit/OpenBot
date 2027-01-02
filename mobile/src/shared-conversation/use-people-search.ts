import { keepPreviousData, useQuery } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { pressSaid } from "../unsent";
import { peopleSearchQuery } from "./people";
import { peopleSearchText, SEARCH_DEBOUNCE_MS } from "./people-rules";

/**
 * The organization's people matching what is typed, once typing has rested ({@link SEARCH_DEBOUNCE_MS}), as the web
 * app's invite field and To: search. What was found stays shown while the next search is out, so the list doesn't
 * blink at each letter. `beforeTyping` offers the organization's first people with nothing typed yet, as the web app's
 * To: does, so a list of Bots alone doesn't read as if To: took nobody else.
 */
export function usePeopleSearch(
  typed: string,
  {
    enabled,
    beforeTyping = false,
  }: { enabled: boolean; beforeTyping?: boolean },
) {
  const search = useDebounced(peopleSearchText(typed), SEARCH_DEBOUNCE_MS);
  const asked = enabled && (beforeTyping || search !== "");
  const found = useQuery({
    ...peopleSearchQuery(search),
    enabled: asked,
    placeholderData: keepPreviousData,
  });
  return {
    people: asked ? (found.data ?? []) : [],
    // Still typing counts: "No matches" waits until the search for what is in the field has answered.
    searching:
      enabled &&
      (found.isFetching || search !== peopleSearchText(typed)) &&
      (beforeTyping || peopleSearchText(typed) !== ""),
    error:
      asked && found.error
        ? pressSaid(
            found.error,
            "Couldn't search people. Try again in a moment.",
          )
        : undefined,
  };
}

/** `value`, once it has stopped changing for `ms`. */
function useDebounced<T>(value: T, ms: number): T {
  const [settled, setSettled] = useState(value);
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return settled;
}
