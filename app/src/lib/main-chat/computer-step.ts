import type { Message } from "@ag-ui/core";
import type { ComputerControlState } from "@openbot/shared/computer-control";
import { useMemo } from "react";
import {
  browserWaitStep,
  type HeldStep,
  requestOpen,
} from "@/lib/computers/browser-wait";
import { useComputerControlState } from "@/lib/computers/use-control";

/**
 * WHETHER A SUBTHREAD'S WORK WAITS ON THE PERSON AT THE COMPUTER, the design's `c.machine`: the Bot's
 * computer holds an open request for them (to sign in, to choose, or the wheel already in their hands)
 * that one of this conversation's own steps raised. Read from the computer's control state, the one
 * read every view of it shares (`useComputerControlState`), never from the stream, so it holds across
 * a reload.
 *
 * It is what the driver bar says ("is driving this subthread", "Take over subthread") and what Hand
 * back promises ("Computer control stays the same"): handing a subthread back never hands the
 * computer back, or takes it (R60).
 */
export function computerStepWaits(
  steps: readonly HeldStep[],
  control: ComputerControlState | null,
): boolean {
  const request = control?.request;
  if (!request || !requestOpen(request)) return false;
  // Named by the step that raised it: this conversation's when the step is one of its own.
  if (request.toolCallId)
    return steps.some((step) => step.id === request.toolCallId);
  // A person's own take that no step asked for is theirs, not this work's.
  if (request.source === "manual") return false;
  // Unnamed: this conversation's last computer step, while it has no answer yet.
  return browserWaitStep(steps, control) !== null;
}

/** The computer steps of a conversation, as AG-UI holds them: each call and the answer it got. */
export function computerSteps(messages: readonly Readonly<Message>[]) {
  const results = new Map<string, string>();
  for (const message of messages)
    if (message.role === "tool" && typeof message.content === "string")
      results.set(message.toolCallId, message.content);
  const steps: HeldStep[] = [];
  for (const message of messages)
    if (message.role === "assistant")
      for (const call of message.toolCalls ?? [])
        if (call.function.name.startsWith("computer_"))
          steps.push({
            id: call.id,
            name: call.function.name,
            result: results.get(call.id),
          });
  return steps;
}

/**
 * `computerStepWaits` for a conversation on screen. `botId` is the Bot whose computer it is (the
 * subthread's lead); nothing is read in a conversation with no computer steps, or with none given.
 */
export function useComputerStepHere(
  botId: string | undefined,
  messages: readonly Readonly<Message>[],
): boolean {
  const steps = useMemo(() => computerSteps(messages), [messages]);
  const watched = botId !== undefined && steps.length > 0;
  const { control } = useComputerControlState(botId ?? "", watched).snapshot;
  return watched && computerStepWaits(steps, control);
}
