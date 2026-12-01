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
import { botGrantsPath } from "./bot-grants-api";
import { settleReactWork } from "./settle-react-work";

/**
 * What the home page asks the server for to fill its `/` menu, for an organization like the one that
 * slowed OpenBot Cloud on 2026-11-30: 29 Bots, each holding ~2,000 app actions across many apps and a
 * couple of skills.
 *
 * The menu needs only the skills. It used to read every grant of every Bot, a page of 100 at a time
 * (20 pages a Bot), and poll all of it every 15 seconds: 750 to 850 requests a minute from one idle
 * browser. Now it asks each Bot for its skills once, asks nothing while the page sits there, and asks
 * again only when something changes a Bot's grants or the person comes back to the window.
 */

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;

const BOTS = Array.from({ length: 29 }, (_, index) => `bot-${index + 1}`);
const ACTIONS_PER_BOT = 2_000;
const SKILLS = [
  {
    slug: "standup",
    title: "Standup notes",
    summary: "Yesterday, as an update",
  },
  { slug: "triage", title: "Triage", summary: "Sort the inbox" },
];

/** Every grant one Bot holds, in the API's shape and order: its actions, then its skills. */
function grantsOf(): Record<string, unknown>[] {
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
  const skills = SKILLS.map((skill) => ({
    id: `skill:${skill.slug}`,
    kind: "skill",
    ref: skill.slug,
    action: null,
    skill,
  }));
  return [...actions, ...skills];
}

const HELD = grantsOf();

type Asked = { botId: string; kind: string | null };

/**
 * The server's list of a Bot's grants as the API pages it: `kind` narrows it, `limit` caps a page,
 * and the cursor continues where the last page ended. Every request is recorded.
 */
function serveGrants(): Asked[] {
  const asked: Asked[] = [];
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0]) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://127.0.0.1",
      );
      const botId = BOTS.find((bot) => url.pathname === botGrantsPath(bot));
      if (!botId)
        return NativeResponse.json({ error: "Not found" }, { status: 404 });
      const kind = url.searchParams.get("kind");
      asked.push({ botId, kind });
      const listed = kind ? HELD.filter((grant) => grant.kind === kind) : HELD;
      const limit = Number(url.searchParams.get("limit") ?? 50);
      const cursor = url.searchParams.get("cursor");
      const from = cursor
        ? Number(Buffer.from(cursor, "base64url").toString("utf8"))
        : 0;
      const page = listed.slice(from, from + limit);
      const next = from + page.length;
      return NativeResponse.json({
        grants: page,
        nextCursor:
          next < listed.length
            ? Buffer.from(String(next)).toString("base64url")
            : null,
      });
    },
    { preconnect: () => undefined },
  );
  return asked;
}

function renderHomeMenu() {
  // As the app's own client: no retries in a test, and focus refetching left to each query.
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, refetchOnWindowFocus: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  const view = renderHook(() => useAnyBotSkillCommands(BOTS), { wrapper });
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

test("the home page's / menu asks each Bot for its skills once, one request a Bot, and nothing else", async () => {
  const asked = serveGrants();
  const { view } = renderHomeMenu();

  await waitFor(() =>
    expect(view.result.current.commands.map((command) => command.id)).toEqual([
      "standup",
      "triage",
    ]),
  );
  expect(view.result.current.botsFor("standup")).toEqual(BOTS);

  // One request for each of the 29 Bots, each asking for its skills alone.
  expect(asked).toHaveLength(BOTS.length);
  expect(new Set(asked.map((request) => request.botId)).size).toBe(BOTS.length);
  expect(asked.every((request) => request.kind === "skill")).toBe(true);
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
  // The first read: every Bot's answer, page after page, on the fake clock.
  for (let turn = 0; turn < 30; turn += 1) await pass(10);
  expect(view.result.current.commands).toHaveLength(SKILLS.length);
  const loaded = asked.length;
  expect(loaded).toBe(BOTS.length);

  // Ten idle minutes, in the 15-second steps the old poll ran on: not one request.
  for (let step = 0; step < 40; step += 1) await pass(15_000);
  expect(asked).toHaveLength(loaded);

  // The person comes back to the window: each Bot's skills are asked for once more.
  await act(async () => {
    focusManager.setFocused(false);
    focusManager.setFocused(true);
  });
  await pass(10);
  expect(asked).toHaveLength(loaded + BOTS.length);

  // Something changed a Bot's grants (a skill given, an app taken): asked once more, skills only.
  await act(async () => {
    void client.invalidateQueries({ queryKey: pluginKeys.all });
  });
  await pass(10);
  expect(asked).toHaveLength(loaded + 2 * BOTS.length);
  expect(asked.every((request) => request.kind === "skill")).toBe(true);
  focusManager.setFocused(undefined);
});
