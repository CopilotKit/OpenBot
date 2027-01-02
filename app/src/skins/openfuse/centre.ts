import { useQuery } from "@tanstack/react-query";
import { useParams, useRouterState } from "@tanstack/react-router";
import { type AgentProfile, agentListQueryOptions } from "@/lib/agents/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { channelQueryOptions } from "@/lib/channels/queries";
import { readSettled } from "@/lib/settled-read";
import { useChosenBotId } from "./chosen-bot";
import { centreBot } from "./model";

export type FuseCentre = {
  /** The Bot at the centre of the frame, or undefined while the roster loads or when there is none. */
  bot: AgentProfile | undefined;
  /** Why there is no `bot`: the roster is still loading, or its read failed (the error). */
  roster: { pending: boolean; failed: unknown };
  /** The signed-in person, whose choice of centre Bot this browser remembers. */
  userId: string | undefined;
  /** The Bot this screen is about, when it is about one (a one-to-one chat, a new chat to it). */
  onScreenBot: string | undefined;
};

/**
 * The Bot at the centre of OpenFuse, worked out from OpenBot's own reads, the same way wherever it
 * is asked: the Bot of the conversation on screen, the Bot the person last chose, or OpenBot's
 * default Bot (`centreBot`). Only reads: every query here is one the frame's pages already make.
 */
export function useFuseCentre(): FuseCentre {
  const pathname = useRouterState({
    select: (state) => state.location.pathname,
  });
  const addressed = useRouterState({
    select: (state) => (state.location.search as { agent?: unknown }).agent,
  });
  const params = useParams({ strict: false }) as {
    channelId?: string;
    agentId?: string;
  };
  const agents = useQuery(agentListQueryOptions());
  const conversation = useQuery({
    ...channelQueryOptions(params.channelId ?? ""),
    enabled: Boolean(params.channelId),
  });
  const userId = useQuery(currentUserQueryOptions()).data?.id;
  const chosenId = useChosenBotId(userId);
  const onScreenBot =
    conversation.data && conversation.data.agentIds.length === 1
      ? conversation.data.agentIds[0]
      : pathname === "/channel/new" && typeof addressed === "string"
        ? addressed
        : params.agentId;
  return {
    bot: centreBot(agents.data, chosenId, onScreenBot),
    roster: {
      pending: !readSettled(agents),
      failed: agents.data === undefined ? agents.error : null,
    },
    userId,
    onScreenBot,
  };
}
