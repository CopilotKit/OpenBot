import { infiniteQueryOptions, queryOptions } from "@tanstack/react-query";
import {
  getBot,
  getBotHandoff,
  getBotModelGateway,
  listBots,
  readBots,
  testBotConnection,
} from "@/lib/api/generated/bots/bots";
import type {
  Bot,
  BotHandoff,
  BotModelGateway,
  BotVisibility,
  ListBotsGroup,
  ListBotsOrderBy,
  ListBotsScope,
} from "@/lib/api/generated/model";
import { idempotencyKey, organizationId } from "@/lib/api/request";
import { ClientError } from "@/lib/client";
import { type Failure, failureOf } from "@/lib/load-failure";

export type AgentVisibility = BotVisibility;

/**
 * A coworker as the browser sees it: the `Bot` of api/openapi.yaml, generated from the spec.
 *
 * `canManage`, `mine`, `systemOwned` and the isolation fields are server-decided facts; components
 * render from the returned flags rather than recomputing ownership rules. What each field means is
 * written once, in the spec.
 */
export type AgentProfile = Bot;

/**
 * Whether this is an agent shared with you: made public by somebody else, not your own.
 *
 * Written once so every list of "shared with you" — the home screen's carousel among them — filters
 * through this rule rather than a copy of it.
 */
export function isSharedWithYou(agent: AgentProfile): boolean {
  return !agent.mine && agent.visibility === "public";
}

export const agentKeys = {
  all: ["agents"] as const,
  /** Every list of Bots, to refetch them together. A prefix of each `list`. */
  lists: () => ["agents", "list"] as const,
  /** A person's own list keeps the key it always had; Admin's list of every Bot has its own. */
  list: (hidden = false, scope: ListBotsScope = "caller") =>
    scope === "caller"
      ? (["agents", "list", { hidden }] as const)
      : (["agents", "list", { hidden, scope }] as const),
  detail: (agentId: string) => ["agents", "detail", agentId] as const,
  botRouteDetail: (agentId: string) =>
    ["agents", "bot-route-detail", agentId] as const,
  handoff: (agentId: string) => ["agents", "handoff", agentId] as const,
  modelGateway: (agentId: string) =>
    ["agents", "model-gateway", agentId] as const,
};

/**
 * Whether a connected Bot runs on this OpenBot's models: the `BotModelGateway` of
 * api/openapi.yaml. `on` is the admin's switch; `inUse` is what the next run does, decided by the
 * server (on, the Bot's address says it can, and this OpenBot can offer it). A screen renders the
 * verdicts and never recomputes `inUse` from the other three.
 */
export type ModelGateway = BotModelGateway;

/**
 * Which Bots one Bot may hand work to, and whether this OpenBot lets it: the `BotHandoff` of
 * api/openapi.yaml.
 *
 * `enabled` is separate from the grants because the two fail differently: with it false, a grant
 * is a row nothing will ever read, so the screen says so instead of offering a switch wired to
 * nothing.
 * `grantable` false means every grant would be refused, and the screen says that once instead of
 * letting each switch bounce with the same message.
 */
export type HandoffGrants = BotHandoff;

/**
 * Every Bot in the list, page by page.
 *
 * The API pages every list (`cursor`, `limit`, `nextCursor`), and every screen here wants the whole
 * roster, so this reads to the end. A server that hands back the cursor it was given is a server
 * that would never end the list, so a repeated cursor ends it too.
 */
async function everyBot(
  hidden: boolean,
  scope: ListBotsScope,
  signal: AbortSignal,
): Promise<AgentProfile[]> {
  const bots: AgentProfile[] = [];
  const seen = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await listBots(
      organizationId(),
      {
        ...(hidden ? { hidden } : {}),
        ...(scope === "caller" ? {} : { scope }),
        limit: 100,
        ...(cursor ? { cursor } : {}),
      },
      { signal, fallback: "Couldn't load your Bots." },
    );
    bots.push(...page.bots);
    if (cursor) seen.add(cursor);
    cursor = page.nextCursor ?? undefined;
  } while (cursor && !seen.has(cursor));
  return bots;
}

