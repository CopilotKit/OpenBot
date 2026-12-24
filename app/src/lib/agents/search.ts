import { useEffect, useState } from "react";

/** How long typing rests before the search asks the server, as on Teams and Admin's People. */
export const BOT_SEARCH_REST_MS = 250;

/** The longest search the API takes (listBots `search`, api/openapi.yaml). */
export const BOT_SEARCH_MAX = 200;

/**
 * What a person types into a Bot search, and the words the server is asked for: the same, once
 * typing has rested, so typing a name is one request rather than one per keystroke.
 */
export function useBotSearch(): {
  typed: string;
  setTyped: (value: string) => void;
  query: string;
} {
  const [typed, setTyped] = useState("");
  const [query, setQuery] = useState("");
  useEffect(() => {
    const timer = setTimeout(() => setQuery(typed.trim()), BOT_SEARCH_REST_MS);
    return () => clearTimeout(timer);
  }, [typed]);
  return { typed, setTyped, query };
}
