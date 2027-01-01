import { useInfiniteQuery } from "@tanstack/react-query";
import {
  type AgentChannel,
  channelListQueryOptions,
  withListedTitle,
} from "./queries";

/**
 * A conversation read by its id, named as the list names it (`withListedTitle`), for the header of a
 * screen opened on it. Reads the list only as it is already held, and asks nothing: a direct visit
 * with no list loaded is named by the read itself, which carries the title.
 */
export function useTitledChannel<T extends AgentChannel>(
  channel: T | undefined,
): T | undefined {
  const id = channel?.id;
  const listed = useInfiniteQuery({
    ...channelListQueryOptions(),
    enabled: false,
    select: (data) =>
      data.pages.flatMap((page) => page.channels).find((one) => one.id === id),
  }).data;
  return channel ? withListedTitle(channel, listed) : undefined;
}
