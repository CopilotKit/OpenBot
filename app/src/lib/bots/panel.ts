import { useCallback, useState } from "react";

/** How many of a Bot's conversations the Bots panel lists at a time, and Show more adds. */
export const BOT_CONVERSATIONS_PAGE = 5;

/** Where this browser remembers which Bots the person opened or closed. */
export const EXPANDED_BOTS_STORAGE_KEY = "openbot-expanded-bots";

/** Which Bots this browser stored as open or closed, keeping only true and false. */
export function readExpanded(stored: string | null): Record<string, boolean> {
  if (!stored) return {};
  try {
    const parsed: unknown = JSON.parse(stored);
    if (!parsed || typeof parsed !== "object") return {};
    return Object.fromEntries(
      Object.entries(parsed).filter(
        (entry): entry is [string, boolean] => typeof entry[1] === "boolean",
      ),
    );
  } catch {
    return {};
  }
}

function stored(): Record<string, boolean> {
  try {
    return readExpanded(window.localStorage.getItem(EXPANDED_BOTS_STORAGE_KEY));
  } catch {
    return {};
  }
}

/**
 * Which Bots are open in the panel (Guido's #2936, brought back on 2026-12-21). Every Bot starts
 * closed; as many can be open at once as the person likes, and a Bot they opened or closed stays so,
 * in this browser. Read from storage, so it holds while the window narrows to the sidebar's sheet and
 * widens again.
 */
export function useExpandedBots(): {
  isExpanded: (id: string) => boolean;
  toggle: (id: string) => void;
} {
  const [choices, setChoices] = useState(stored);
  const isExpanded = useCallback(
    (id: string) => choices[id] ?? false,
    [choices],
  );
  const toggle = useCallback((id: string) => {
    setChoices((current) => {
      const next = { ...current, [id]: !current[id] };
      try {
        window.localStorage.setItem(
          EXPANDED_BOTS_STORAGE_KEY,
          JSON.stringify(next),
        );
      } catch {
        // Not remembered past this page, but changed for as long as it stays open.
      }
      return next;
    });
  }, []);
  return { isExpanded, toggle };
}