/**
 * How long a list of Bots is taken as current. Every change made here reads it again (each Bot
 * write invalidates `agentKeys.all`), as does the conversation socket's `bots` hint, which says a
 * Bot changed somewhere else. Within this, a screen or an avatar that mounts uses the list already
 * read; past it, the next one to mount reads it again.
 */
export const BOT_LIST_FRESH_MS = 5 * 60_000;

/**
 * The Bots a screen lists. `scope` is `caller` everywhere a person sees, picks or talks to a Bot,
 * and `organization` on Admin's screens only (`useBotListScope`, lib/agents/list-scope.tsx).
 *
 * NOT READ AGAIN ON EVERY MOUNT. Each avatar, reply and picker that shows a Bot holds this list, and
 * with no `staleTime` each one that mounted read the whole list again, page by page.
 */
export function agentListQueryOptions(
  hidden = false,
  scope: ListBotsScope = "caller",
) {
  return queryOptions({
    queryKey: agentKeys.list(hidden, scope),
    queryFn: ({ signal }): Promise<AgentProfile[]> =>
      everyBot(hidden, scope, signal),
    staleTime: BOT_LIST_FRESH_MS,
  });
}

/**
 * Which page of Bots a screen reads: a person's list or Admin's (`scope`), the shown or the hidden
 * ones, one section of a person's list (`group`), a search on the server, and the order. Everything
 * left out reads the whole list in its own order, a page at a time.
 */
export type BotPagesFilter = {
  hidden?: boolean;
  scope?: ListBotsScope;
  group?: ListBotsGroup;
  search?: string;
  orderBy?: ListBotsOrderBy;
  /** How many a page holds; the API's default (50) when left out. */
  limit?: number;
};

export type BotPage = { bots: AgentProfile[]; nextCursor: string | null };

/** The filter as one key part: a field left out and one at its default are the same list. */
function pagesKey(filter: BotPagesFilter) {
  return {
    hidden: filter.hidden ?? false,
    scope: filter.scope ?? "caller",
    group: filter.group ?? null,
    search: filter.search?.trim() ?? "",
    orderBy: filter.orderBy ?? "created",
    limit: filter.limit ?? null,
  };
}

/**
 * Bots a page at a time, for a screen that lists them: the first page shows at once and the next is
 * read when asked for, and a search asks the server, so a Bot past the first page is found. Under
 * `agentKeys.lists()`, so every Bot write that refetches the lists refetches these too.
 */
export function botPagesQueryOptions(filter: BotPagesFilter = {}) {
  const key = pagesKey(filter);
  return infiniteQueryOptions({
    queryKey: [...agentKeys.lists(), "pages", key] as const,
    initialPageParam: "",
    queryFn: async ({ pageParam, signal }): Promise<BotPage> => {
      const page = await listBots(
        organizationId(),
        {
          ...(key.hidden ? { hidden: true } : {}),
          ...(key.scope === "caller" ? {} : { scope: key.scope }),
          ...(key.group ? { group: key.group } : {}),
          ...(key.search ? { search: key.search } : {}),
          ...(key.orderBy === "created" ? {} : { orderBy: key.orderBy }),
          ...(key.limit ? { limit: key.limit } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
        { signal, fallback: "Couldn't load your Bots." },
      );
      return { bots: page.bots, nextCursor: page.nextCursor ?? null };
    },
    getNextPageParam: (page: BotPage) => page.nextCursor ?? undefined,
    staleTime: BOT_LIST_FRESH_MS,
  });
}

/** The most Bots one request names (readBots, api/openapi.yaml). */
const IDS_PER_REQUEST = 100;

/**
 * Some Bots by id, for a screen that has ids and wants their names, avatars or owners: Admin's
 * check-in counts, a saved setting per Bot, the Bots on the Needs you board. One request per
 * hundred (readBots, the ids in its body), never the whole list. A Bot the caller can't see, or that
 * is gone, is simply not in the answer; the shown and the hidden ones are read alike.
 */
export function botsByIdQueryOptions(
  ids: readonly string[],
  scope: ListBotsScope = "caller",
) {
  const wanted = [...new Set(ids)].sort();
  return queryOptions({
    queryKey: [...agentKeys.lists(), "ids", { scope, ids: wanted }] as const,
    queryFn: async ({ signal }): Promise<AgentProfile[]> => {
      const chunks: string[][] = [];
      for (let start = 0; start < wanted.length; start += IDS_PER_REQUEST)
        chunks.push(wanted.slice(start, start + IDS_PER_REQUEST));
      const answers = await Promise.all(
        chunks.map((chunk) =>
          readBots(
            organizationId(),
            { ids: chunk, ...(scope === "caller" ? {} : { scope }) },
            { "Idempotency-Key": idempotencyKey() },
            { signal, fallback: "Couldn't load these Bots." },
          ),
        ),
      );
      return answers.flatMap((answer) => answer.bots);
    },
    enabled: wanted.length > 0,
    staleTime: BOT_LIST_FRESH_MS,
  });
}

export function agentQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: agentKeys.detail(agentId),
    queryFn: async ({ signal }): Promise<AgentProfile> =>
      (
        await getBot(organizationId(), agentId, {
          signal,
          fallback: "Couldn't load this Bot.",
        })
      ).bot,
  });
}

