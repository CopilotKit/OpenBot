import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { HereNow } from "@/components/channels/here-now";
import { CONVERSATION_PRESENCE_MS } from "@/components/channels/use-conversation-presence";
import { deliverSharedLive } from "@/lib/live/shared-live";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

const CHANNEL = "shared-presence";
const ME = { id: "priya", email: "priya@example.test" };
const PRESENCE = conversationPath(CHANNEL, "/presence");

let presenceOn = true;
/** Who is in the conversation, when a test serves its members; unserved, the read fails. */
let group: GroupFixture | null = null;
const here = [
  { personId: ME.id, name: "Priya", since: "2026-12-03T10:00:00Z" },
  { personId: "grace", name: "Grace", since: "2026-12-03T10:01:00Z" },
];
const requests: [string, string, RequestInit | undefined][] = [];
const intervals: number[] = [];
let originalFetch: typeof fetch;
let originalSetInterval: typeof window.setInterval;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  originalSetInterval = window.setInterval;
  /*
   * Only the heartbeat is held back, so no second say lands mid-test. Every other interval runs as
   * it would: testing-library's `waitFor` polls on one (every 50 ms), and with it stretched too it
   * only looked again when the page changed, so a request that changes nothing on screen (leaving,
   * or reading that presence is off) was never seen.
   */
  window.setInterval = ((
    handler: TimerHandler,
    delay?: number,
    ...args: unknown[]
  ) => {
    intervals.push(delay ?? 0);
    return originalSetInterval(
      handler,
      delay === CONVERSATION_PRESENCE_MS ? 60 * 60_000 : delay,
      ...args,
    );
  }) as typeof window.setInterval;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    const method = (init?.method ?? "GET").toUpperCase();
    requests.push([method, url.pathname, init]);
    if (url.pathname === ME_PATH)
      return meResponse({ user: { id: ME.id, role: "user", email: ME.email } });
    if (url.pathname.endsWith("/settings/artifact-collaboration"))
      return Response.json({ presence: presenceOn, appsInPages: true });
    if (url.pathname === PRESENCE && method === "PUT")
      return Response.json({ people: here, nextCursor: null });
    if (url.pathname === PRESENCE && method === "DELETE")
      return new Response(null, { status: 204 });
    if (group) {
      const read = answerGroupRead(input, init, CHANNEL, group);
      if (read) return read;
    }
    return new Response(null, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  requests.length = 0;
  intervals.length = 0;
  presenceOn = true;
  group = null;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  window.setInterval = originalSetInterval;
  GlobalRegistrator.unregister();
});

function open(enabled = true) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <HereNow channelId={CHANNEL} enabled={enabled} />
    </QueryClientProvider>,
  );
}

const said = (method: string) =>
  requests.filter(([m, path]) => m === method && path === PRESENCE);

test("opening it says so, and says it again every 20 seconds", async () => {
  open();
  await waitFor(() => expect(said("PUT")).toHaveLength(1));
  expect(CONVERSATION_PRESENCE_MS).toBe(20_000);
  expect(intervals).toContain(20_000);
  // Each say is its own write.
  const [, , init] = said("PUT")[0] ?? [];
  expect(new Headers(init?.headers).get("Idempotency-Key")).toBeTruthy();
});

test("leaving says so", async () => {
  const view = open();
  await waitFor(() => expect(said("PUT")).toHaveLength(1));
  view.unmount();
  await waitFor(() => expect(said("DELETE")).toHaveLength(1));
  const [, , init] = said("DELETE")[0] ?? [];
  expect(init?.keepalive).toBe(true);
});

test("the people here are shown, but not the reader", async () => {
  const view = open();
  const group = await view.findByRole("region", { name: "Here now" });
  expect(group.querySelector('[aria-label="Grace"]')).not.toBeNull();
  expect(view.queryByLabelText(/Priya/)).toBeNull();
});

test("a presence frame replaces the list", async () => {
  const view = open();
  await view.findByLabelText("Grace");
  act(() =>
    deliverSharedLive({
      kind: "presence",
      conversationId: CHANNEL,
      present: [
        { personId: ME.id, name: "Priya" },
        { personId: "omar", name: "Omar" },
      ],
    }),
  );
  expect(view.queryByLabelText("Grace")).toBeNull();
  expect(view.getByLabelText("Omar")).not.toBeNull();
  // Everybody else left: nothing is drawn.
  act(() =>
    deliverSharedLive({
      kind: "presence",
      conversationId: CHANNEL,
      present: [{ personId: ME.id, name: "Priya" }],
    }),
  );
  expect(view.queryByRole("region", { name: "Here now" })).toBeNull();
});

/*
 * Taken out, still listed: the server lists whoever's page said it has the conversation open in the
 * last minute, so a person just taken out stays on it until their page stops. Found in the shared
 * conversations end-to-end run: Ines's face stayed in Morgan's header after Morgan took her out.
 */
test("somebody no longer in the conversation is not shown as here", async () => {
  group = {
    bots: [],
    people: [
      { userId: ME.id, email: ME.email, name: "Priya", creator: true },
      {
        userId: "grace",
        email: "grace@example.test",
        name: "Grace",
        creator: false,
      },
    ],
    messages: [],
  };
  const view = open();
  await view.findByLabelText("Grace");
  // Omar was taken out, and the server still lists him for up to a minute.
  act(() =>
    deliverSharedLive({
      kind: "presence",
      conversationId: CHANNEL,
      present: [
        { personId: ME.id, name: "Priya" },
        { personId: "grace", name: "Grace" },
        { personId: "omar", name: "Omar" },
      ],
    }),
  );
  await settleReactWork();
  expect(view.getByLabelText("Grace")).not.toBeNull();
  expect(view.queryByLabelText("Omar")).toBeNull();
});

test("with presence off nobody is shown and nothing is said again", async () => {
  presenceOn = false;
  const view = open();
  await waitFor(() =>
    expect(
      requests.some(([, path]) =>
        path.endsWith("/settings/artifact-collaboration"),
      ),
    ).toBe(true),
  );
  await settleReactWork();
  expect(said("PUT")).toHaveLength(0);
  expect(view.queryByRole("region", { name: "Here now" })).toBeNull();
});

test("a conversation that is not shared says nothing", async () => {
  open(false);
  await settleReactWork();
  expect(said("PUT")).toHaveLength(0);
});
