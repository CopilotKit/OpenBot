import { useState } from "react";
import { mockModuleForThisFile } from "./module-mock";

// biome-ignore lint/suspicious/noExplicitAny: AG-UI's subscriber callbacks each take their own params.
type Subscriber = Record<string, ((params: any) => unknown) | undefined>;
/** An AG-UI event as the runtime streams it: its type and its own fields. */
type RunEvent = { type: string } & Record<string, unknown>;

/**
 * The chat's shared agent, one for the page, as AG-UI's `AbstractAgent.subscribe` hands a run to its
 * subscribers: `onRunInitialized` as a run begins, then for each event `onEvent` and the handler for
 * its type (`onRunStartedEvent`, `onRunErrorEvent`, ...). A test plays a run through it (`play`).
 */
export const botAgent = (() => {
  const subscribers = new Set<Subscriber>();
  const handler: Record<string, string> = {
    RUN_STARTED: "onRunStartedEvent",
    RUN_FINISHED: "onRunFinishedEvent",
    RUN_ERROR: "onRunErrorEvent",
    TEXT_MESSAGE_START: "onTextMessageStartEvent",
    TEXT_MESSAGE_CONTENT: "onTextMessageContentEvent",
    TEXT_MESSAGE_END: "onTextMessageEndEvent",
    TOOL_CALL_START: "onToolCallStartEvent",
    TOOL_CALL_ARGS: "onToolCallArgsEvent",
    TOOL_CALL_END: "onToolCallEndEvent",
    TOOL_CALL_RESULT: "onToolCallResultEvent",
  };
  return {
    subscribe(subscriber: Subscriber) {
      subscribers.add(subscriber);
      return { unsubscribe: () => subscribers.delete(subscriber) };
    },
    /** One run, from its start: its events in order, as the runtime streams them. */
    play(events: RunEvent[]) {
      const params = { messages: [], state: {} };
      for (const subscriber of [...subscribers])
        subscriber.onRunInitialized?.(params);
      for (const event of events)
        for (const subscriber of [...subscribers]) {
          subscriber.onEvent?.({ ...params, event });
          const name = handler[event.type];
          if (name) subscriber[name]?.({ ...params, event });
        }
    },
    /** A join that brings only how a run ended: its RUN_ERROR, none of what it did before. */
    playEnd(event: RunEvent) {
      for (const subscriber of [...subscribers]) {
        subscriber.onEvent?.({ messages: [], state: {}, event });
        subscriber.onRunErrorEvent?.({ messages: [], state: {}, event });
      }
    },
  };
})();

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
    // The page listens to the chat's shared agent for its run status (`RunStatusProvider`) and how a
    // run ended (`useStoppedTurn`); with no provider drawn, one agent a test plays runs through.
    useAgent: () => ({ agent: botAgent }),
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
