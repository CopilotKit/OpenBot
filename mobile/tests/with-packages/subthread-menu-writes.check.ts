/**
 * A subthread's menu writes on the phone, driven for real: the generated client, the phone's one query cache and the
 * Subthreads list as it reads, against a stand-in OpenBot that answers updateConversation, deleteConversation and
 * removeConversationMember as the server does. Delete and Leave take it out of the list at once, older pages included,
 * and it never comes back as pushed down; Rename names it in the list; Move to… sent again with the same pick is
 * carried once; a refusal comes back in the server's words.
 *
 *   cd mobile && bun test ./tests/with-packages/subthread-menu-writes.check.ts
 */
import { afterAll, beforeEach, expect, mock, test } from "bun:test";
import appConfig from "../../app.config";

const BASE = "/api/v2/organizations/org_work/conversations";

const summary = (id: string, title: string) => ({
  id,
  name: "Research",
  botIds: ["bot_research"],
  threadId: `t_${id}`,
  active: true,
  lastMessageAt: "2026-12-31T09:00:00Z",
  summary: title,
  opening: null,
  lastMessage: null,
  lastMessageBotId: null,
  createdAt: "2026-12-31T08:00:00Z",
  pinned: false,
  lastReadAt: null,
  canRename: true,
  task: false,
  work: [],
});

let held: ReturnType<typeof summary>[] = [];
const writes: {
  method: string;
  path: string;
  key: string | null;
  body: unknown;
}[] = [];
/** Moves the server applied, by Idempotency-Key. */
const applied = new Map<string, unknown>();

const server = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(incoming) {
    const { pathname } = new URL(incoming.url);
    if (pathname === "/api/v2/people/me/organizations")
      return Response.json({
        organizations: [
          {
            id: "org_work",
            slug: "work",
            name: "Work",
            role: "member",
            active: true,
          },
        ],
        canCreate: false,
        nextCursor: null,
      });
    if (pathname === BASE && incoming.method === "GET")
      return Response.json({ conversations: held, nextCursor: null });
    const [, id, rest] =
      pathname.slice(BASE.length).match(/^\/([^/]+)(\/.*)?$/) ?? [];
    const one = held.find((item) => item.id === id);
    const key = incoming.headers.get("Idempotency-Key");
    const body =
      incoming.method === "PATCH"
        ? await incoming.json().catch(() => null)
        : null;
    writes.push({ method: incoming.method, path: rest ?? "", key, body });
    if (!one)
      return Response.json(
        { detail: "Conversation not found.", code: "CONVERSATION_NOT_FOUND" },
        { status: 404 },
      );
    if (incoming.method === "DELETE") {
      held = held.filter((item) => item.id !== id);
      return new Response(null, { status: 204 });
    }
    const change = body as { title?: string | null; botId?: string };
    if (change.botId) {
      if (key && applied.has(key)) return Response.json(applied.get(key));
      if (change.botId === "bot_gone")
        return Response.json(
          { detail: "That Bot isn't available to you.", code: "BOT_NOT_FOUND" },
          { status: 404 },
        );
      one.botIds = [change.botId];
      one.threadId = `t_${id}_moved`;
      const answer = {
        botIds: one.botIds,
        threadId: one.threadId,
        name: "Sales",
      };
      if (key) applied.set(key, answer);
      return Response.json(answer);
    }
    if ("title" in change) {
      one.summary = change.title ?? "Written by OpenBot";
      return Response.json({ summary: one.summary });
    }
    return Response.json({});
  },
});

mock.module("../../src/auth", () => ({
  serverUrl: `http://127.0.0.1:${server.port}`,
  authClient: {
    getAccessToken: async () => "oba_signed-in",
    refreshAfterRefusal: async () => null,
  },
  renewHostedSignIn: async () => {},
  organizationStore: {
    read: async () => null,
    write: async () => {},
    forget: async () => {},
  },
}));
mock.module("expo-crypto", () => ({ randomUUID: () => crypto.randomUUID() }));
mock.module("expo-constants", () => ({ default: { expoConfig: appConfig } }));

