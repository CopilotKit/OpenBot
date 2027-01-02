import {
  type InfiniteData,
  mutationOptions,
  type QueryClient,
} from "@tanstack/react-query";
import {
  createBot,
  deleteBot,
  duplicateBot,
  hideBot,
  issueBotCallbackToken,
  pinBot,
  removeBotKey,
  revokeBotCallbackToken,
  unhideBot,
  unpinBot,
  updateBot,
  updateBotModelGateway,
} from "@/lib/api/generated/bots/bots";
import type {
  BotFinishName,
  CreateBotRequest,
  UpdateBotRequest,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { botAgentKeys } from "@/lib/bot-agents/queries";
import { channelKeys } from "@/lib/channels/queries";
import { deploymentCapabilitiesQueryOptions } from "@/lib/deployment/queries";
import { inBackground } from "@/lib/in-background";
import { drawAnswer, optimistically } from "@/lib/optimistic";
import { grantPlugin, revokePlugin } from "@/lib/plugins/mutations";
import {
  type AgentProfile,
  agentKeys,
  agentQueryOptions,
  type BotPage,
  type HandoffGrants,
  type ModelGateway,
} from "./queries";

/**
 * What a Bot is created with: api/openapi.yaml's `CreateBotRequest`, generated from the spec. A
 * change is `UpdateBotRequest`: only the fields that change (`changeBody`).
 */
export type AgentInput = CreateBotRequest;

/**
 * A fresh key for each write a person asks for. TanStack does not retry a mutation, so each attempt
 * is a new write; a retry of the same write would reuse its key.
 */
const once = () => ({ "Idempotency-Key": idempotencyKey() });

/** The sentence for every write here, since they all fail the same way to a reader. */
const FALLBACK = "Couldn't save that change to the Bot.";

/** Every Bot read again, for what the server derived that its answer to a write did not say. */
function invalidateAgents(queryClient: QueryClient) {
  return queryClient.invalidateQueries({ queryKey: agentKeys.all });
}

/**
 * A new Bot or a private copy joins Yours. Asking for Pinned, Shared and Included too
 * can occupy all four request slots, leaving the new Bot's own setup and route waiting
 * behind unrelated lists. Refresh searches and ungrouped lists as usual.
 */
function refreshAfterCreation(queryClient: QueryClient, bot: AgentProfile) {
  inBackground(
    queryClient.invalidateQueries({
      queryKey: agentKeys.all,
      predicate: ({ queryKey }) => {
        if (queryKey[1] !== "list") return true;
        const filter = queryKey[2] === "pages" ? queryKey[3] : queryKey[2];
        if (!filter || typeof filter !== "object") return true;
        if ("hidden" in filter && filter.hidden !== bot.hidden) return false;
        if (!("group" in filter) || !filter.group) return true;
        return (
          filter.group === "mine" || (filter.group === "pinned" && bot.pinned)
        );
      },
    }),
  );
}

/**
 * One Bot as the server just answered it, put where its page and every list of Bots read it, so the
 * screen a write leads to draws it at once. The refetch that follows (`inBackground`) corrects
 * whatever else the server decided.
 */
function putBot(queryClient: QueryClient, bot: AgentProfile) {
  queryClient.setQueryData(agentKeys.detail(bot.id), bot);
  changeEveryList(queryClient, (list) =>
    list.map((each) => (each.id === bot.id ? bot : each)),
  );
}

/**
 * `change` applied to every list of Bots held: the whole lists (an array) and the ones read a page
 * at a time (`botPagesQueryOptions`, each page's Bots), so a write shows at once on either.
 */
function changeEveryList(
  queryClient: QueryClient,
  change: (list: AgentProfile[]) => AgentProfile[],
) {
  queryClient.setQueriesData<AgentProfile[] | InfiniteData<BotPage>>(
    { queryKey: agentKeys.lists() },
    (data) => {
      if (data === undefined) return data;
      if (Array.isArray(data)) return change(data);
      if ("pages" in data)
        return {
          ...data,
          pages: data.pages.map((page) => ({
            ...page,
            bots: change(page.bots),
          })),
        };
      return data;
    },
  );
}

/**
 * A Bot that did not exist a moment ago, on the person's own list too, and at the head of every list
 * read newest first that holds it (Yours on the Bots page), so the roster draws it on top at once
 * rather than after the refetch that follows.
 */
function putNewBot(queryClient: QueryClient, bot: AgentProfile) {
  putBot(queryClient, bot);
  queryClient.setQueryData<AgentProfile[]>(
    agentKeys.list(bot.hidden),
    (list) =>
      list && !list.some((each) => each.id === bot.id) ? [...list, bot] : list,
  );
  queryClient.setQueriesData<InfiniteData<BotPage>>(
    {
      queryKey: [...agentKeys.lists(), "pages"],
      predicate: (query) => newestListHolds(query.queryKey[3], bot),
    },
    (data) => {
      const [first, ...rest] = data?.pages ?? [];
      if (!data || !first) return data;
      if (
        data.pages.some((page) => page.bots.some((each) => each.id === bot.id))
      )
        return data;
      return {
        ...data,
        pages: [{ ...first, bots: [bot, ...first.bots] }, ...rest],
      };
    },
  );
}

/**
 * Whether a page-at-a-time list (`botPagesQueryOptions`' key) is read newest first and a new Bot
 * belongs in it: the person's own list or its Yours, unsearched. A new Bot is theirs, not pinned and
 * not assigned to them, so it is in no other section.
 */
function newestListHolds(key: unknown, bot: AgentProfile): boolean {
  if (typeof key !== "object" || key === null) return false;
  const list = key as Record<string, unknown>;
  if (list.orderBy !== "newest" || list.scope !== "caller") return false;
  if (list.search !== "" || list.hidden !== bot.hidden) return false;
  if (list.group === null) return true;
  return list.group === "mine" && bot.mine && !bot.pinned && !bot.assignedToMe;
}

/** One Bot changed in place: `change` applied to it wherever it is read. */
function patchBot(
  queryClient: QueryClient,
  agentId: string,
  change: Partial<AgentProfile>,
) {
  queryClient.setQueryData<AgentProfile>(agentKeys.detail(agentId), (bot) =>
    bot ? { ...bot, ...change } : bot,
  );
  changeEveryList(queryClient, (list) =>
    list.map((each) => (each.id === agentId ? { ...each, ...change } : each)),
  );
}

/** One Bot taken off the person's list of the given kind (hidden or not). */
function dropFromList(
  queryClient: QueryClient,
  agentId: string,
  hidden: boolean,
) {
  queryClient.setQueryData<AgentProfile[]>(agentKeys.list(hidden), (list) =>
    list?.filter((each) => each.id !== agentId),
  );
}

export function createAgentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (input: AgentInput): Promise<AgentProfile> =>
      (
        await createBot(organizationId(), input, once(), {
          fallback: FALLBACK,
        })
      ).bot,
    onSuccess: (bot) => {
      putNewBot(queryClient, bot);
      refreshAfterCreation(queryClient, bot);
    },
  });
}

