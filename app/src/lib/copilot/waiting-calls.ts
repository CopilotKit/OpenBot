import type { AbstractAgent } from "@copilotkit/react-core/v2";

/**
 * EVERY CALL WAITING ON THE PERSON REACHES ITS CARD, HOWEVER THE CONVERSATION CAME TO THE SCREEN.
 *
 * A call a turn left waiting on the person (a Bot's approval or question, OpenBot's own pause at a
 * run's limit) is a human-in-the-loop tool's call with no result. Its card can be answered only once
 * the SDK has handed the call to the tool's handler, and the SDK does that in one place: at the end of
 * a join whose replay finished (`connectAgent`'s restore). A conversation whose join is ended at its
 * deadline (`JOIN_DEADLINE_MS`), and whose stored history then takes the replay's place, never had its
 * waiting calls handed over: the card sat on its "arriving" face for good. So did a call a later read
 * of the store brought in.
 *
 * FOUND IN THE END-TO-END TEST (2026-12-12, a stock openai-agents Bot, Chrome and Safari): a routine
 * that fired twice in one conversation paused each time at its step limit. The first pause was
 * answered; the second never could be. The Bot hands back its whole conversation after every step, so
 * the thread was 38 MB to replay by then, far past the deadline. A built-in Bot's thread replayed in
 * time, which is all that kept it from the same end: a long enough conversation does the same to any
 * Bot.
 *
 * So once history is on the agent, the SDK's own restore is run on what the agent holds, exactly as a
 * finished join runs it: only calls of the newest turn, only tools whose calls the SDK restores, never
 * a call already answered or already with its card (the SDK skips those). It reaches into the SDK's
 * run handler, which has no public way in; should the SDK rename it, nothing is run, and
 * every-pause-answerable.test.tsx fails, as the card it guards never becomes answerable.
 */
export function handWaitingCallsOver(
  copilotkit: object,
  agent: AbstractAgent,
): void {
  const handler = (
    copilotkit as {
      runHandler?: {
        processAgentResult?: (input: {
          runAgentResult: { result: unknown; newMessages: unknown[] };
          agent: AbstractAgent;
          toolExecutionMode: "restore";
        }) => Promise<unknown>;
      };
    }
  ).runHandler;
  const restore = handler?.processAgentResult;
  if (typeof restore !== "function") return;
  // A run going is the SDK's to finish: its calls are handed over as it ends.
  if (agent.isRunning) return;
  void restore
    .call(handler, {
      runAgentResult: { result: undefined, newMessages: [] },
      agent,
      toolExecutionMode: "restore",
    })
    .catch(() => {
      // A card left waiting is drawn as one; nothing more can be done for it here.
    });
}
