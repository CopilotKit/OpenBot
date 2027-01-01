import { useQuery } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useMemo } from "react";
import { agentListQueryOptions } from "@/lib/agents/queries";

/**
 * A BOT SOMEBODY ELSE BROUGHT IN IS DRAWN IN ITS OWN COLOURS. An orb found its Bot in the reader's own
 * Bots list alone, so in a shared conversation a Bot the reader can't use elsewhere (a colleague's,
 * brought in by them) was a blank grey disc, and its name was missing wherever the list named it. The
 * conversation's members name every Bot in it with what its orb is drawn from (listConversationMembers
 * `avatarSeed` and `finish`, the same for everyone in it, and `formerMembers` for a Bot taken out), so
 * the conversation's screen puts those here, and every orb under it reads them where the reader's own
 * list has no record.
 */
export type KnownBot = {
  id: string;
  name: string;
  avatarSeed?: string | null;
  finish?: string | null;
};

const KnownBotsContext = createContext<ReadonlyMap<string, KnownBot>>(
  new Map(),
);

/** The Bots a conversation names, for every orb drawn under it. */
export function KnownBotsProvider({
  bots,
  children,
}: {
  bots: readonly KnownBot[];
  children: ReactNode;
}) {
  const outer = useContext(KnownBotsContext);
  const known = useMemo(() => {
    const all = new Map(outer);
    for (const bot of bots) all.set(bot.id, bot);
    return all;
  }, [outer, bots]);
  return (
    <KnownBotsContext.Provider value={known}>
      {children}
    </KnownBotsContext.Provider>
  );
}

/**
 * A Bot as the reader can draw it: their own record of it, else what the conversation they are in says
 * of it, else nothing (the neutral orb, never a colour from its id).
 */
export function useKnownBot(id: string): KnownBot | undefined {
  const known = useContext(KnownBotsContext);
  const { data: own } = useQuery({
    ...agentListQueryOptions(),
    select: (agents) => agents.find((agent) => agent.id === id),
  });
  if (own)
    return {
      id: own.id,
      name: own.name,
      avatarSeed: own.avatarSeed,
      finish: own.finish,
    };
  return known.get(id);
}