/**
 * What a change to a Bot is sent as. `change` names only what the person changed (`botChange` in
 * form.ts), never a field filled in from what the screen read, which another tab or a teammate may
 * have changed since: sent back, the old copy would overwrite theirs (a lost update).
 *
 * A server that says `partialBotChanges` keeps every field a change leaves out, so it gets the change
 * as it is, the way every major API's partial update takes one (Google AIP-134, Microsoft Graph,
 * GitHub, Notion, Stripe). Only an older server, which needs the name, title, what it does and
 * visibility on every change, gets those four as the Bot was last read, as every change was sent
 * before.
 *
 * A save waits for the server's answer rather than guess while it loads: the answer the app already
 * holds (every screen's frame reads it), or the read still on its way. Taken for an older server
 * while it loaded, a rename sent the Bot's visibility as the screen had read it, so a Bot a teammate
 * had just made private went back to everyone (the same rule as `sendWhenLoaded`, lib/audience.ts).
 */
/**
 * The server's `partialBotChanges`, waiting for its answer while it is on its way. A read that has
 * failed takes the body every server takes, every field, as OpenBot Mobile does (`botChangesTaken`),
 * without waiting out its retry.
 */
async function partialBotChanges(
  queryClient: QueryClient,
): Promise<boolean | undefined> {
  const options = deploymentCapabilitiesQueryOptions();
  const held = queryClient.getQueryData(options.queryKey);
  if (held) return held.partialBotChanges;
  if ((queryClient.getQueryState(options.queryKey)?.fetchFailureCount ?? 0) > 0)
    return undefined;
  // Read now, if no screen has: once, as a save does not wait out a retry either.
  return (
    await queryClient
      .ensureQueryData({ ...options, retry: false })
      .catch(() => undefined)
  )?.partialBotChanges;
}

