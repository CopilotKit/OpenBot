import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { GroupChat } from "@/components/channels/group-chat";
import { groupKeys } from "@/lib/groups";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { approvalInboxResponse } from "./approvals-api";
import { answerBotsList } from "./bots-api";
import {
  answerGroupRead,
  conversationPath,
  type GroupFixture,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

const CHANNEL = "shared-turns";
const ADA = "ada";
const PRIYA = {
  userId: "priya",
  email: "priya@example.test",
  name: "Priya",
  creator: true,
};
const MARCUS = {
  userId: "marcus",
  email: "marcus@example.test",
  name: "Marcus",
  creator: false,
};

type Line = GroupFixture["messages"][number];
const botLine = (over: Partial<Line>): Line => ({
  id: "m1:ada",
  ownerUserId: PRIYA.userId,
  agentId: ADA,
  text: "",
  status: "running",
  createdAt: new Date().toISOString(),
  ...over,
});
let group: GroupFixture;
const withMessages = (messages: Line[]): GroupFixture => ({
  bots: [{ id: ADA, name: "Ada" }],
  people: [PRIYA, MARCUS],
  messages: [
    {
      id: "m1",
      ownerUserId: PRIYA.userId,
      agentId: null,
      text: "go",
      status: "completed",
      createdAt: new Date().toISOString(),
    },
    ...messages,
  ],
});
let stopAnswer: () => Response = () => new Response(null, { status: 204 });
let readAnswer: (() => Response | undefined) | null = null;
const requests: [string, string][] = [];
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(String(input), "http://localhost");
    requests.push([init?.method ?? "GET", url.pathname]);
    if (url.pathname.endsWith("/stop")) return stopAnswer();
    if (url.pathname === ME_PATH)
      return meResponse({
        user: { id: MARCUS.userId, role: "user", email: MARCUS.email },
      });
    const bots = answerBotsList(url, init, {
      visible: [{ id: ADA, name: "Ada", avatarSeed: ADA }],
    });
    if (bots) return bots;
    const override = readAnswer?.();
    if (override && url.pathname.includes(`/conversations/${CHANNEL}`))
      return override;
    const read = answerGroupRead(url, init, CHANNEL, group);
    if (read) return read;
    const approvals = approvalInboxResponse(url.pathname, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (approvals) return approvals;
    return new Response(null, { status: 404 });
  }) as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  requests.length = 0;
  stopAnswer = () => new Response(null, { status: 204 });
  readAnswer = null;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

async function open({ shared }: { shared: boolean }) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <GroupChat channelId={CHANNEL} shared={shared} />,
    }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(view.queryByText("go")).not.toBeNull());
  return view;
}

test("a turn waiting for its Bot says so, and only its asker can cancel it", async () => {
  group = withMessages([botLine({ status: "queued" })]);
  const view = await open({ shared: true });
  expect(view.getByText("Waiting for its turn")).not.toBeNull();
  expect(view.getByText(/asked by Priya/)).not.toBeNull();
  expect(view.queryByRole("button", { name: "Cancel" })).toBeNull();
});

/*
 * ONLY THE PERSON WHO ASKED STOPS IT, as in Claude in Slack and Microsoft Teams. The reader here is
 * Marcus: Priya's turn gives him nothing to press; his own has Stop.
 */
test("only the person who asked can stop a running turn", async () => {
  group = withMessages([botLine({ status: "running", text: "So far" })]);
  const others = await open({ shared: true });
  await others.findByText("So far");
  expect(others.queryByRole("button", { name: "Stop" })).toBeNull();
  cleanup();
  queryClient.clear();
  group = withMessages([
    botLine({ status: "running", text: "So far", ownerUserId: MARCUS.userId }),
  ]);
  const view = await open({ shared: true });
  fireEvent.click(await view.findByRole("button", { name: "Stop" }));
  await waitFor(() =>
    expect(requests).toContainEqual([
      "POST",
      conversationPath(CHANNEL, "/messages/m1%3Aada/stop"),
    ]),
  );
});

test("a stopped turn keeps its words and says who stopped it", async () => {
  group = withMessages([
    botLine({
      status: "stopped",
      text: "Half an answer",
      stoppedBy: MARCUS.userId,
    }),
  ]);
  const view = await open({ shared: true });
  expect(view.getByText("Half an answer")).not.toBeNull();
  expect(view.getByText("Stopped by you.")).not.toBeNull();
});

