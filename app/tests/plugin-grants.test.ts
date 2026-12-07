import { afterEach, expect, test } from "bun:test";
import { MutationObserver, QueryClient } from "@tanstack/react-query";
import {
  grantPlugin,
  revokePlugin,
  setPluginGrantMutationOptions,
} from "../src/lib/plugins/mutations";
import { botGrantPath } from "./bot-grants-api";

/**
 * Granting a batch of tools, and what a batch is allowed to cost.
 *
 * The admin dialog grants a tool per Bot per tick, so choosing two Bots and twelve tools is
 * twenty-four writes. Every one of them used to go through the grant mutation, which invalidates
 * every plugin query and waits for the refetch — so most of the wait was re-reading a list hidden
 * behind the dialog. `grantPlugin` is the write on its own, and the caller refetches once at the
 * end. These pin that the write is unchanged and that the refetch is not attached to it.
 */

const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
});

type SeenRequest = { url: string; init: RequestInit | undefined };

function capturingFetch(status: number, body: unknown) {
  const seen: SeenRequest[] = [];
  globalThis.fetch = (async (url: unknown, init?: RequestInit) => {
    seen.push({ url: String(url), init });
    return new Response(body === undefined ? null : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return seen;
}

test("one grant is one PUT at the grant's address under the Bot", async () => {
  const seen = capturingFetch(200, {});

  await grantPlugin({ agentId: "agent-1", kind: "mcp", ref: "notion/search" });

  expect(seen).toHaveLength(1);
  expect(seen[0]?.url).toBe(botGrantPath("agent-1", "action:notion:search"));
  expect(seen[0]?.init?.method).toBe("PUT");
  // A grant with no approval carries nothing else.
  expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({});
});

test("a skill and another Bot are addressed by their own kind", async () => {
  const seen = capturingFetch(200, {});

  await grantPlugin({ agentId: "agent-1", kind: "skill", ref: "triage" });
  await grantPlugin({ agentId: "agent-1", kind: "bot", ref: "knowledge" });

  expect(seen.map((request) => request.url)).toEqual([
    botGrantPath("agent-1", "skill:triage"),
    botGrantPath("agent-1", "bot:knowledge"),
  ]);
});

test("taking away what the Bot doesn't have is done, not refused", async () => {
  capturingFetch(404, {
    type: "https://open.bot/errors/bot-grant-not-found",
    title: "Grant not found.",
    status: 404,
    detail: "This Bot doesn't have that.",
    code: "BOT_GRANT_NOT_FOUND",
  });

  await expect(
    revokePlugin({ agentId: "agent-1", kind: "skill", ref: "triage" }),
  ).resolves.toBeUndefined();
});

test("a batch of grants is N grant requests and nothing else", async () => {
  const seen = capturingFetch(200, {});

  for (const ref of ["notion/search", "notion/fetch", "notion/create"]) {
    await grantPlugin({ agentId: "agent-1", kind: "mcp", ref });
  }

  // Three writes, and no read in between: the refetch belongs to the caller, once, at the end.
  expect(seen.map((request) => request.init?.method)).toEqual([
    "PUT",
    "PUT",
    "PUT",
  ]);
});

test("a refused grant carries the server's own sentence", async () => {
  capturingFetch(403, { error: "That Agent is defined by the package." });

  await expect(
    grantPlugin({ agentId: "agent-1", kind: "mcp", ref: "notion/search" }),
  ).rejects.toThrow("That Agent is defined by the package.");
});

test("granting one on its own still carries its refetch", async () => {
  const seen = capturingFetch(200, {});
  /*
   * A real client, through a real `MutationObserver`: the refetch waits for the last grant in
   * flight (`optimistically`), which only a client that is running the write can say.
   */
  const queryClient = new QueryClient({
    defaultOptions: { mutations: { retry: false } },
  });
  const invalidated: unknown[] = [];
  const invalidate = queryClient.invalidateQueries.bind(queryClient);
  queryClient.invalidateQueries = ((filters: never) => {
    invalidated.push(filters);
    return invalidate(filters);
  }) as typeof queryClient.invalidateQueries;
  /*
   * ON SETTLE RATHER THAN ON SUCCESS. A grant (replaceBotGrant) upserts the grant and then files the
   * trail row, with no catch over either, so a refusal from it is not evidence that the grant did
   * not land — see `invalidatePlugins`, which makes the argument for the whole surface. `onSettled`
   * is the one slot that runs on both outcomes; `plugin-mutation-refresh.test.ts` is where the
   * refused half is pinned, for this write and the thirteen that share its shape.
   */
  await new MutationObserver(
    queryClient,
    setPluginGrantMutationOptions(queryClient),
  ).mutate({
    agentId: "agent-1",
    granted: true,
    kind: "mcp",
    ref: "notion/search",
  });

  expect(seen).toHaveLength(1);
  expect(invalidated).toEqual([
    { queryKey: ["plugins"] },
    { queryKey: ["enterprise", "overview"] },
  ]);
});
