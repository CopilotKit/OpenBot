import { afterAll, afterEach, beforeAll, expect, jest, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  focusManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { pluginKeys } from "@/lib/plugins/queries";
import { useAnyBotSkillCommands } from "@/lib/plugins/skill-commands";
import { BOT_GRANTS_READ_PATH, botGrantsPath } from "./bot-grants-api";
import { settleReactWork } from "./settle-react-work";

/**
 * What the home page asks the server for to fill its `/` menu, for an organization of 50 Bots, each
 * holding ~2,000 app actions across many apps and a couple of skills.
 *
 * The menu needs only the skills. It used to read every grant of every Bot, a page of 100 at a time,
 * and poll all of it every 15 seconds: 750 to 850 requests a minute from one idle browser
 * (2026-11-30). Then it asked each Bot for its skills once, one request a Bot, all at once: in an
 * organization of 50 Bots that was 50 requests in flight from one page, past the 24 a person may
 * have on a server, and OpenBot Cloud refused it with 429s (2026-12-09). Now it asks for every
 * Bot's skills in one request (readBotGrants, a hundred Bots a request), asks nothing while the page
 * sits there, and asks again only when something changes a Bot's grants or the person comes back
 * to the window.
 */

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;

const BOTS = Array.from({ length: 50 }, (_, index) => `bot-${index + 1}`);
/** A Bot whose skills run past readBotGrants's page, read on from its own list. */
const MANY_SKILLS_BOT = "bot-7";
const ACTIONS_PER_BOT = 2_000;
const SKILLS = [
  {
    slug: "standup",
    title: "Standup notes",
    summary: "Yesterday, as an update",
  },
  { slug: "triage", title: "Triage", summary: "Sort the inbox" },
];
const EXTRA_SKILL = {
  slug: "weekly-report",
  title: "Weekly report",
  summary: "Sums up the week",
};

/** Every grant one Bot holds, in the API's shape and order: its actions, then its skills. */
function grantsOf(skills: typeof SKILLS): Record<string, unknown>[] {
  const actions = Array.from({ length: ACTIONS_PER_BOT }, (_, index) => {
    const appId = `app-${String(index % 27).padStart(2, "0")}`;
    const name = `action-${String(index).padStart(4, "0")}`;
    return {
      id: `action:${appId}:${name}`,
      kind: "action",
      ref: `${appId}/${name}`,
      action: { appId, name, description: "", destructive: false, read: true },
      skill: null,
    };
  });
  return [
    ...actions,
    ...skills.map((skill) => ({
      id: `skill:${skill.slug}`,
      kind: "skill",
      ref: skill.slug,
      action: null,
      skill,
    })),
  ];
}

const HELD = grantsOf(SKILLS);
const HELD_BY_MANY = grantsOf([...SKILLS, EXTRA_SKILL]);
const heldBy = (botId: string) =>
  botId === MANY_SKILLS_BOT ? HELD_BY_MANY : HELD;

type Asked =
  | { read: "many"; botIds: string[]; kind: string | null }
  | { read: "one"; botId: string; kind: string | null; cursor: string | null };

/** A page of `listed` from `cursor`, as the API pages it: the cursor says where the last one ended. */
function pageOf(
  listed: Record<string, unknown>[],
  limit: number,
  cursor: string | null,
) {
  const from = cursor
    ? Number(Buffer.from(cursor, "base64url").toString("utf8"))
    : 0;
  const page = listed.slice(from, from + limit);
  const next = from + page.length;
  return {
    grants: page,
    nextCursor:
      next < listed.length
        ? Buffer.from(String(next)).toString("base64url")
        : null,
  };
}

/**
 * The server's two reads of Bots' grants as the API answers them: one Bot's list, and several Bots'
 * first pages together (readBotGrants, at most 100 Bots). `kind` narrows each, and `limit` caps a
 * page. Every request is recorded. `pageOfMany` is the most grants of one Bot readBotGrants answers
 * at once, so a Bot with more carries a cursor to its own list.
 */
function serveGrants(pageOfMany = 100, olderServer = false): Asked[] {
  const asked: Asked[] = [];
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://127.0.0.1",
      );
      if (url.pathname === BOT_GRANTS_READ_PATH && init?.method === "POST") {
        // An OpenBot from before readBotGrants answers its address as one it doesn't serve.
        if (olderServer)
          return NativeResponse.json(
            { status: 404, code: "NOT_FOUND", detail: "Not found." },
            {
              status: 404,
              headers: { "content-type": "application/problem+json" },
            },
          );
        const body = JSON.parse(String(init.body)) as {
          botIds: string[];
          kind?: string;
          limit?: number;
        };
        if (body.botIds.length > 100)
          return NativeResponse.json(
            { detail: "At most 100 Bots." },
            { status: 400 },
          );
        asked.push({
          read: "many",
          botIds: body.botIds,
          kind: body.kind ?? null,
        });
        const limit = Math.min(body.limit ?? 50, pageOfMany);
        return NativeResponse.json({
          bots: body.botIds
            .filter((botId) => BOTS.includes(botId))
            .map((botId) => {
              const held = heldBy(botId);
              const listed = body.kind
                ? held.filter((grant) => grant.kind === body.kind)
                : held;
              return { botId, ...pageOf(listed, limit, null) };
            }),
        });
      }
      const botId = BOTS.find((bot) => url.pathname === botGrantsPath(bot));
      if (!botId)
        return NativeResponse.json({ error: "Not found" }, { status: 404 });
      const kind = url.searchParams.get("kind");
      const cursor = url.searchParams.get("cursor");
      asked.push({ read: "one", botId, kind, cursor });
      const held = heldBy(botId);
      const listed = kind ? held.filter((grant) => grant.kind === kind) : held;
      return NativeResponse.json(
        pageOf(listed, Number(url.searchParams.get("limit") ?? 50), cursor),
      );
    },
    { preconnect: () => undefined },
  );
  return asked;
}

