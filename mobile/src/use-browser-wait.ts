import { useQueries } from "@tanstack/react-query";
import { useCallback, useMemo, useRef, useState } from "react";
import { ORGANIZATION_ID } from "./api";
import {
  cancelComputerControl,
  getComputerControl,
} from "./api/generated/computers/computers";
import type { ComputerControl } from "./api/generated/model";
import { type BrowserWait, browserWaitOf, type WaitStep } from "./browser-wait";
import { KINDS } from "./queries";
import { queryClient } from "./query-client";

/**
 * A Bot's computer's control state, under the key the Computer screen reads it by (app/computer.tsx), so the two share
 * one copy. Read when the conversation opens, and again only when the conversation events socket says the computer
 * changed (`computers`, ./live-updates.ts), as the approvals in a conversation are: never on a timer.
 */
export const controlKey = (botId: string) =>
  [...KINDS.computers, botId, "control", null] as const;

const NO_WAITS: BrowserWait[] = [];

/** Each read's answer, kept the same while none changes. A read that failed is no answer: the card draws nothing. */
const answers = (results: { data?: ComputerControl }[]) =>
  results.map((result) => result.data);

/**
 * What each Bot's computer in this conversation waits on the person for (./browser-wait.ts), and Cancel request.
 * Read only in a conversation where a Bot took a step: one that never did has no computer step to wait on.
 */
export function useBrowserWaits(
  botIds: readonly string[],
  steps: readonly WaitStep[],
  enabled: boolean,
) {
  const watched = enabled && steps.length > 0;
  const controls = useQueries({
    queries: botIds.map((botId) => ({
      queryKey: controlKey(botId),
      queryFn: () => getComputerControl(ORGANIZATION_ID, botId),
      enabled: watched,
    })),
    combine: answers,
  });
  // The steps are this Bot's only where the conversation has one Bot: only then may a request belong to its last step.
  const guess = botIds.length === 1;
  const found = useMemo<BrowserWait[]>(
    () =>
      watched
        ? botIds.flatMap((botId, at) => {
            const wait = browserWaitOf(botId, steps, controls[at], guess);
            return wait ? [wait] : [];
          })
        : NO_WAITS,
    [watched, botIds, steps, controls, guess],
  );
  // The steps change with every word a live run streams; what waits rarely does. Kept while it says the same, so the
  // conversation's rows aren't drawn again for nothing.
  const kept = useRef(NO_WAITS);
  if (JSON.stringify(kept.current) !== JSON.stringify(found))
    kept.current = found;
  const waits = kept.current;
  const [cancelling, setCancelling] = useState(false);
  const [problem, setProblem] = useState("");
  const cancel = useCallback(async (botId: string, requestId: string) => {
    setCancelling(true);
    setProblem("");
    try {
      queryClient.setQueryData(
        controlKey(botId),
        await cancelComputerControl(ORGANIZATION_ID, botId, { requestId }),
      );
    } catch (failure) {
      setProblem(
        failure instanceof Error && failure.message
          ? failure.message
          : "Couldn't cancel the request. Try again.",
      );
      void queryClient.invalidateQueries({ queryKey: controlKey(botId) });
    } finally {
      setCancelling(false);
    }
  }, []);
  return { waits, cancel, cancelling, problem };
}
