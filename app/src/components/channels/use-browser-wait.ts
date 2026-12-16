import { useMemo } from "react";
import type { BrowserWait } from "@/components/computer/help-request-card";
import { browserWaitStep, type HeldStep } from "@/lib/computers/browser-wait";
import { useComputerControlState } from "@/lib/computers/use-control";
import { useDeclaredBotId } from "@/lib/copilot/active-bot";
import type { VisibleChatItem } from "./chat-messages";

/**
 * The step of this conversation the Bot's computer is waiting on the person for, read from the computer's control state
 * every view of it shares (`browserWaitStep`). Watched only in a conversation whose Bot has used its computer.
 */
export function useBrowserWait(items: readonly VisibleChatItem[]): BrowserWait {
  const botId = useDeclaredBotId();
  const steps: HeldStep[] = items.flatMap((item) =>
    item.kind === "tool"
      ? [
          {
            id: item.toolCall.id,
            name: item.toolCall.function.name,
            result: item.result,
          },
        ]
      : [],
  );
  const watched =
    botId !== undefined &&
    steps.some((step) => step.name.startsWith("computer_"));
  // Only what is asked: a conversation with no computer steps reads nothing at all.
  const { control } = useComputerControlState(botId ?? "", watched).snapshot;
  const found = watched ? browserWaitStep(steps, control) : null;
  const toolCallId = found?.toolCallId;
  return useMemo(
    () => (botId && toolCallId ? { botId, toolCallId } : null),
    [botId, toolCallId],
  );
}
