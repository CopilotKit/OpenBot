import { useQuery } from "@tanstack/react-query";
import type { PersonRecipient } from "@/components/channels/compose-state";
import { opensAsGroup } from "@/lib/channels/kind";
import { channelQueryOptions } from "@/lib/channels/queries";
import { groupQueryOptions } from "@/lib/groups";

/** Who a shared conversation started from another one begins with. */
export type StartedFrom = {
  /** What the source is called, for the line under To:. */
  name: string;
  /** Whether the source is a group (its own transcript), as against a conversation with one Bot. */
  group: boolean;
  /** Its Bots, in its order. */
  botIds: string[];
  /** Its people, the person themselves left out (To: never offers them). */
  people: PersonRecipient[];
};

/**
 * The group or conversation New conversation was opened from (`?from=`): its Bots and its people,
 * read with the reads its own screen makes, so nothing new is asked of the server. Undefined while
 * they load, when there is no source, and when the person isn't offered shared conversations.
 *
 * Starting from it never changes it and copies none of what was said in it, as ChatGPT and
 * Microsoft Teams start a new group chat from one.
 */
export function useStartedFrom(
  from: string | undefined,
  meId: string | undefined,
  enabled: boolean,
): StartedFrom | undefined {
  const source = useQuery({
    ...channelQueryOptions(from ?? ""),
    enabled: enabled && from !== undefined,
  });
  const group = source.data ? opensAsGroup(source.data) : false;
  const members = useQuery({
    ...groupQueryOptions(from ?? ""),
    enabled: enabled && from !== undefined && group,
    refetchInterval: false,
  });
  if (!enabled || !from || !source.data) return undefined;
  if (group && !members.data) return undefined;
  return {
    name: source.data.name,
    group,
    botIds: [...source.data.agentIds],
    people: (members.data?.people ?? [])
      .filter((person) => person.userId !== meId)
      .map((person) => ({ email: person.email, name: person.name ?? null })),
  };
}
