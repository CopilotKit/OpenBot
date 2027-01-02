import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ConversationActions } from "@/components/channels/conversation-actions";
import {
  HeaderCallButton,
  HeaderCallPanel,
} from "@/components/channels/header-call";
import {
  createCallSlot,
  useStartCallWhenAsked,
} from "@/components/channels/voice-call-slot";
import { ConversationOptions } from "@/components/main-chat/conversation-options";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { UndoProvider } from "@/components/redesign-shell/subthread-list/undo-toast";
import type { AgentChannel, ChannelSummary } from "@/lib/channels/queries";
import { channelKeys } from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { VoiceSession } from "@/lib/voice/session";
import { queryClient } from "@/query-client";
import {
  CONVERSATIONS_PATH,
  conversationPage,
  problem,
} from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A CONVERSATION'S OPTIONS AND ITS CALL, IN ITS HEAD (the new design).
 *
 * A Bot's main chat has Chat options; a subthread has Subthread options. A main chat offers no
 * Delete and no Move to…, in any menu; a subthread offers both, Move to… only where the person
 * drives it alone with its Bot. Archive from the options offers the frame's one Undo, which puts it
 * back. Call sits in the head and its controls stand in its place while it is on.
 */
beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});

const realFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = realFetch;
});

afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

const LEDGER = { id: "ledger", name: "Ledger" };

function conversation(overrides: Partial<AgentChannel>): AgentChannel {
  return {
    id: "sub-1",
    name: "Ledger",
    agentIds: [LEDGER.id],
    threadId: "thread-sub-1",
    active: true,
    lastMessageAt: null,
    ...overrides,
  } as AgentChannel;
}

function listed(
  channel: AgentChannel,
  more: Partial<ChannelSummary> = {},
): ChannelSummary {
  return {
    ...channel,
    summary: "Pricing page draft",
    lastMessage: null,
    lastMessageAgentId: null,
    createdAt: "2026-12-01T00:00:00.000Z",
    pinned: false,
    lastReadAt: null,
    canRename: true,
    ...more,
  } as ChannelSummary;
}

/** What each change to a conversation asked for, in order. */
const changes: unknown[] = [];

function serve(roster: ChannelSummary[] = []) {
  changes.length = 0;
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = String(input).split("?")[0] ?? "";
    if (method === "PATCH" && path.startsWith(CONVERSATIONS_PATH)) {
      changes.push({
        id: path.slice(CONVERSATIONS_PATH.length + 1),
        ...JSON.parse(String(init?.body)),
      });
      return Response.json({});
    }
    if (method === "GET" && path.endsWith("/routines"))
      return Response.json({ routines: [] });
    if (method === "GET" && path === CONVERSATIONS_PATH)
      return Response.json(conversationPage(roster));
    return problem(404, "Not found.");
  }) as unknown as typeof fetch;
}