const { setSignedInPerson } = await import("../../src/api");
const { queryClient } = await import("../../src/query-client");
const { NewestPages } = await import("../../src/newest-pages");
const { subthreadPages } = await import("../../src/subthreads/queries");
const writesModule = await import("../../src/subthreads/writes");
const {
  deleteSubthread,
  heldSummary,
  leaveSubthread,
  moveSubthread,
  renameSubthread,
} = writesModule;

async function until(ready: () => boolean) {
  for (let tries = 0; tries < 400 && !ready(); tries++)
    await new Promise((resolve) => setTimeout(resolve, 5));
  if (!ready()) throw new Error("never ready");
}

/** The Subthreads list on screen, as the tab reads it. */
async function list() {
  const pages = new NewestPages(
    queryClient,
    subthreadPages({
      botId: null,
      filter: "all",
      archived: false,
      personalOrder: false,
    }),
  );
  const close = pages.subscribe(() => {});
  await until(() => pages.getSnapshot().items !== undefined);
  return {
    ids: () => (pages.getSnapshot().items ?? []).map((item) => item.id),
    title: (id: string) =>
      pages.getSnapshot().items?.find((item) => item.id === id)?.summary,
    readNewest: pages.readNewest,
    close,
  };
}

beforeEach(() => {
  queryClient.clear();
  setSignedInPerson("ada");
  held = [summary("s_plan", "Q3 plan"), summary("s_notes", "Interview notes")];
  writes.length = 0;
  applied.clear();
});
afterAll(() => {
  server.stop(true);
});

test("Delete takes it out of the list at once, and it never comes back as pushed down", async () => {
  const shown = await list();
  expect(shown.ids()).toEqual(["s_plan", "s_notes"]);
  await deleteSubthread("s_plan");
  expect(writes.at(-1)).toMatchObject({ method: "DELETE", path: "" });
  expect(shown.ids()).toEqual(["s_notes"]);
  await shown.readNewest();
  expect(shown.ids()).toEqual(["s_notes"]);
  expect(heldSummary("s_plan")).toBeUndefined();
  shown.close();
});

test("Leave group takes the person's own member row out, and the subthread out of their list", async () => {
  const shown = await list();
  await leaveSubthread("s_notes", "ada");
  expect(writes.at(-1)).toMatchObject({
    method: "DELETE",
    path: "/members/ada",
  });
  expect(shown.ids()).toEqual(["s_plan"]);
  shown.close();
});

test("Rename names it in the list at once; an empty name gives it back to OpenBot", async () => {
  const shown = await list();
  await renameSubthread("s_plan", "  Q4 plan ");
  expect(writes.at(-1)?.body).toEqual({ title: "Q4 plan" });
  expect(shown.title("s_plan")).toBe("Q4 plan");
  expect(heldSummary("s_plan")?.summary).toBe("Q4 plan");
  await renameSubthread("s_plan", "   ");
  expect(writes.at(-1)?.body).toEqual({ title: null });
  shown.close();
});

test("Move to… sent again with the same pick is carried once, and the list shows its new Bot", async () => {
  const shown = await list();
  const key = "pick-1";
  await moveSubthread("s_plan", "bot_sales", key);
  await moveSubthread("s_plan", "bot_sales", key);
  const moves = writes.filter((one) => (one.body as { botId?: string })?.botId);
  expect(moves).toHaveLength(2);
  expect(moves.every((one) => one.key === key)).toBe(true);
  expect(applied.size).toBe(1);
  expect(heldSummary("s_plan")?.botIds).toEqual(["bot_sales"]);
  shown.close();
});

test("a refused move says why in the server's words, and changes nothing held", async () => {
  const shown = await list();
  await expect(moveSubthread("s_plan", "bot_gone", "pick-2")).rejects.toThrow(
    "That Bot isn't available to you.",
  );
  expect(heldSummary("s_plan")?.botIds).toEqual(["bot_research"]);
  shown.close();
});