test("a group conversation that is not shared shows none of this", async () => {
  group = withMessages([
    botLine({ status: "running", text: "So far", ownerUserId: MARCUS.userId }),
  ]);
  const view = await open({ shared: false });
  expect(view.queryByRole("button", { name: "Stop" })).toBeNull();
  expect(view.queryByText(/asked by/)).toBeNull();
});

test("a status this app does not know still draws as a reply", async () => {
  group = withMessages([
    botLine({ status: "handed-over", text: "Carried on elsewhere" }),
  ]);
  const view = await open({ shared: true });
  expect(view.getByText("Carried on elsewhere")).not.toBeNull();
});

test("pressing Stop on a turn that has just ended shows no error", async () => {
  group = withMessages([
    botLine({ status: "running", text: "So far", ownerUserId: MARCUS.userId }),
  ]);
  stopAnswer = () =>
    problem(409, "That reply has already finished.", "CONVERSATION_TURN_OVER");
  const view = await open({ shared: true });
  fireEvent.click(await view.findByRole("button", { name: "Stop" }));
  await waitFor(() =>
    expect(requests.some(([, path]) => path.endsWith("/stop"))).toBe(true),
  );
  expect(view.queryByRole("alert")).toBeNull();
});

test("a person taken out while reading is told they no longer have access", async () => {
  group = withMessages([botLine({ status: "running", text: "So far" })]);
  const view = await open({ shared: true });
  readAnswer = () =>
    problem(404, "Couldn't find that conversation.", "CONVERSATION_NOT_FOUND");
  await queryClient.refetchQueries();
  await waitFor(
    () =>
      expect(
        view.container.querySelector("[data-slot=access-lost]"),
      ).toBeTruthy(),
    { timeout: 3000 },
  );
  expect(view.queryByText("So far")).toBeNull();
});

test("while a Bot works in a shared conversation, the others can still send", async () => {
  group = withMessages([botLine({ status: "running", text: "So far" })]);
  const view = await open({ shared: true });
  await view.findByText("So far");
  const composer = view.container.querySelector('[data-slot="composer"]');
  expect(composer?.getAttribute("aria-busy")).toBe("false");
});

test("a message that names no Bot is not shown as being answered", async () => {
  group = withMessages([]);
  const view = await open({ shared: true });
  await settleReactWork();
  expect(view.queryByText("Thinking")).toBeNull();
});

test("while a Bot waits for an answer, what it waits for is read again until it shows", async () => {
  group = withMessages([botLine({ status: "waiting", text: "" })]);
  await open({ shared: true });
  const waitsPath = conversationPath(CHANNEL, "/waits");
  await waitFor(() =>
    expect(requests.some(([, path]) => path === waitsPath)).toBe(true),
  );
  /*
   * The read's own interval, not a second request: TanStack Query loads before this file registers
   * the test DOM, takes itself to be on a server, and starts no interval at all here.
   */
  const waits = queryClient
    .getQueryCache()
    .find({ queryKey: groupKeys.waits(CHANNEL) });
  const every = waits?.observers[0]?.options.refetchInterval;
  expect(typeof every === "function" && waits ? every(waits) : every).toBe(
    1_500,
  );
});

test("a Stop the server refuses says so", async () => {
  group = withMessages([
    botLine({ status: "running", text: "So far", ownerUserId: MARCUS.userId }),
  ]);
  stopAnswer = () => problem(500, "Something went wrong.", "INTERNAL");
  const view = await open({ shared: true });
  fireEvent.click(await view.findByRole("button", { name: "Stop" }));
  expect(await view.findByRole("alert")).not.toBeNull();
});

test("a Stop refused because someone else asked says only they can, in plain words", async () => {
  group = withMessages([
    botLine({ status: "running", text: "So far", ownerUserId: MARCUS.userId }),
  ]);
  stopAnswer = () =>
    problem(
      403,
      "Only the person who asked can stop this.",
      "CONVERSATION_ONLY_ASKER",
    );
  const view = await open({ shared: true });
  fireEvent.click(await view.findByRole("button", { name: "Stop" }));
  expect((await view.findByRole("alert")).textContent).toBe(
    "Only the person who asked that Bot can do this.",
  );
});

test("a turn waiting on someone else's answer says whom it is waiting on", async () => {
  group = withMessages([botLine({ status: "waiting", text: "" })]);
  const view = await open({ shared: true });
  expect(await view.findByText("Waiting on Priya.")).not.toBeNull();
  expect(view.queryByRole("button", { name: "Stop" })).toBeNull();
});