function draw(channel: AgentChannel, summary?: ChannelSummary) {
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
    conversationBotChange: true,
  } satisfies DeploymentCapabilities);
  // The Bot's subthreads, as the list has them: where the options read its pin and archive.
  queryClient.setQueryData(channelKeys.byBot(LEDGER.id), {
    pages: [{ channels: summary ? [summary] : [], nextCursor: null }],
    pageParams: [""],
  });
  const root = createRootRoute({
    component: () => (
      <ShellProvider>
        <SidePanelProvider>
          <UndoProvider>
            <ConversationOptions bot={LEDGER} channel={channel} />
            <SidePanelHost />
          </UndoProvider>
        </SidePanelProvider>
      </ShellProvider>
    ),
  });
  const router = createRouter({
    routeTree: root,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

async function openMenu(view: ReturnType<typeof draw>, name: string) {
  fireEvent.click(
    await view.findByRole("button", { name: "Conversation options" }),
  );
  return view.findByRole("menu", { name });
}

function items(menu: HTMLElement): string[] {
  return within(menu)
    .getAllByRole("menuitem")
    .map((item) => item.getAttribute("data-action") ?? "");
}

test("a main chat's Chat options open its Bot's work, and never Delete or Move to…", async () => {
  serve();
  const main = conversation({ id: "main-ledger", main: true });
  const view = draw(main, listed(main));
  const menu = await openMenu(view, "Chat options");
  expect(items(menu)).toEqual([
    "new",
    "pin",
    "tasks",
    "routines",
    "goals",
    "bot-settings",
    "settings",
    "home",
  ]);
  expect(within(menu).queryByRole("menuitem", { name: /Delete/ })).toBeNull();
  expect(within(menu).queryByRole("menuitem", { name: /Move to/ })).toBeNull();
  fireEvent.click(
    within(menu).getByRole("menuitem", { name: "Pin conversation" }),
  );
  await waitFor(() => expect(changes).toEqual([{ id: main.id, pinned: true }]));
  const reopened = await openMenu(view, "Chat options");
  fireEvent.click(
    within(reopened).getByRole("menuitem", { name: "Unpin conversation" }),
  );
  await waitFor(() =>
    expect(changes).toEqual([
      { id: main.id, pinned: true },
      { id: main.id, pinned: false },
    ]),
  );
});

test("a main chat outside the subthread list reads its existing pin before offering a change", async () => {
  const main = conversation({ id: "main-ledger", main: true });
  serve([listed(main, { pinned: true })]);
  const view = draw(main);
  const menu = await openMenu(view, "Chat options");
  const unpin = await within(menu).findByRole("menuitem", {
    name: "Unpin conversation",
  });
  fireEvent.click(unpin);
  await waitFor(() =>
    expect(changes).toEqual([{ id: main.id, pinned: false }]),
  );
});

test("a subthread's options lead back to its Bot, and offer Move to… and Delete", async () => {
  serve();
  const sub = conversation({ originConversationId: "main-ledger" });
  const view = draw(sub, listed(sub));
  const menu = await openMenu(view, "Subthread options");
  await waitFor(() =>
    expect(items(menu)).toEqual([
      "back",
      "participants",
      "rename",
      "pin",
      "move",
      "routine",
      "bot-settings",
      "settings",
      "archive",
      "delete",
    ]),
  );
  expect(
    within(menu).getByRole("menuitem", { name: "Back to Ledger" }),
  ).toBeTruthy();
  fireEvent.click(
    within(menu).getByRole("menuitem", { name: "Delete subthread" }),
  );
  const question = await view.findByRole("dialog", {
    name: "Delete subthread?",
  });
  fireEvent.click(within(question).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
});

for (const [why, more] of [
  ["its Bot drives", { driver: "bot" }],
  ["shared", { shared: true }],
  ["a Bot works in", { busy: true }],
] as [string, Partial<ChannelSummary>][])
  test(`Move to… is left out of a subthread ${why}`, async () => {
    serve();
    const sub = conversation({ originConversationId: "main-ledger" });
    const view = draw(sub, listed(sub, more));
    const menu = await openMenu(view, "Subthread options");
    await waitFor(() => expect(items(menu)).toContain("archive"));
    expect(items(menu)).not.toContain("move");
  });

test("Archive from a subthread's options offers Undo, which brings it back", async () => {
  serve();
  const sub = conversation({ originConversationId: "main-ledger" });
  const view = draw(sub, listed(sub));
  const menu = await openMenu(view, "Subthread options");
  fireEvent.click(within(menu).getByRole("menuitem", { name: "Archive" }));
  await waitFor(() =>
    expect(changes).toEqual([{ id: "sub-1", archived: true }]),
  );
  fireEvent.click(await view.findByRole("button", { name: "Undo" }));
  await waitFor(() =>
    expect(changes).toEqual([
      { id: "sub-1", archived: true },
      { id: "sub-1", archived: false },
    ]),
  );
});

test("the classic gear's This conversation offers no Delete and no Move to… on a main chat", async () => {
  serve();
  const main = conversation({ id: "main-ledger", main: true });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    conversationBotChange: true,
  } satisfies DeploymentCapabilities);
  queryClient.setQueryData(channelKeys.list(), {
    pages: [{ channels: [listed(main)], nextCursor: null }],
    pageParams: [""],
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <ConversationActions
        botIds={[LEDGER.id]}
        channelId={main.id}
        leave={async () => {}}
        main
      />
    </QueryClientProvider>,
  );
  await view.findByRole("button", { name: "Pin conversation" });
  await settleReactWork();
  expect(view.queryByRole("button", { name: /Delete/ })).toBeNull();
  expect(view.queryByRole("button", { name: /Move conversation/ })).toBeNull();
});

test("Call in the head starts a call, its controls stand in its place, and End ends it", async () => {
  const slot = createCallSlot();
  let connects = 0;
  const session = new VoiceSession({
    channelId: "sub-1",
    // Connecting never finishes here: the call stays on, connecting, until it is ended.
    connect: () => {
      connects++;
      return new Promise(() => {});
    },
    askAgent: async () => "",
    context: () => "",
  });
  slot.publish({
    session,
    supported: true,
    open: () => void session.start(),
    name: "Ledger",
    seed: null,
    finish: null,
    taskRunning: false,
  });
  const view = render(
    <>
      <HeaderCallButton slot={slot} />
      <HeaderCallPanel slot={slot} />
    </>,
  );

  // Dictating: Call waits.
  act(() => slot.dictating(true));
  const call = await view.findByRole("button", { name: "Call" });
  await waitFor(() => expect(call.hasAttribute("disabled")).toBe(true));
  expect(call.getAttribute("title")).toBe("Finish dictation to call");
  act(() => slot.dictating(false));
  await waitFor(() => expect(call.hasAttribute("disabled")).toBe(false));

  await act(async () => {
    fireEvent.click(call);
  });
  const panel = await view.findByRole("region", {
    name: "Voice call with Ledger",
  });
  expect(within(panel).getByRole("status").textContent).toBe("Connecting…");
  expect(view.queryByRole("button", { name: "Call" })).toBeNull();
  await waitFor(() => expect(connects).toBe(1));

  const captions = within(panel).getByRole("button", { name: "Show captions" });
  fireEvent.click(captions);
  expect(captions.getAttribute("aria-expanded")).toBe("true");

  await act(async () => {
    fireEvent.click(
      within(panel).getByRole("button", { name: "End voice call" }),
    );
  });
  await waitFor(() =>
    expect(
      view.queryByRole("region", { name: "Voice call with Ledger" }),
    ).toBeNull(),
  );
  expect(view.getByRole("button", { name: "Call" })).toBeTruthy();
});

test("a subthread opened from its draft's Call starts calling once the chat publishes its call, and only once", async () => {
  const slot = createCallSlot();
  let connects = 0;
  const session = new VoiceSession({
    channelId: "sub-1",
    connect: () => {
      connects++;
      return new Promise(() => {});
    },
    askAgent: async () => "",
    context: () => "",
  });
  function Opened() {
    useStartCallWhenAsked(slot, true);
    return (
      <>
        <HeaderCallButton slot={slot} />
        <HeaderCallPanel slot={slot} />
      </>
    );
  }
  const view = render(<Opened />);
  // Nothing yet: the chat has not published its call.
  await settleReactWork();
  expect(connects).toBe(0);
  const call = {
    session,
    supported: true,
    open: () => void session.start(),
    name: "Ledger",
    seed: null,
    finish: null,
    taskRunning: false,
  };
  act(() => slot.publish(call));
  await view.findByRole("region", { name: "Voice call with Ledger" });
  await waitFor(() => expect(connects).toBe(1));
  // Ended, and published again as the chat redraws: no second call.
  await act(async () => {
    fireEvent.click(view.getByRole("button", { name: "End voice call" }));
  });
  act(() => slot.publish({ ...call, taskRunning: true }));
  await view.findByRole("button", { name: "Call" });
  await settleReactWork();
  expect(connects).toBe(1);
});
