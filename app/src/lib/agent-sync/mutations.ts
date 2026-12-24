import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { invokeDesktop } from "@/lib/desktop/queries";
import { optimistically } from "@/lib/optimistic";
import { type AgentSync, agentSyncKeys } from "./queries";

/** What a switch on the Coding agents screen changes, for one source. */
export type AgentSyncChange = {
  source: string;
  on?: boolean;
  conversations?: boolean;
  setup?: boolean;
};

/**
 * Turn a coding agent's sync on or off, or choose what it brings. Turning it on is the person's
 * yes: the desktop app reads nothing of a tool before it, then syncs it at once and every hour.
 *
 * The switch moves in the frame it is pressed in (`optimistically`) and goes back with the app's
 * reason when it refuses; the app's answer replaces the guess.
 */
export function setAgentSyncMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (change: AgentSyncChange): Promise<AgentSync> =>
      invokeDesktop("set_agent_sync", change),
    ...optimistically<AgentSyncChange, AgentSync>(queryClient, {
      mutationKey: [...agentSyncKeys.all, "write"],
      queryKey: agentSyncKeys.all,
      apply: (sync, change) => ({
        ...sync,
        sources: sync.sources.map((source) =>
          source.id === change.source
            ? {
                ...source,
                on: change.on ?? source.on,
                conversations: change.conversations ?? source.conversations,
                setup: change.setup ?? source.setup,
              }
            : source,
        ),
      }),
      refresh: [],
    }),
    onSuccess: (sync) => queryClient.setQueryData(agentSyncKeys.all, sync),
  });
}

/** Sync now: one coding agent, or every one that is on. It runs behind the screen. */
export function syncAgentsNowMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: (source?: string): Promise<AgentSync> =>
      invokeDesktop("sync_agents_now", source ? { source } : {}),
    onSuccess: (sync) => queryClient.setQueryData(agentSyncKeys.all, sync),
  });
}
