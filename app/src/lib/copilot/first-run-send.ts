import type { Message } from "@ag-ui/core";
import type { QueryClient } from "@tanstack/react-query";
import { buildFirstRun, type FirstRun } from "@/lib/copilot/first-run";
import type { FirstRunSource } from "@/lib/copilot/first-run-source";
import { firstRunBody } from "@/lib/copilot/run-parts";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import type { ConversationModelInput } from "@/lib/models/queries";
import type { FirstTaskRun } from "@/lib/onboarding/first-task";
import { sharesOnboardingData } from "@/lib/onboarding/telemetry";

/**
 * THE FIRST RUN, AND THE PICK, GO WITH THE REQUEST THAT MAKES THE CONVERSATION, for every way a
 * conversation is made with its first message: New chat and Home (createConversation) and a new
 * subthread (createSubthread).
 *
 * WHY. A model picked before the first message used to turn the run in the create off, and a new
 * subthread never carried its run. Either way the app made the conversation, saved the pick, opened
 * the screen, waited for it to be ready and only then posted the run: four to six requests in a row
 * before the Bot was asked anything, each queued behind the new screen's own reads. ChatGPT, Grok and
 * the AI SDK's chat template start the answer in the request that creates the chat. Now the pick rides
 * the create as `model`, saved by the server before the run starts, and the run rides it too; the
 * server starts it there, through the chat runtime exactly as the screen's run request would go.
 */

/** Which create takes the run: a conversation's since `firstRunInCreate`, a subthread's since `firstRunWithPicks`. */
export type FirstRunCreate = "conversation" | "subthread";

/**
 * Whether a first run goes with this create, with `pick` saved before it: only where the screen joins
 * runs through the thread's gateway (Intelligence mode: see `useStartChannel`), where the server says
 * it takes them, and never with files to upload or a choice about approvals to save first, which the
 * run must not leave without.
 */
export function firstRunGoesWithCreate(
  source: (() => FirstRunSource) | null,
  queries: QueryClient,
  input: {
    create: FirstRunCreate;
    pick: ConversationModelInput | null | undefined;
    files: number;
    skipApprovals: boolean | null | undefined;
  },
): boolean {
  if (source === null || source().copilotkit.runtimeMode !== "intelligence")
    return false;
  if (input.files > 0) return false;
  if (input.skipApprovals !== null && input.skipApprovals !== undefined)
    return false;
  const capabilities = queries.getQueryData<DeploymentCapabilities>(
    deploymentKeys.capabilities(),
  );
  // A pick rides only a server that saves it with the create; one from before that starts the run alone.
  const withPicks = capabilities?.firstRunWithPicks === true;
  if (input.create === "subthread") return withPicks;
  return (
    capabilities?.firstRunInCreate === true &&
    (withPicks || !pickSays(input.pick))
  );
}

/** Whether a pick asks for a model or an effort of its own. */
export function pickSays(
  pick: ConversationModelInput | null | undefined,
): pick is ConversationModelInput {
  return pick != null && (pick.model !== null || pick.effort !== null);
}

/** A new conversation's first run, built as its screen would send it, and the form it is sent in. */
export async function firstRunToSend(
  source: () => FirstRunSource,
  queries: QueryClient,
  botId: string,
  message: Message,
  firstTaskRun?: FirstTaskRun,
): Promise<{
  run: FirstRun;
  body: Record<string, unknown>;
  carried: string[];
}> {
  const built = await buildFirstRun({
    ...source(),
    queries,
    botId,
    message,
  });
  /*
   * Onboarding's first task goes as the screen's own run marks it (`deliver`): its id, and, where the
   * person shares onboarding data, the marker the server joins the run to the onboarding attempt by.
   * Without them the run the server starts here is never joined.
   */
  const run = firstTaskRun
    ? {
        ...built,
        runId: firstTaskRun.runId,
        ...((await sharesOnboardingData())
          ? {
              forwardedProps: {
                ...built.forwardedProps,
                openbotOnboarding: firstTaskRun,
              },
            }
          : {}),
      }
    : built;
  const { body, carried } = await firstRunBody(run, queries);
  // The server sets the thread: the conversation's, made in the same request.
  const { threadId: _setByTheServer, ...sendable } = body;
  return { run, body: sendable, carried };
}
