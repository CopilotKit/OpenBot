import { useState } from "react";
import { mockModuleForThisFile } from "./module-mock";

/**
 * The /bot page drawn without the CopilotKit provider: its chat a stand-in that says which Bot and
 * thread it was given, and the hooks that need the provider answering as a quiet, ready page would.
 *
 * Only for the file that calls it, at its top, until that file ends (./module-mock.ts). These
 * stand-ins used to be put in place when this file was imported, for the rest of the process: every
 * later file that drew a real conversation got an agent with no messages, and failed on
 * `agent.messages`.
 */
export async function drawBotPageWithoutProvider(): Promise<void> {
  await mockModuleForThisFile("@copilotkit/react-core/v2", (before) => ({
    ...before,
    CopilotChat: ({
      agentId,
      threadId,
    }: {
      agentId: string;
      threadId?: string;
    }) => (
      <div
        data-agent-id={agentId}
        data-thread-id={threadId}
        data-testid="copilot-chat"
      >
        <textarea aria-label="Chat draft" />
      </div>
    ),
    // The page listens to the chat's shared agent for its run status (`RunStatusProvider`); with no
    // provider drawn, an agent whose runs say nothing.
    useAgent: () => ({
      agent: { subscribe: () => ({ unsubscribe: () => {} }) },
    }),
  }));

  /*
   * `@/lib/copilot/active-bot` IS NOT REPLACED, though the route calls `useActiveBot`. Drawn without
   * an `ActiveBotProvider`, as these tests draw it, the real hook finds no holder and does nothing.
   */

  await mockModuleForThisFile("@/lib/copilot/bot-thread", (before) => ({
    ...before,
    useBotThread: (agentId: string) => {
      const [revision, setRevision] = useState(0);
      return {
        conversation: revision,
        ensureThread: () => {},
        history: "ready",
        resolved: true,
        startNew: () => setRevision((value) => value + 1),
        threadId: `thread-${agentId}-${revision}`,
      };
    },
  }));

  await mockModuleForThisFile("@/lib/copilot/stopped-turn", (before) => ({
    ...before,
    useStoppedTurn: () => null,
  }));

  // Reads the same shared agent `useStoppedTurn` does, which needs the CopilotKit provider this page is drawn without.
  await mockModuleForThisFile("@/lib/copilot/bot-activity", (before) => ({
    ...before,
    useBotActivity: () => {},
  }));

  // Reads the runtime's list of Bots, which needs the provider too. bot-not-synced-browser.test.tsx draws it for real.
  await mockModuleForThisFile("@/lib/copilot/bot-agent", (before) => ({
    ...before,
    useBotAgentReady: () => true,
  }));
}