async function changeBody(
  queryClient: QueryClient,
  agentId: string,
  change: UpdateBotRequest,
): Promise<UpdateBotRequest> {
  if ((await partialBotChanges(queryClient)) === true) return change;
  const whole =
    change.name !== undefined &&
    change.title !== undefined &&
    change.roleDescription !== undefined &&
    change.visibility !== undefined;
  if (whole) return change;
  const bot = await queryClient.ensureQueryData(agentQueryOptions(agentId));
  return {
    name: bot.name,
    title: bot.title,
    roleDescription: bot.roleDescription,
    visibility: bot.visibility,
    ...change,
  };
}

export function updateAgentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      agentId: string;
      /** Only what changes: see `changeBody`. */
      input: UpdateBotRequest;
    }): Promise<AgentProfile> =>
      (
        await updateBot(
          organizationId(),
          variables.agentId,
          await changeBody(queryClient, variables.agentId, variables.input),
          once(),
          { fallback: FALLBACK },
        )
      ).bot,
    // A conversation is called by its Bot's name, so a rename shows in the sidebar and the header.
    onSuccess: (bot) => {
      putBot(queryClient, bot);
      inBackground(
        invalidateAgents(queryClient),
        queryClient.invalidateQueries({ queryKey: channelKeys.all }),
      );
    },
  });
}

/**
 * Draw one Bot in a finish from now on, for everybody who sees it (updateBot's `finish`). Shown at
 * once on the Bot (`optimistically`), and taken back with the server's reason when it refuses. Only
 * this Bot changes: its lists take the answer when it comes, and nothing is written to another Bot.
 */
export function setAgentFinishMutationOptions(
  queryClient: QueryClient,
  agentId: string,
) {
  const queryKey = agentKeys.detail(agentId);
  return mutationOptions({
    ...optimistically<BotFinishName, AgentProfile>(queryClient, {
      mutationKey: [...queryKey, "finish"],
      queryKey,
      apply: (bot, finish) => ({ ...bot, finish }),
      refresh: [queryKey, agentKeys.lists()],
    }),
    mutationFn: async (finish: BotFinishName): Promise<AgentProfile> =>
      (
        await updateBot(
          organizationId(),
          agentId,
          await changeBody(queryClient, agentId, { finish }),
          once(),
          { fallback: FALLBACK },
        )
      ).bot,
    onSuccess: (bot, _finish, kept) => {
      drawAnswer(queryClient, queryKey, bot, kept);
      changeEveryList(queryClient, (list) =>
        list.map((each) => (each.id === bot.id ? bot : each)),
      );
    },
  });
}

/**
 * A private copy of a Bot. It starts with none of the person's connected apps (`connectedApps:
 * "none"`, kept as their decision on the server); New Bot then gives it the ones they ticked.
 */
export function duplicateAgentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (agentId: string): Promise<AgentProfile> =>
      (
        await duplicateBot(
          organizationId(),
          agentId,
          once(),
          { connectedApps: "none" },
          { fallback: FALLBACK },
        )
      ).bot,
    onSuccess: (bot) => {
      putNewBot(queryClient, bot);
      refreshAfterCreation(queryClient, bot);
    },
  });
}