function renderHomeMenu(bots: readonly string[] = BOTS) {
  // As the app's own client: no retries in a test, and focus refetching left to each query.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = renderHook(() => useAnyBotSkillCommands(bots), { wrapper });
  return { client, view };
}

beforeAll(() => {
  GlobalRegistrator.register();
  setCurrentOrganization("default");
});
afterEach(() => {
  cleanup();
  jest.useRealTimers();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

test("the home page's / menu asks for every Bot's skills in one request, never one request a Bot", async () => {
  const asked = serveGrants();
  const { view } = renderHomeMenu();

  await waitFor(() =>
    expect(view.result.current.commands.map((command) => command.id)).toEqual([
      "standup",
      "triage",
      "weekly-report",
    ]),
  );
  expect(view.result.current.botsFor("standup")).toEqual(BOTS);
  expect(view.result.current.botsFor("weekly-report")).toEqual([
    MANY_SKILLS_BOT,
  ]);

  // One request naming all 50 Bots, for their skills alone; no Bot's own list is read.
  expect(asked).toEqual([
    { read: "many", botIds: [...BOTS].sort(), kind: "skill" },
  ]);
});

test("a Bot whose skills run past the first page is read on from its own list, from the cursor it was given", async () => {
  const asked = serveGrants(2);
  const { view } = renderHomeMenu();

  await waitFor(() =>
    expect(view.result.current.botsFor("weekly-report")).toEqual([
      MANY_SKILLS_BOT,
    ]),
  );
  expect(asked).toHaveLength(2);
  expect(asked[1]).toEqual({
    read: "one",
    botId: MANY_SKILLS_BOT,
    kind: "skill",
    cursor: Buffer.from("2").toString("base64url"),
  });
});

test("an OpenBot from before readBotGrants is asked the old way, each Bot's own list, and the menu is the same", async () => {
  const asked = serveGrants(100, true);
  const { view } = renderHomeMenu();

  await waitFor(() =>
    expect(view.result.current.commands.map((command) => command.id)).toEqual([
      "standup",
      "triage",
      "weekly-report",
    ]),
  );
  expect(view.result.current.botsFor("standup")).toEqual(BOTS);
  const own = asked.filter((request) => request.read === "one");
  expect(own).toHaveLength(BOTS.length);
  expect(own.every((request) => request.kind === "skill")).toBe(true);
});

test("more than a hundred Bots are asked for a hundred at a time", async () => {
  const many = Array.from({ length: 150 }, (_, index) => `bot-${index + 1}`);
  const asked = serveGrants();
  const { view } = renderHomeMenu(many);

  await waitFor(() =>
    expect(view.result.current.botsFor("standup")).toHaveLength(BOTS.length),
  );
  expect(asked.map((request) => request.read)).toEqual(["many", "many"]);
  expect(
    asked.map((request) =>
      request.read === "many" ? request.botIds.length : 0,
    ),
  ).toEqual([100, 50]);
});

/**
 * Move the fake clock on by `ms`, and let every request it started answer and every answer reach
 * the screen. Bun's fake timers have no async advance, so the promises are drained by hand.
 */
async function pass(ms: number): Promise<void> {
  await act(async () => {
    jest.advanceTimersByTime(ms);
    for (let turn = 0; turn < 200; turn += 1) await Promise.resolve();
  });
}

test("while the home page sits idle it asks nothing more, and asks again only when something changes a Bot's grants or the window is focused", async () => {
  jest.useFakeTimers();
  const asked = serveGrants();
  const { client, view } = renderHomeMenu();
  for (let turn = 0; turn < 30; turn += 1) await pass(10);
  expect(view.result.current.commands).toHaveLength(SKILLS.length + 1);
  expect(asked).toHaveLength(1);

  // Ten idle minutes, in the 15-second steps the old poll ran on: not one request.
  for (let step = 0; step < 40; step += 1) await pass(15_000);
  expect(asked).toHaveLength(1);

  // The person comes back to the window: every Bot's skills are asked for once more, together.
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  for (let turn = 0; turn < 10; turn += 1) await pass(10);
  expect(asked).toHaveLength(2);

  // Something changed a Bot's grants (a skill given, an app taken): asked once more, skills only.
  await act(async () => {
    void client.invalidateQueries({ queryKey: pluginKeys.all });
  });
  for (let turn = 0; turn < 10; turn += 1) await pass(10);
  expect(asked).toHaveLength(3);
  expect(asked.every((request) => request.kind === "skill")).toBe(true);
  expect(asked.every((request) => request.read === "many")).toBe(true);
  focusManager.setFocused(undefined);
});
