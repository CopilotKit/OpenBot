import {
  CopilotKitCoreRuntimeConnectionStatus,
  useCopilotKit,
} from "@copilotkit/react-core/v2";
import { useEffect, useReducer } from "react";

/**
 * Whether a Bot's own page can bind to the Bot's agent: true once the SDK's registry has it, and
 * while the runtime has not answered yet (the SDK then hands out a stand-in, swapped for the real
 * agent when it answers). For a Bot OpenBot's API has already found: the page asks it first.
 *
 * THE RUNTIME'S LIST IS ONLY AS NEW AS THE PAGE. The SDK asks the runtime which Bots there are once
 * (`/api/copilotkit/info`, when the app opens in an organization) and never again. A Bot made,
 * copied or shared with the person after that, or made on another device while OpenBot Desktop
 * stayed open, is on OpenBot's own list of Bots but not on the runtime's. The page bound to it by
 * id anyway, and the SDK's `useAgent` throws for an id the runtime did not list
 * ("useAgent: Agent 'agent_…' not found after runtime sync"), which took the whole page down to the
 * error screen. FOUND IN PRODUCTION, 1.2.4 to 1.2.13: eight people, seven of them in OpenBot
 * Desktop, opening a Bot's page.
 *
 * The list does not decide which Bots can run. The server builds the Bot a request names, for the
 * person asking, on every request (`createRequestAgents`), and refuses one they may not use. The
 * page only needs an agent in the registry to bind to, so for a Bot the list does not have, one is
 * registered here: the SDK's proxy to the runtime under the Bot's own id (`registerProxiedAgent`),
 * as every conversation's agent already is (`useKeptAgent`). The same for every Bot, built-in or
 * connected over AG-UI: what is registered is the SDK's proxy, nothing of the Bot's own.
 *
 * Registered the moment it is found missing, from the SDK's own notice that the runtime answered,
 * so the page is never drawn against an answer without it. Let go when the page closes.
 */
export function useBotAgentReady(agentId: string): boolean {
  const { copilotkit } = useCopilotKit();
  // `useCopilotKit` draws again when the runtime's status changes, but not when its list does.
  const [, listChanged] = useReducer((count: number) => count + 1, 0);

  useEffect(() => {
    let unregister: (() => void) | undefined;
    const registerWhenMissing = () => {
      if (unregister) return;
      if (
        copilotkit.runtimeConnectionStatus !==
        CopilotKitCoreRuntimeConnectionStatus.Connected
      )
        return;
      if (Object.hasOwn(copilotkit.agents, agentId)) return;
      unregister = copilotkit.registerProxiedAgent({
        agentId,
        runtimeAgentId: agentId,
      }).unregister;
    };
    const subscription = copilotkit.subscribe({
      onRuntimeConnectionStatusChanged: registerWhenMissing,
      onAgentsChanged: () => {
        registerWhenMissing();
        listChanged();
      },
    });
    registerWhenMissing();
    return () => {
      subscription.unsubscribe();
      unregister?.();
    };
  }, [copilotkit, agentId]);

  return (
    copilotkit.runtimeConnectionStatus !==
      CopilotKitCoreRuntimeConnectionStatus.Connected ||
    Object.hasOwn(copilotkit.agents, agentId)
  );
}