export function setAgentHiddenMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { agentId: string; hidden: boolean }) => {
      const write = variables.hidden ? hideBot : unhideBot;
      await write(organizationId(), variables.agentId, once(), {
        fallback: FALLBACK,
      });
    },
    // Off the list it was on: hiding a Bot leads back to the roster, which must not still show it.
    onSuccess: (_done, { agentId, hidden }) => {
      patchBot(queryClient, agentId, { hidden });
      dropFromList(queryClient, agentId, !hidden);
      inBackground(invalidateAgents(queryClient));
    },
  });
}

export function setAgentPinnedMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: { agentId: string; pinned: boolean }) => {
      const write = variables.pinned ? pinBot : unpinBot;
      await write(organizationId(), variables.agentId, once(), {
        fallback: FALLBACK,
      });
    },
    onSuccess: (_done, { agentId, pinned }) => {
      patchBot(queryClient, agentId, { pinned });
      inBackground(invalidateAgents(queryClient));
    },
  });
}

/** Every Bot delete, so what reads a Bot can tell it is being deleted from this browser. */
export const deleteAgentMutationKey = [...agentKeys.all, "delete"] as const;

/**
 * Delete a Bot. What was read of it (the Bot itself, its handoffs) stops existing with it, so it is
 * removed rather than read again: a read would ask for a Bot that is gone and answer 404, which the
 * Bot's page, still up while the list of Bots is read again, used to do on its way back to Bots.
 * Every other Bot read is refreshed.
 */
export function deleteAgentMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationKey: deleteAgentMutationKey,
    mutationFn: async (agentId: string) => {
      await deleteBot(organizationId(), agentId, once(), {
        fallback: FALLBACK,
      });
    },
    onSuccess: async (_result, agentId) => {
      // Each of one Bot's reads is keyed ["agents", <read>, <Bot id>].
      const ofThisBot = {
        queryKey: agentKeys.all,
        predicate: (query: { queryKey: readonly unknown[] }) =>
          query.queryKey[2] === agentId,
      };
      // A read of it already on its way is dropped too, not left to land in the cache.
      await queryClient.cancelQueries(ofThisBot);
      queryClient.removeQueries(ofThisBot);
      // How it worked goes with it, and the agents it used now count one Bot fewer.
      const itsDelegation = { queryKey: botAgentKeys.delegation(agentId) };
      await queryClient.cancelQueries(itsDelegation);
      queryClient.removeQueries(itsDelegation);
      // Off every list at once, so the roster a delete leads back to no longer shows it.
      changeEveryList(queryClient, (list) =>
        list.filter((each) => each.id !== agentId),
      );
      inBackground(
        queryClient.invalidateQueries({ queryKey: botAgentKeys.list() }),
        queryClient.invalidateQueries({
          queryKey: agentKeys.all,
          predicate: (query) => query.queryKey[2] !== agentId,
        }),
      );
    },
  });
}

/**
 * Issue this Bot a credential for calling tools back, and hand it over once.
 *
 * The token is in this response and nowhere else, ever again, so the caller has to show it to the
 * person immediately. Calling this on a Bot that already has one rotates it, which is how a leaked
 * token is retired.
 *
 * The key is shown on the server's answer, which also says the Bot now has one; the Bot is read
 * again behind it, so the press does not wait on a second round trip.
 */
export function issueCallbackTokenMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (agentId: string): Promise<string> =>
      (
        await issueBotCallbackToken(organizationId(), agentId, once(), {
          fallback: FALLBACK,
        })
      ).token,
    onSuccess: (_token, agentId) => {
      patchBot(queryClient, agentId, { hasCallbackToken: true });
      inBackground(invalidateAgents(queryClient));
    },
  });
}

/**
 * Take the credential away. The Bot may still talk; it may not reach anything outside a chat. The
 * server answers with the Bot as it now is, without one, which the screen draws at once.
 */
