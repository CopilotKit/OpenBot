import { QueryClientContext } from "@tanstack/react-query";
import { useContext } from "react";
import {
  type AgentChannel,
  channelQueryOptions,
  listedChannel,
} from "./queries";

/**
 * What a Back link to a conversation says: the conversation's name, as the sidebar lists it, from
 * what OpenBot already has (nothing is fetched for a label), or "Conversation" before it has it.
 * Undefined for an address that is not a conversation's.
 */
export function useConversationBackLabel(
  pathname: string | null | undefined,
): string | undefined {
  const queryClient = useContext(QueryClientContext);
  const id = pathname?.match(/^\/(?:channel|group)\/([^/]+)$/)?.[1];
  if (!id || id === "new") return undefined;
  const name =
    queryClient?.getQueryData<AgentChannel>(channelQueryOptions(id).queryKey)
      ?.name ??
    (queryClient ? listedChannel(queryClient, id)?.name : undefined);
  return name || "Conversation";
}
