import { useCopilotKit, useFrontendTool } from "@copilotkit/react-core/v2";
import { runPausedAnswer, runPausedArgsOf } from "@openbot/shared/run-paused";
import { useCallback, useRef, useState } from "react";
import {
  RunPausedArriving,
  RunPausedCard,
} from "@/components/decisions/run-paused-card";
import type { ToolCallContext } from "@/lib/copilot/active-bot";
import { useForgetRenderOnUnmount } from "@/lib/copilot/gallery-tools";
import {
  PAUSE_VERDICTS,
  type PauseChoice,
  type PauseVerdict,
  RUN_PAUSED_TOOL,
  RunPausedSchema,
  readPauseChoice,
} from "@/lib/copilot/run-paused";

type FrontendTool = Parameters<typeof useFrontendTool>[0];

/** One call waiting on the person's answer: how to answer it, and how to stop listening. */
type Waiting = { resolve: (result: unknown) => void; stop: () => void };

/**
 * The card a paused run draws, registered the way the app's approval card is: a human-in-the-loop
 * tool, so the run's call waits on the card and the person's answer goes back as the call's result
 * in the conversation's next run, through AG-UI, for any Bot.
 *
 * NEVER OFFERED TO THE MODEL (`available: false`). The harness puts the call on a run as it pauses;
 * a Bot offered the tool could pause itself. Hidden from the agent, the tool is still the one the SDK
 * runs for the call: live, when the person watched the run pause, and on opening the conversation
 * later, when the SDK hands every human-in-the-loop call its turn left unanswered back to its handler
 * (`connectAgent`'s restore). That is how a run nobody was watching is answered when they come back.
 *
 * ANSWERED ELSEWHERE IS ANSWERED HERE. A choice made in Slack, Teams or the Chief of Staff's Tasks is
 * the same call's result, put in the thread by the server as it carries the turn on, so the card
 * reads it as answered as soon as the conversation holds it, and after a reload.
 *
 * One waiting call per tool call, never one per tool, as `useDecisionTool` keeps them: two paused
 * conversations each answer their own.
 */
export function RunPausedTool() {
  const { copilotkit } = useCopilotKit();
  const waitingRef = useRef(new Map<string, Waiting>());

  const respond = useCallback(async (result: unknown, toolCallId: string) => {
    const waiting = waitingRef.current.get(toolCallId);
    if (!waiting) return;
    waitingRef.current.delete(toolCallId);
    waiting.stop();
    waiting.resolve(result);
  }, []);

  const handler = useCallback(
    async (_args: unknown, context: ToolCallContext = {}) =>
      new Promise<unknown>((resolve, reject) => {
        const signal = context.signal;
        if (signal?.aborted) {
          reject(new Error("Human-in-the-loop interaction aborted"));
          return;
        }
        const id = context.toolCall?.id ?? "";
        const onAbort = () => {
          if (waitingRef.current.get(id)?.resolve === resolve)
            waitingRef.current.delete(id);
          reject(new Error("Human-in-the-loop interaction aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        waitingRef.current.set(id, {
          resolve,
          stop: () => signal?.removeEventListener("abort", onAbort),
        });
      }),
    [],
  );

  // Created once: the SDK remounts a card whenever its render changes identity.
  const [render] = useState(() => makeRunPausedRender(respond));

  useFrontendTool({
    name: RUN_PAUSED_TOOL,
    description:
      "OpenBot paused this run at its limit and is asking the person whether to keep going.",
    parameters: RunPausedSchema,
    available: false,
    type: "human-in-the-loop",
    handler,
    render,
  } as FrontendTool);
  useForgetRenderOnUnmount(RUN_PAUSED_TOOL, copilotkit);
  return null;
}

/** The card a paused run's call draws, made once. Exported for its tests. */
export function makeRunPausedRender(
  respond: (result: unknown, toolCallId: string) => Promise<void>,
) {
  // biome-ignore lint/correctness/noComponentHookFactories: made once, in useState, and handed to the SDK as the card's type.
  return function RunPausedRender(props: Record<string, unknown>) {
    const toolCallId =
      typeof props.toolCallId === "string" ? props.toolCallId : "";
    const [sent, setSent] = useState<PauseChoice | null>(null);
    const answer = useCallback(
      (choice: PauseChoice) => {
        setSent(choice);
        // The contract's own answer, as every surface sends it.
        void respond(runPausedAnswer(choice), toolCallId);
      },
      [toolCallId],
    );
    // Read with the contract's reader; while its arguments are still arriving it is not yet asked.
    const args =
      props.status === "inProgress" ? null : runPausedArgsOf(props.args);
    if (!args) {
      const verdict = (props.args as { verdict?: unknown } | undefined)
        ?.verdict;
      return (
        <RunPausedArriving
          verdict={
            (PAUSE_VERDICTS as readonly unknown[]).includes(verdict)
              ? (verdict as PauseVerdict)
              : undefined
          }
        />
      );
    }
    const complete = props.status === "complete";
    const answered = complete
      ? (readPauseChoice(props.result) ?? sent ?? "none")
      : undefined;
    return (
      <RunPausedCard
        answered={answered}
        args={args}
        onAnswer={props.status === "executing" ? answer : undefined}
        sending={sent !== null}
      />
    );
  };
}