export function revokeCallbackTokenMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (agentId: string): Promise<AgentProfile> =>
      (
        await revokeBotCallbackToken(organizationId(), agentId, once(), {
          fallback: FALLBACK,
        })
      ).bot,
    onSuccess: (bot) => {
      putBot(queryClient, bot);
      inBackground(invalidateAgents(queryClient));
    },
  });
}

/**
 * Stop sending a key to the address a Bot runs at (removeBotKey). Setting or replacing one is
 * `updateAgentMutationOptions` with the update's write-only `auth`; the key is never read back, so
 * the Bot read again says only that none is set (`hasAuth`).
 */
export function removeAgentKeyMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (agentId: string): Promise<AgentProfile> =>
      (
        await removeBotKey(organizationId(), agentId, once(), {
          fallback: FALLBACK,
        })
      ).bot,
    onSuccess: (bot) => {
      putBot(queryClient, bot);
      inBackground(invalidateAgents(queryClient));
    },
  });
}

/**
 * Let a connected Bot run on this OpenBot's models, or stop it (updateBotModelGateway). An admin's
 * switch: the server refuses anybody else. Its answer is the whole `BotModelGateway`, so it goes into
 * the cache as it came; the refetch of the Bot behind it picks up anything else the switch changed.
 */
export function setModelGatewayMutationOptions(queryClient: QueryClient) {
  return mutationOptions({
    mutationFn: async (variables: {
      agentId: string;
      on: boolean;
    }): Promise<ModelGateway> =>
      updateBotModelGateway(
        organizationId(),
        variables.agentId,
        { on: variables.on },
        once(),
        { fallback: FALLBACK },
      ),
    onSuccess: (gateway, { agentId }) => {
      queryClient.setQueryData(agentKeys.modelGateway(agentId), gateway);
      inBackground(invalidateAgents(queryClient));
    },
  });
}

/**
 * Whether one Bot may hand work to another.
 *
 * The same grant every other grant is (replaceBotGrant, deleteBotGrant), addressed `bot:<Bot id>`,
 * so the audit row and the refusals are the ones already in place: an administrator only, never a
 * Bot on itself, and never onto a Bot that does not exist.
 *
 * DIRECTIONAL, and the two ids are easy to swap: `agentId` is the Bot doing the asking and `ref` is
 * the Bot it may reach. Granted the other way round it reads as working and hands over nothing.
 *
 * The switch moves in the frame it is pressed in (`optimistically`) and is dimmed until the server
 * answers: what a Bot may reach is never shown settled before the server says so. A refusal puts it
 * back. Each write is keyed by the asking Bot ({@link handoffGrantWriteKey}), so a row can tell its
 * own write is out without the others waiting on it.
 */
export function setHandoffGrantMutationOptions(
  queryClient: QueryClient,
  agentId: string,
) {
  return mutationOptions({
    ...optimistically<HandoffGrantChange, HandoffGrants>(queryClient, {
      mutationKey: handoffGrantWriteKey(agentId),
      queryKey: agentKeys.handoff(agentId),
      apply: (handoff, { ref, granted }) => ({
        ...handoff,
        reachable: granted
          ? [...handoff.reachable.filter((id) => id !== ref), ref]
          : handoff.reachable.filter((id) => id !== ref),
      }),
      refresh: [agentKeys.all],
    }),
    mutationFn: async (variables: HandoffGrantChange) => {
      const grant = {
        kind: "bot" as const,
        ref: variables.ref,
        agentId: variables.agentId,
      };
      if (variables.granted) {
        await grantPlugin(grant);
        return;
      }
      await revokePlugin(grant);
    },
  });
}

/** One handoff switch pressed. */
export type HandoffGrantChange = {
  /** The Bot doing the asking. */
  agentId: string;
  /** The Bot it may reach. */
  ref: string;
  granted: boolean;
};

/** Every handoff write for one asking Bot, so its rows can tell which of them is out. */
export const handoffGrantWriteKey = (agentId: string) =>
  [...agentKeys.handoff(agentId), "write"] as const;
