import { useQuery } from "@tanstack/react-query";
import { newConversationBot } from "./default-agent";
import { type AgentProfile, agentListQueryOptions } from "./queries";

/**
 * The Bot an example or a placeholder names: one of the person's own, the one a new conversation
 * would go to. Undefined while the Bots are read, when they can't be, or when there are none, and
 * the example then names no Bot at all. An example never names a Bot by a fixed name ("Assistant",
 * "General Assistant"): a person may have no Bot called that, or several.
 */
export function useExampleBot(): AgentProfile | undefined {
  return newConversationBot(useQuery(agentListQueryOptions()).data);
}
