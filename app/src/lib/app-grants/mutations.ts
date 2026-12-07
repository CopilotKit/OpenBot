import { mutationOptions, type QueryClient } from "@tanstack/react-query";
import { batchUpdateBotGrants } from "@/lib/api/generated/bot-grants/bot-grants";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { inBackground } from "@/lib/in-background";
import { invalidatePlugins } from "@/lib/plugins/mutations";
import {
  type SharedUseApproval,
  sharedUseKeys,
} from "@/lib/plugins/shared-use";
import { appGrantKeys } from "./queries";

const FALLBACK = "Couldn't change that Bot.";

/** How many Bots a bulk grant writes to at once: enough to finish soon, few enough to be kind. */
export const GRANTS_AT_ONCE = 4;

/** Where a bulk grant has got to: how many Bots are done, out of how many. */
export type BulkGrantProgress = { done: number; total: number };

/** What a bulk grant came to: the Bots given the tools, and each Bot it couldn't, with why. */
export type BulkGrantOutcome = {
  granted: string[];
  failed: { agentId: string; failure: unknown }[];
};

/**
 * Give the same tools of one app to several Bots: one write per Bot (`batchUpdateBotGrants`), a few
 * Bots at a time, never one write per tool per Bot.
 *
 * Each Bot's write is whole or nothing, as the server makes it, so a Bot is either given every tool
 * chosen or none of them. One Bot refused never stops the others: the outcome names each Bot it
 * couldn't give them to, with the server's reason, so the screen can say so and offer it again.
 * `onProgress` hears each Bot finish.
 *
 * Read again once, when every Bot is done, whatever came of it: what landed before a refusal is real.
 */
export const grantToBotsMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: async (variables: {
      app: string;
      refs: readonly string[];
      agentIds: readonly string[];
      onProgress?: (progress: BulkGrantProgress) => void;
    }): Promise<BulkGrantOutcome> => {
      const outcome: BulkGrantOutcome = { granted: [], failed: [] };
      const total = variables.agentIds.length;
      const waiting = [...variables.agentIds];
      variables.onProgress?.({ done: 0, total });
      const worker = async () => {
        for (
          let agentId = waiting.shift();
          agentId;
          agentId = waiting.shift()
        ) {
          try {
            await batchUpdateBotGrants(
              organizationId(),
              agentId,
              { appId: variables.app, add: [...variables.refs], remove: [] },
              { "Idempotency-Key": idempotencyKey() },
              { fallback: FALLBACK },
            );
            outcome.granted.push(agentId);
          } catch (failure) {
            outcome.failed.push({ agentId, failure });
          }
          variables.onProgress?.({
            done: outcome.granted.length + outcome.failed.length,
            total,
          });
        }
      };
      await Promise.all(
        Array.from({ length: Math.min(GRANTS_AT_ONCE, total) }, worker),
      );
      return outcome;
    },
    onSettled: (_outcome, _error, variables) =>
      Promise.all([
        invalidatePlugins(queryClient),
        queryClient.invalidateQueries({ queryKey: appGrantKeys.all }),
        ...variables.agentIds.map((agentId) =>
          queryClient.invalidateQueries({
            queryKey: sharedUseKeys.bot(agentId),
          }),
        ),
      ]),
  });

/** Where a saved set came from: the sentence the model chose it from. */
export type AppGrantAuthoring = { source: "english"; text: string };

/**
 * Turn one app's actions on and off for one Bot as one change, with the sentence they were chosen
 * from. The server holds every action to the checks the page's switches are held to, refuses the
 * whole change if any fails, and records it once with the sentence.
 */
export const saveAppGrantsMutationOptions = (queryClient: QueryClient) =>
  mutationOptions({
    mutationFn: (variables: {
      agentId: string;
      app: string;
      add: string[];
      remove: string[];
      authoring?: AppGrantAuthoring;
      /** Who may use a Shared app's one account through this Bot, when none is approved yet. */
      approval?: SharedUseApproval;
    }) =>
      batchUpdateBotGrants(
        organizationId(),
        variables.agentId,
        {
          appId: variables.app,
          add: variables.add,
          remove: variables.remove,
          ...(variables.authoring ? { authoring: variables.authoring } : {}),
          ...(variables.approval ? { approval: variables.approval } : {}),
        },
        { "Idempotency-Key": idempotencyKey() },
        { fallback: FALLBACK },
      ),
    /*
     * Saved when the server answers: the card says so and closes then, and what the change moved
     * (the Bot's switches, its grants, its shared accounts) is read again behind the screen, not
     * before "Saving…" can stop.
     */
    onSuccess: (_response, variables) =>
      inBackground(
        invalidatePlugins(queryClient),
        queryClient.invalidateQueries({ queryKey: appGrantKeys.all }),
        queryClient.invalidateQueries({
          queryKey: sharedUseKeys.bot(variables.agentId),
        }),
      ),
  });