/**
 * Whether a Bot is, right now, not one this person can use: the read of it answers "not found".
 *
 * A verdict about this moment, asked when a message to the Bot was refused, so it is not cached:
 * only the API's own 404 says the Bot is gone, and only a read that answered says it is still there.
 * A read that could not be made, or a server that broke, says nothing about the Bot, and is thrown
 * as it came, so the caller claims neither (`failedRunReason`). OpenBot holding off (a move, or the
 * organization's database briefly out of reach) is thrown the same way, and said calmly.
 */
export async function botNoLongerUsable(agentId: string): Promise<boolean> {
  try {
    await getBot(organizationId(), agentId);
    return false;
  } catch (error) {
    if (error instanceof ClientError && error.status === 404) return true;
    throw error;
  }
}

export function agentHandoffQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: agentKeys.handoff(agentId),
    queryFn: ({ signal }): Promise<HandoffGrants> =>
      getBotHandoff(organizationId(), agentId, {
        signal,
        fallback: "Could not load which Bots this one may ask",
      }),
  });
}

export function agentModelGatewayQueryOptions(agentId: string) {
  return queryOptions({
    queryKey: agentKeys.modelGateway(agentId),
    queryFn: ({ signal }): Promise<ModelGateway> =>
      getBotModelGateway(organizationId(), agentId, {
        signal,
        fallback: "Couldn't load whether this Bot uses OpenBot's models.",
      }),
  });
}

/**
 * What the server said when it tried the endpoint. A refusal is kept whole, so a hold (OpenBot
 * moving the organization) is drawn calmly rather than as an unreachable address (lib/load-failure.tsx).
 */
export type ConnectionVerdict =
  | { ok: true; events: string[] }
  | { ok: false; reason: Failure };

/** What a person reads when the test itself could not be run. */
const UNTESTED = "The connection could not be tested.";

/**
 * Ask the server to reach a Bot's address, from where a run will reach it.
 *
 * A plain function rather than a factory: the answer is about this moment, nothing caches it, and
 * there is no key for anything to invalidate. Fails closed, like the other verdicts here: an
 * address that cannot be tested is reported as unreachable, with the server's own sentence when it
 * gave one, rather than thrown at the form.
 *
 * The unsaved key is sent so the test matches the form as it stands, not as it was last saved.
 */
export async function testAgentConnection(
  endpoint: string,
  key: string,
): Promise<ConnectionVerdict> {
  try {
    const verdict = await testBotConnection(
      organizationId(),
      {
        endpoint,
        ...(key.trim() ? { headers: { Authorization: key.trim() } } : {}),
      },
      { "Idempotency-Key": idempotencyKey() },
      { fallback: UNTESTED },
    );
    if (verdict.ok) return { ok: true, events: verdict.events };
    return { ok: false, reason: { message: verdict.reason ?? UNTESTED } };
  } catch (error) {
    // A refusal carries the server's sentence (or UNTESTED); a request that never arrived does not.
    return {
      ok: false,
      reason: failureOf(error instanceof ClientError ? error : null, UNTESTED),
    };
  }
}
