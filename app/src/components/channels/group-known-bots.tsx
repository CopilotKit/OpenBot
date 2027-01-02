import { useQuery } from "@tanstack/react-query";
import { type ReactNode, useMemo } from "react";
import { KnownBotsProvider } from "@/components/agents/known-bots";
import { type GroupConversation, groupQueryOptions } from "@/lib/groups";

/**
 * Every Bot a group or shared conversation names, as its members and pages say them (in it now, and
 * taken out), for each orb drawn under it: so a Bot somebody else brought in is drawn in its own
 * colours for everyone, not the blank orb a Bot missing from the reader's own list was.
 */
export function GroupKnownBots({
  channelId,
  shared,
  children,
}: {
  channelId: string;
  shared: boolean;
  children: ReactNode;
}) {
  // What the transcript has read already, never a read of its own.
  const group = useQuery({
    ...groupQueryOptions(channelId, { shared }),
    enabled: false,
    refetchInterval: false,
  }).data;
  const bots = useMemo(() => knownBotsOf(group), [group]);
  return <KnownBotsProvider bots={bots}>{children}</KnownBotsProvider>;
}

/** The Bots a conversation names: those taken out, then those in it now. */
export function knownBotsOf(group: GroupConversation | undefined) {
  return [...(group?.former?.bots ?? []), ...(group?.bots ?? [])];
}
