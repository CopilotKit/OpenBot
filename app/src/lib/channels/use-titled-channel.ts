import { useQueryClient } from "@tanstack/react-query";
import { useCallback, useMemo, useSyncExternalStore } from "react";
import { type AgentChannel, heldRow, withListedTitle } from "./queries";

/**
 * A conversation read by its id, named as the list names it (`withListedTitle`), for the header of a
 * screen opened on it. The row is looked for in every list the app holds (`heldRow`): Home's, and
 * each Bot's, whichever the person opened it from, so the heading and the row always agree. Asks
 * nothing: a direct visit with no list loaded is named by the read itself, which carries the title.
 */
export function useTitledChannel<T extends AgentChannel>(
  channel: T | undefined,
): T | undefined {
  const queryClient = useQueryClient();
  const id = channel?.id;
  const subscribe = useCallback(
    (changed: () => void) => queryClient.getQueryCache().subscribe(changed),
    [queryClient],
  );
  // The row's title words, as one string, so the snapshot is equal while they are.
  const words = useSyncExternalStore(subscribe, () => {
    const row = id ? heldRow(queryClient, id) : undefined;
    return row
      ? JSON.stringify([
          row.summary ?? null,
          row.opening ?? null,
          row.lastMessage ?? null,
        ])
      : "";
  });
  const listed = useMemo(() => {
    if (!words) return undefined;
    const [summary, opening, lastMessage] = JSON.parse(words) as (
      | string
      | null
    )[];
    return { summary, opening, lastMessage };
  }, [words]);
  return channel ? withListedTitle(channel, listed) : undefined;
}
