import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { homeRecipient, recipientRows } from "@openbot/shared/home-recipient";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { FirstGreeting } from "@/components/bots/first-greeting";
import {
  followUpDraftKey,
  forgetHeldFilesInMemory,
  hasUnsentDraft,
} from "@/components/channels/composer/saved-draft";
import { takeSendOnOpen } from "@/components/channels/composer/send-on-open";
import { takeFirstMessage } from "@/components/channels/transcript-messages";
import { MainChatHeading } from "@/components/main-chat/main-chat-heading";
import { useStartSubthread } from "@/components/main-chat/use-start-subthread";
import { OrganizationBoundary } from "@/components/organizations/organization-boundary";
import { RailFooter } from "@/components/redesign-shell/bot-rail/rail-footer";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
} from "@/components/redesign-shell/side-panel/side-panel";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { type AuthenticatedUser, authKeys } from "@/lib/auth/queries";
import { takeFailedStart } from "@/lib/channels/pending-start";
import {
  type AgentChannel,
  channelKeys,
  FIRST_ROSTER_PAGE,
} from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { mainChatKeys } from "@/lib/main-chat/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { cardNeededShown, hideCardNeeded } from "@/lib/plan/card-needed";
import { queryClient as appClient } from "@/query-client";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { Route as NewSubthreadRoute } from "@/routes/_authed/_app/new-subthread";
import {
  delayedBody,
  noContent,
  ORGANIZATION_PATH,
  problem,
} from "./conversations-api";
import { drawHomeWithoutSidebarToggle } from "./home-fallback-routing.fixture";
import { signedInForEachTest } from "./signed-in";

/*
 * Ann is signed in, for every test: what the page keeps of hers is kept as hers (tests/signed-in.ts).
 * One person for the whole file: OpenBot answering another person as signed in forgets the page and
 * reads everything again as theirs (lib/auth/person-change.ts), which would drop what a test seeded.
 */
const ANN: AuthenticatedUser = {
  id: "ann",
  email: "ann@example.com",
  name: "Ann",
  role: "member",
  onboarding: null,
};
signedInForEachTest(ANN);

await drawHomeWithoutSidebarToggle();

/**
 * HOME SENDS INTO THE BOT'S MAIN CHAT, AND NEW SUBTHREAD MAKES A REAL SUBTHREAD OF IT ON ITS FIRST
 * SEND, in the new design where OpenBot keeps main chats (HANDOFF "Home" and "Start a separate
 * conversation"; OpenBot Mobile's Home and blank subthread do the same).
 *
 * Found in the chat-area sweep of the 1.5 redesign: with the switch on, Home still started a new
 * conversation for every message, and New Subthread opened New chat, so the main chat the design is
 * built around was only half there. These hold the real paths: the message handed to the
 * conversation's own screen, which sends it as the browser's run with every tool the browser offers a
 * Bot, the pill that picks the Bot, the links Home keeps (`?bot=`, `?ask=`), and New Subthread's
 * subthread, whose heading leads back to its Bot.
 */
beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1280,
    height: 900,
  });
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
  document.documentElement.dataset.redesign = "";
});

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  cleanup();
  appClient.clear();
  forgetHeldFilesInMemory();
  setCurrentOrganization("default");
  hideCardNeeded();
  takeFailedStart();
  localStorage.clear();
});

afterAll(() => {
  delete document.documentElement.dataset.redesign;
  GlobalRegistrator.unregister();
});

function agent(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: overrides.id,
    builtIn: false,
    canManage: true,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    mine: true,
    name: "Agent",
    roleDescription: "",
    systemOwned: false,
    title: "Title",
    visibility: "private",
    ...overrides,
  };
}

const GENERAL = agent({
  id: "general",
  name: "General Assistant",
  packageBotId: "general-assistant",
});
const WRITER = agent({
  id: "writer",
  name: "Writer",
  roleDescription: "Drafts launch emails",
});
const CHIEF = agent({ id: "chief", name: "Chief of Staff" });

/** Main chats on: the redesign switch and a server that keeps main chats, as the app reads them. */
function clientWith(bots: AgentProfile[], mainChats = true) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  return seedHome(queryClient, bots, mainChats);
}

function seedHome(
  queryClient: QueryClient,
  bots: AgentProfile[],
  mainChats = true,
) {
  queryClient.setQueryData(agentKeys.list(false), bots);
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    mainChats,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: mainChats,
  } satisfies DeploymentCapabilities);
  return queryClient;
}

type Write = {
  path: string;
  body: Record<string, unknown>;
  key: string | null;
};

/**
 * The server's main chats and subthreads, as S1 serves them; every other read answers nothing. A
 * subthread asked for again under the same Idempotency-Key is the one already made, as the API
 * promises. `loseFirstSubthread` makes the first subthread asked for and loses the answer, as a
 * dropped connection does.
 */
function installServer(
  writes: Write[],
  {
    loseFirstSubthread = false,
    holdMain,
    holdSubthread,
    holdMessage,
    observe,
  }: {
    loseFirstSubthread?: boolean;
    holdMain?: ReturnType<typeof delayedBody>["hold"];
    holdSubthread?: ReturnType<typeof delayedBody>["hold"];
    holdMessage?: ReturnType<typeof delayedBody>["hold"];
    observe?: (path: string, method: string) => void;
  } = {},
) {
  const mains = new Set<string>();
  let subthreads = 0;
  const subthreadOfKey = new Map<string, number>();
  let lose = loseFirstSubthread;
  const conversation = (id: string, botIds: string[], more = {}) => ({
    id,
    name: "Conversation",
    botIds,
    threadId: `thread-${id}`,
    active: true,
    lastMessageAt: null,
    ...more,
  });
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), "http://localhost").pathname;
      if (path === "/api/copilotkit/info")
        return Response.json({
          version: "fixture",
          agents: {},
          mode: "sse",
          telemetryDisabled: true,
        });
      observe?.(path, init?.method ?? "GET");
      if (
        init?.method === "DELETE" &&
        path === `${ORGANIZATION_PATH}/conversations/sub-1`
      )
        return noContent();
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const key = new Headers(init?.headers).get("Idempotency-Key");
      // Writes to the API; the chat runtime's own start-up probe is not one.
      if (init?.method === "POST" && path.startsWith("/api/v2/"))
        writes.push({ path, body, key });
      const main = path.match(/\/bots\/([^/]+)\/main-conversation$/);
      if (main && init?.method === "POST") {
        const botId = main[1] ?? "";
        const created = !mains.has(botId);
        const opened = Response.json({
          conversation: conversation(`main-${botId}`, [botId], { main: true }),
          created,
        });
        const reply = holdMain ? await holdMain(opened, init.signal) : opened;
        holdMain = undefined;
        if (reply.ok) mains.add(botId);
        return reply;
      }
      const sub = path.match(/\/conversations\/(main-([^/]+))\/subthreads$/);
      if (sub && init?.method === "POST") {
        const again = key ? subthreadOfKey.get(key) : undefined;
        const number = again ?? ++subthreads;
        if (key) subthreadOfKey.set(key, number);
        if (lose) {
          lose = false;
          return Response.json(
            { title: "Unavailable", detail: "Try again in a moment." },
            { status: 503 },
          );
        }
        const created = Response.json(
          {
            conversation: conversation(
              `sub-${number}`,
              [sub[2] ?? "", ...(body.botIds ?? [])],
              {
                name: "New subthread",
                originConversationId: sub[1],
                driver: "person",
              },
            ),
          },
          { status: 201 },
        );
        return holdSubthread ? holdSubthread(created, init.signal) : created;
      }
      // Today's start: a new conversation for the message.
      if (
        path === `${ORGANIZATION_PATH}/conversations` &&
        init?.method === "POST"
      )
        return Response.json(
          { conversation: conversation("new-1", body.botIds ?? []) },
          { status: 201 },
        );
      if (path.endsWith("/messages") && init?.method === "POST") {
        const reply = Response.json(
          { id: body.id, queued: true },
          { status: 202 },
        );
        return holdMessage ? holdMessage(reply, init.signal) : reply;
      }
      if (path.endsWith("/people/me/chief-of-staff"))
        return Response.json({
          chiefOfStaff: {
            botId: "chief",
            name: "Chief of Staff",
            conversationId: "chief-conversation",
            checkInId: "chief-check-in",
            createdAt: "2026-12-16T09:00:00.000Z",
            lastRun: null,
            nextSweepAt: null,
            covered: 1,
          },
          off: null,
        });
      return Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

function Opened() {
  const channelId = useParams({
    strict: false,
    select: (params) => (params as { channelId?: string }).channelId,
  });
  return <p data-opened={channelId}>Opened {channelId}</p>;
}

function renderHome(queryClient: QueryClient, entry = "/") {
  const rootRoute = createRootRoute({
    component: () => (
      <OrganizationBoundary>
        <Outlet />
      </OrganizationBoundary>
    ),
  });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      validateSearch: HomeRoute.options.validateSearch,
      component: HomeRoute.options.component,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: Opened,
    }),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/start/$startId",
      component: () => <p>Starting</p>,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  return Object.assign(
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    ),
    { router },
  );
}

async function send(view: ReturnType<typeof renderHome>, text: string) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(await view.findByRole("textbox", { name: "Message" }), text);
  await user.click(await view.findByRole("button", { name: "Send message" }));
}

const messages = (writes: Write[]) =>
  writes.filter((write) => write.path.endsWith("/messages"));

// Home is the real route. A switch remounts it through OrganizationBoundary, and the app's
// singleton client hashes by the current organization and tells the box who owns its draft.
function signedInHome(organization: string) {
  setCurrentOrganization(organization);
  appClient.setQueryData(authKeys.currentUser(), ANN);
  seedHome(appClient, [GENERAL, WRITER]);
}

async function attach(view: ReturnType<typeof renderHome>, name: string) {
  await view.findByRole("textbox", { name: "Message" });
  const input = view.container.querySelector('input[type="file"]');
  if (!input) throw new Error("No file picker");
  fireEvent.change(input, {
    target: { files: [new File(["notes"], name, { type: "text/plain" })] },
  });
  await view.findByRole("button", { name: `Remove ${name}` });
}

async function delayedHome({
  file,
  refuse,
}: {
  file?: string;
  refuse?: boolean;
} = {}) {
  const first = delayedBody();
  installServer([], {
    holdMain: (opened, signal) =>
      first.hold(
        refuse ? problem(402, "A card is needed.", "PLAN_REQUIRED") : opened,
        signal,
      ),
  });
  signedInHome("default");
  const view = renderHome(appClient);
  if (file) await attach(view, file);
  await send(view, "draft for my first visit");
  const signal = await first.reading;
  expect(hasUnsentDraft("home")).toBeTrue();
  const read = async () =>
    (await view.findByRole("textbox", { name: "Message" })).textContent;
  const settle = () => act(async () => first.finish());
  return { view, signal, read, settle };
}

test.each(["success", "refusal"])(
  "Home still owns a delayed reply when the same organization is confirmed (%s)",
  async (answer) => {
    const { view, signal, read, settle } = await delayedHome({
      refuse: answer === "refusal",
    });
    setCurrentOrganization("default");
    expect(signal?.aborted).toBeFalse();
    await settle();
    if (answer === "refusal") {
      expect(cardNeededShown()).toBeTrue();
      expect(view.router.state.location.pathname).toBe("/");
      expect(await read()).toBe("draft for my first visit");
      expect(hasUnsentDraft("home")).toBeTrue();
      expect(takeFirstMessage("main-general")).toBeNull();
      return;
    }
    expect(view.router.state.location.pathname).toBe("/channel/main-general");
    expect(appClient.getQueryData<string>(mainChatKeys.main(GENERAL.id))).toBe(
      "main-general",
    );
    expect(
      appClient.getQueryData(channelKeys.detail("main-general")),
    ).toMatchObject({ id: "main-general" });
    expect(takeFirstMessage("main-general")?.text).toBe(
      "draft for my first visit",
    );
    expect(hasUnsentDraft("home")).toBeFalse();
  },
);

test.each(["switch", "switch back", "late refusal", "open another chat"])(
  "Home's delayed reply leaves the new page, its draft and its cache alone (%s)",
  async (move) => {
    const { view, signal, read, settle } = await delayedHome({
      refuse: move === "late refusal",
    });
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.type(
      view.getByRole("textbox", { name: "Message" }),
      "extra notes",
    );
    expect(hasUnsentDraft(followUpDraftKey("home"))).toBeTrue();
    if (move === "open another chat") {
      await act(() =>
        view.router.navigate({
          to: "/channel/$channelId",
          params: { channelId: "other" },
        }),
      );
    } else {
      await act(async () => signedInHome("other"));
      await view.findByRole("combobox", {
        name: "Send to General Assistant, choose a Bot",
      });
      expect(await read()).toBe("");
      await user.type(
        view.getByRole("textbox", { name: "Message" }),
        "another organization",
      );
      expect(await read()).toBe("another organization");
      expect(hasUnsentDraft("home")).toBeTrue();
      if (move === "switch back") {
        await act(async () => signedInHome("default"));
        expect(await read()).toBe("draft for my first visit extra notes");
        await user.type(
          view.getByRole("textbox", { name: "Message" }),
          " revised",
        );
      }
    }
    // Even an answer too late to cancel must never land in a different visit.
    const abandoned = signal?.aborted;
    await settle();
    expect(cardNeededShown()).toBeFalse();
    expect(view.router.state.location.pathname).toBe(
      move === "open another chat" ? "/channel/other" : "/",
    );
    expect(
      appClient.getQueryData(mainChatKeys.main(GENERAL.id)),
    ).toBeUndefined();
    expect(
      appClient.getQueryData(channelKeys.detail("main-general")),
    ).toBeUndefined();
    expect(takeFirstMessage("main-general")).toBeNull();
    expect(takeSendOnOpen("main-general")).toBeUndefined();
    expect(hasUnsentDraft("home")).toBeTrue();
    if (move === "open another chat")
      await act(() => view.router.navigate({ to: "/" }));
    if (move === "switch" || move === "late refusal") {
      expect(await read()).toBe("another organization");
      await act(async () => signedInHome("default"));
    }
    expect(await read()).toBe(
      move === "switch back"
        ? "draft for my first visit extra notes revised"
        : "draft for my first visit extra notes",
    );
    expect(view.queryByRole("alert")).toBeNull();
    expect(abandoned).toBeTrue();
  },
);

test("both files stay in the original organization when a Home send is interrupted", async () => {
  const { view, settle } = await delayedHome({ file: "first.txt" });
  await attach(view, "later.txt");
  await act(async () => signedInHome("other"));
  await settle();
  expect(view.queryAllByRole("button", { name: /^Remove / })).toHaveLength(0);
  await act(async () => signedInHome("default"));
  await view.findByRole("button", { name: "Remove first.txt" });
  await view.findByRole("button", { name: "Remove later.txt" });
  expect(view.getAllByRole("button", { name: /^Remove / })).toHaveLength(2);
});

test("the main chat gets only what was sent, and later words stay unsent on Home", async () => {
  const { view, read, settle } = await delayedHome();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    view.getByRole("textbox", { name: "Message" }),
    "still writing",
  );
  expect(hasUnsentDraft(followUpDraftKey("home"))).toBeTrue();
  await settle();
  expect(view.router.state.location.pathname).toBe("/channel/main-general");
  expect(takeFirstMessage("main-general")?.text).toBe(
    "draft for my first visit",
  );
  expect(takeSendOnOpen("main-general")).toBeUndefined();
  await act(() => view.router.navigate({ to: "/" }));
  expect(await read()).toBe("still writing");
  expect(hasUnsentDraft(followUpDraftKey("home"))).toBeFalse();
});

test("Home sends into the Bot's main chat, the same one every time, and opens it there", async () => {
  const writes: Write[] = [];
  installServer(writes);
  const client = clientWith([GENERAL, WRITER]);
  const view = renderHome(client);
  // The pill names who it goes to: the default Bot.
  expect(
    await view.findByRole("combobox", {
      name: "Send to General Assistant, choose a Bot",
    }),
  ).toBeTruthy();

  await send(view, "plan my week");
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/main-general"),
  );
  // Started now: the main chat's screen sends it as its first message, as the browser's own run.
  expect(takeFirstMessage("main-general")?.text).toBe("plan my week");
  await view.router.navigate({ to: "/" });
  await send(view, "and next week");
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/main-general"),
  );
  // Already there: its box sends it, as the browser's own run.
  expect(takeSendOnOpen("main-general")?.words).toBe("and next week");

  // Never by the server's headless send, whose turn is offered none of the browser's tools.
  expect(messages(writes)).toEqual([]);
  // No new conversation was made for either.
  expect(writes.some((write) => write.path.endsWith("/conversations"))).toBe(
    false,
  );
});

test("the pill picks the Bot, keeps the words, and Home remembers it", async () => {
  const writes: Write[] = [];
  installServer(writes);
  const view = renderHome(clientWith([GENERAL, WRITER]));
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "draft the launch",
  );
  await user.click(
    await view.findByRole("combobox", {
      name: "Send to General Assistant, choose a Bot",
    }),
  );
  // Searched by what it does, as the design's search finds a Bot.
  await user.type(
    await view.findByRole("combobox", { name: "Search Bots" }),
    "launch",
  );
  await user.click(await view.findByRole("option", { name: "Writer" }));
  expect(
    await view.findByRole("combobox", { name: "Send to Writer, choose a Bot" }),
  ).toBeTruthy();
  expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
    "draft the launch",
  );
  await user.click(await view.findByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/main-writer"),
  );

  // The next Home opens on the Bot last sent to.
  cleanup();
  const again = renderHome(clientWith([GENERAL, WRITER]));
  expect(
    await again.findByRole("combobox", {
      name: "Send to Writer, choose a Bot",
    }),
  ).toBeTruthy();
});

test("Home's @ beside + is Mention a Bot, and writes @ in the box, as the design's box does", async () => {
  installServer([]);
  const view = renderHome(clientWith([GENERAL, WRITER]));
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await view.findByRole("combobox", {
    name: "Send to General Assistant, choose a Bot",
  });
  const at = await view.findByRole("button", { name: "Mention a Bot" });
  expect(at.getAttribute("data-slot")).toBe("composer-mention");
  await user.click(at);
  // It writes @ at the caret, as typing it does, so the one mention list opens (a real browser's
  // opening of that list from @ is held by shared-chat-layout.test.tsx).
  await waitFor(() =>
    expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
      "@",
    ),
  );
});

test("?bot=chief-of-staff picks the person's own Chief of Staff, with ?ask='s words in the box, sent only when they send", async () => {
  const writes: Write[] = [];
  installServer(writes);
  const view = renderHome(
    clientWith([GENERAL, CHIEF]),
    `/?bot=chief-of-staff&ask=${encodeURIComponent("plan my week with me")}`,
  );
  const box = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe("plan my week with me"));
  expect(
    await view.findByRole("combobox", {
      name: "Send to Chief of Staff, choose a Bot",
    }),
  ).toBeTruthy();
  expect(takeFirstMessage("main-chief")).toBeNull();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/main-chief"),
  );
  expect(takeFirstMessage("main-chief")?.text).toBe("plan my week with me");
});

test("?ask= words that speak to a Bot by name pick it, as Email 1's link relies on", async () => {
  const writes: Write[] = [];
  installServer(writes);
  const words =
    "Chief of Staff, plan my week with me. Look at my calendar and tell me what needs me.";
  const view = renderHome(
    clientWith([GENERAL, CHIEF]),
    `/?ask=${encodeURIComponent(words)}`,
  );
  expect(
    await view.findByRole("combobox", {
      name: "Send to Chief of Staff, choose a Bot",
    }),
  ).toBeTruthy();
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/main-chief"),
  );
});

test("a send the server refuses puts the words back in the box and says why", async () => {
  const writes: Write[] = [];
  installServer(writes);
  const served = global.fetch;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith("/main-conversation"))
        return Response.json(
          { title: "Paused", detail: "Messages are paused for a moment." },
          { status: 503 },
        );
      return served(input, init);
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderHome(clientWith([GENERAL]));
  await send(view, "hello");
  await waitFor(() => {
    expect(view.getByRole("alert")).toBeTruthy();
    expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
      "hello",
    );
  });
  expect(view.router.state.location.pathname).toBe("/");
});

test("with the switch off, Home is today's: a new conversation, no pill", async () => {
  const writes: Write[] = [];
  installServer(writes);
  const view = renderHome(clientWith([GENERAL], false));
  await view.findByRole("textbox", { name: "Message" });
  expect(view.queryByRole("combobox", { name: /Send to/ })).toBeNull();
  await send(view, "hello");
  await waitFor(() =>
    expect(
      writes.some(
        (write) => write.path === `${ORGANIZATION_PATH}/conversations`,
      ),
    ).toBe(true),
  );
  expect(
    writes.some((write) => write.path.endsWith("/main-conversation")),
  ).toBe(false);
});

test("Home is the lockup and the box; with no Bots, its one next step is Explore Bots", async () => {
  installServer([]);
  const view = renderHome(clientWith([GENERAL]));
  expect(await view.findByRole("heading", { name: "OpenBot" })).toBeTruthy();
  expect(view.queryByRole("heading", { name: "Explore Bots" })).toBeNull();
  expect(view.queryByRole("link", { name: "Explore Bots" })).toBeNull();
  cleanup();
  const empty = renderHome(clientWith([]));
  const explore = await empty.findByRole("link", { name: "Explore Bots" });
  expect(explore.getAttribute("href")).toBe("/bots");
});

test("the empty main chat greets a person's first chat by name and offers the starter tasks Home did", async () => {
  const client = clientWith([GENERAL]);
  client.setQueryData(authKeys.currentUser(), {
    id: "person",
    email: "ann@example.com",
    name: "Ann",
  } as AuthenticatedUser);
  client.setQueryData(channelKeys.list(), {
    pages: [{ channels: [], nextCursor: null }],
    pageParams: [FIRST_ROSTER_PAGE],
  });
  const view = render(
    <QueryClientProvider client={client}>
      <FirstGreeting
        bot={{
          id: "general",
          name: "General Assistant",
          avatarSeed: "general",
          finish: null,
          roleDescription: "",
        }}
        onStart={() => {}}
        onWorkWithAnother={() => {}}
        starters={<button type="button">Plan my week</button>}
      />
    </QueryClientProvider>,
  );
  expect(
    await view.findByText("Hi Ann, what would you like to work on?"),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "Plan my week" })).toBeTruthy();
  cleanup();
  // Once they have written anywhere, the greeting is gone.
  client.setQueryData(channelKeys.list(), {
    pages: [
      {
        channels: [{ id: "c1", name: "Earlier", agentIds: ["general"] }],
        nextCursor: null,
      },
    ],
    pageParams: [FIRST_ROSTER_PAGE],
  });
  const later = render(
    <QueryClientProvider client={client}>
      <FirstGreeting
        bot={{
          id: "general",
          name: "General Assistant",
          avatarSeed: "general",
          finish: null,
          roleDescription: "",
        }}
        onStart={() => {}}
        onWorkWithAnother={() => {}}
      />
    </QueryClientProvider>,
  );
  await later.findByRole("heading", { name: "General Assistant" });
  expect(later.queryByText(/what would you like to work on/)).toBeNull();
});

test("OpenBot for Business is in the account menu where today's menu offers it, not in a company's own OpenBot", async () => {
  installServer([]);
  const shown = async (edition: "personal" | "team") => {
    const client = clientWith([GENERAL]);
    client.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: true,
      edition,
      mainConversations: true,
    } satisfies DeploymentCapabilities);
    client.setQueryData(authKeys.currentUser(), {
      id: "person",
      email: "ann@example.com",
      name: "Ann",
      role: "member",
    } as AuthenticatedUser);
    const rootRoute = createRootRoute({ component: RailFooter });
    const router = createRouter({
      routeTree: rootRoute,
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    const view = render(
      <QueryClientProvider client={client}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.click(await view.findByRole("button", { name: "Ann" }));
    await view.findByRole("menuitem", { name: "Account access" });
    const found =
      view.queryByRole("menuitem", { name: /OpenBot for Business/ }) !== null;
    cleanup();
    return found;
  };
  expect(await shown("personal")).toBe(true);
  expect(await shown("team")).toBe(false);
});

/** New Subthread, as the Bot's list presses it (subthread-list.tsx). */
function NewSubthread({ botId }: { botId: string }) {
  const start = useStartSubthread();
  return (
    <button onClick={() => void start.start(botId)} type="button">
      New Subthread
    </button>
  );
}

function SubthreadScreen({ client }: { client: QueryClient }) {
  const channelId = useParams({
    strict: false,
    select: (params) => (params as { channelId?: string }).channelId,
  });
  const chat = client.getQueryData<AgentChannel>(
    channelKeys.detail(channelId ?? ""),
  );
  return chat ? (
    <MainChatHeading
      bot={{ id: "writer", name: "Writer", seed: "writer", finish: null }}
      channel={chat}
    />
  ) : null;
}

/**
 * New Subthread's press, its draft page (the real `/new-subthread`), and the subthread it opens, in a
 * router of their own.
 */
function renderNewSubthread(client: QueryClient) {
  // In the new design's side panel, as the frame has it, so the head's Computer opens there.
  const rootRoute = createRootRoute({
    component: () => (
      <OrganizationBoundary>
        <ShellProvider>
          <SidePanelProvider>
            <Outlet />
            <SidePanelHost />
          </SidePanelProvider>
        </ShellProvider>
      </OrganizationBoundary>
    ),
  });
  /*
   * The draft page under the same route id as in the app (pathless _authed and _app, as the route
   * files have them): its own `Route.useSearch()` reads its match by that id once any test in the
   * run has loaded the app's route tree, and by the nearest match before.
   */
  const authed = createRoute({
    getParentRoute: () => rootRoute,
    id: "_authed",
  });
  const app = createRoute({ getParentRoute: () => authed, id: "_app" });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: () => <NewSubthread botId="writer" />,
      }),
      authed.addChildren([
        app.addChildren([
          createRoute({
            getParentRoute: () => app,
            path: "/new-subthread",
            validateSearch: NewSubthreadRoute.options.validateSearch,
            component: NewSubthreadRoute.options.component,
          }),
        ]),
      ]),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/channel/$channelId",
        component: () => <SubthreadScreen client={client} />,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/group/$channelId",
        component: Opened,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <CopilotKitProvider runtimeUrl="/api/copilotkit">
        <RouterProvider router={router} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return Object.assign(view, {
    router,
    user: userEvent.setup({ document: view.container.ownerDocument }),
  });
}

async function beginSubthread(tagged: boolean) {
  signedInHome("default");
  const view = renderNewSubthread(appClient);
  await view.user.click(
    await view.findByRole("button", { name: "New Subthread" }),
  );
  const box = await view.findByRole("textbox", { name: "Message Writer" });
  await view.user.click(box);
  if (tagged) {
    await view.user.keyboard("@Gener");
    await view.user.click(
      await view.findByRole("option", { name: /General Assistant/ }),
    );
  }
  await view.user.keyboard("outline the launch");
  await view.user.click(view.getByRole("button", { name: "Send message" }));
  return view;
}

test.each([
  ["tagged", "switch"],
  ["untagged", "switch back"],
  ["tagged", "switch back"],
  ["untagged", "another page"],
  ["tagged", "another page"],
  ["tagged", "refusal"],
])(
  "New Subthread keeps its %s message out of a different visit (%s)",
  async (kind, move) => {
    const writes: Write[] = [];
    const pending = delayedBody();
    installServer(writes, {
      holdSubthread: (reply, signal) =>
        pending.hold(
          move === "refusal"
            ? problem(402, "Card needed.", "PLAN_REQUIRED")
            : reply,
          signal,
        ),
    });
    const view = await beginSubthread(kind === "tagged");
    const signal = await pending.reading;
    const editor = () => view.findByRole("textbox", { name: "Message Writer" });
    await view.user.type(await editor(), "extra notes");
    expect(hasUnsentDraft(followUpDraftKey("new-subthread"))).toBeTrue();
    if (move === "another page") {
      await act(() => view.router.navigate({ to: "/" }));
    } else {
      await act(async () => signedInHome("other"));
      await view.user.type(await editor(), "draft in other");
      if (move === "switch back")
        await act(async () => signedInHome("default"));
    }
    await act(async () => pending.finish());
    expect(messages(writes)).toEqual([]);
    expect(takeFirstMessage("sub-1")).toBeNull();
    expect(appClient.getQueryData(channelKeys.detail("sub-1"))).toBeUndefined();
    expect(cardNeededShown()).toBeFalse();
    expect(view.router.state.location.pathname).toBe(
      move === "another page" ? "/" : "/new-subthread",
    );
    if (move === "another page")
      await view.user.click(
        await view.findByRole("button", { name: "New Subthread" }),
      );
    else if (move !== "switch back") {
      expect((await editor()).textContent).toBe("draft in other");
      expect(hasUnsentDraft("new-subthread")).toBeTrue();
      await act(async () => signedInHome("default"));
    }
    expect((await editor()).textContent).toContain(
      "outline the launch extra notes",
    );
    expect(signal?.aborted).toBeTrue();
  },
);

test.each(["accepted", "refused"])(
  "New Subthread's tagged message, %s after a switch back, does not check or discard anything in the next visit",
  async (answer) => {
    const requests: string[] = [];
    const writes: Write[] = [];
    const pending = delayedBody();
    installServer(writes, {
      holdMessage: (reply, signal) =>
        pending.hold(
          answer === "accepted"
            ? reply
            : problem(403, "You cannot post here.", "CONVERSATION_READ_ONLY"),
          signal,
        ),
      observe: (path, method) => {
        if (path.includes("/conversations/sub-1"))
          requests.push(`${method} ${path}`);
      },
    });
    const view = await beginSubthread(true);
    const signal = await pending.reading;
    expect(messages(writes)).toHaveLength(1);
    await act(async () => signedInHome("other"));
    await act(async () => signedInHome("default"));
    await view.user.type(
      await view.findByRole("textbox", { name: "Message Writer" }),
      " still editing",
    );
    requests.length = 0;
    await act(async () => pending.finish());
    expect(requests).toEqual([]);
    expect(view.router.state.location.pathname).toBe("/new-subthread");
    expect(hasUnsentDraft("new-subthread")).toBeTrue();
    expect(
      view.getByRole("textbox", { name: "Message Writer" }).textContent,
    ).toContain("still editing");
    expect(signal?.aborted).toBeTrue();
  },
);

test("New Subthread with a tagged Bot retries a lost create under its original key, and sends just once", async () => {
  const writes: Write[] = [];
  installServer(writes, { loseFirstSubthread: true });
  const view = await beginSubthread(true);
  await view.findByRole("alert");
  await view.user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(messages(writes)).toHaveLength(1));
  const made = writes.filter((write) => write.path.endsWith("/subthreads"));
  expect(made).toHaveLength(2);
  expect(made[0]?.key).toBeTruthy();
  expect(made[1]?.key).toBe(made[0]?.key);
  expect(messages(writes)[0]?.body.botId).toBe("general");
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/group/sub-1"),
  );
  expect(hasUnsentDraft("new-subthread")).toBeFalse();
});

test("a tagged send after the server discarded its empty subthread starts a new one", async () => {
  const writes: Write[] = [];
  const discarded: string[] = [];
  let denied = true;
  installServer(writes, {
    holdMessage: async (reply) =>
      denied
        ? problem(403, "You cannot post here.", "CONVERSATION_READ_ONLY")
        : reply,
    observe: (path, method) => {
      if (method === "DELETE") discarded.push(path);
    },
  });
  const view = await beginSubthread(true);
  await view.findByRole("alert");
  expect(discarded).toEqual([`${ORGANIZATION_PATH}/conversations/sub-1`]);
  denied = false;
  await view.user.click(view.getByRole("button", { name: "Send message" }));
  await waitFor(() => expect(messages(writes)).toHaveLength(2));
  expect(messages(writes).map((write) => write.path)).toEqual(
    ["sub-1", "sub-2"].map(
      (id) => `${ORGANIZATION_PATH}/conversations/${id}/messages`,
    ),
  );
  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/group/sub-2"),
  );
});

test("New Subthread opens a draft that makes nothing; left untouched, nothing is left behind", async () => {
  const writes: Write[] = [];
  installServer(writes);
  const client = clientWith([GENERAL, WRITER]);
  const view = renderNewSubthread(client);
  await view.user.click(
    await view.findByRole("button", { name: "New Subthread" }),
  );

  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/new-subthread"),
  );
  expect(view.router.state.location.search).toEqual({ agent: "writer" });
  // The design's draft: Back to the Bot, then New Subthread, and the first view under it.
  expect(
    await view.findByRole("heading", { level: 1, name: "New Subthread" }),
  ).toBeTruthy();
  expect(view.getByRole("button", { name: "Back to Writer" })).toBeTruthy();
  expect(view.getByRole("heading", { level: 2, name: "Writer" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Use a skill" })).toBeTruthy();
  expect(view.getByRole("button", { name: "Explore Bots" })).toBeTruthy();
  // Its box is a subthread's in the new design: to the Bot by name, with @ as Mention a Bot.
  expect(view.getByRole("textbox", { name: "Message Writer" })).toBeTruthy();
  expect(
    view
      .getByRole("button", { name: "Mention a Bot" })
      .getAttribute("data-slot"),
  ).toBe("composer-mention");
  // The Bot's computer is in its head before the first send, as a subthread's head has it.
  expect(view.getByRole("button", { name: "Open computer" })).toBeTruthy();
  // Nothing was made on the press, and leaving the draft untouched makes nothing either.
  await view.router.navigate({ to: "/" });
  await view.findByRole("button", { name: "New Subthread" });
  expect(writes).toEqual([]);
});

test("a draft's first send makes the subthread of the Bot's main chat, and its screen sends the message; a retry makes no second", async () => {
  const writes: Write[] = [];
  installServer(writes, { loseFirstSubthread: true });
  const client = clientWith([GENERAL, WRITER]);
  const view = renderNewSubthread(client);
  await view.user.click(
    await view.findByRole("button", { name: "New Subthread" }),
  );
  await view.user.type(
    await view.findByRole("textbox", { name: "Message Writer" }),
    "outline the launch",
  );
  await view.user.click(view.getByRole("button", { name: "Send message" }));
  // The first try's answer is lost: the words stay, the draft stays, and it says why.
  await waitFor(() => {
    expect(view.getByRole("alert")).toBeTruthy();
    expect(
      view.getByRole("textbox", { name: "Message Writer" }).textContent,
    ).toBe("outline the launch");
  });
  expect(view.router.state.location.pathname).toBe("/new-subthread");
  await view.user.click(view.getByRole("button", { name: "Send message" }));

  await waitFor(() =>
    expect(view.router.state.location.pathname).toBe("/channel/sub-1"),
  );
  const made = writes.filter((write) => write.path.endsWith("/subthreads"));
  // Twice asked, under one key: the server's one subthread, never a second.
  expect(made.map((write) => write.path)).toEqual([
    `${ORGANIZATION_PATH}/conversations/main-writer/subthreads`,
    `${ORGANIZATION_PATH}/conversations/main-writer/subthreads`,
  ]);
  expect(new Set(made.map((write) => write.key)).size).toBe(1);
  /*
   * THE SUBTHREAD'S SCREEN SENDS THE MESSAGE, AS THE BROWSER'S OWN RUN, never the server's headless
   * send. That turn carried none of the browser's tools: in the 1.5 end-to-end test a subthread's Bot
   * was offered 36 tools to the main chat's 42, without render_ui, generateSandboxedUi, askApproval,
   * askChoice, askForm or read_ui_guide, and "draw it in the canvas" opened nothing.
   */
  expect(messages(writes)).toEqual([]);
  expect(takeFirstMessage("sub-1")?.text).toBe("outline the launch");
  const subthread = client.getQueryData<AgentChannel>(
    channelKeys.detail("sub-1"),
  );
  expect(subthread?.originConversationId).toBe("main-writer");
  expect(subthread?.driver).toBe("person");
  const back = await view.findByRole("link", { name: "Back to Writer" });
  expect(back.getAttribute("href")).toBe("/channel/main-writer");
  // The draft gave way to the subthread: Back goes where New Subthread was pressed.
  view.router.history.back();
  await waitFor(() => expect(view.router.state.location.pathname).toBe("/"));
});

test("a draft's head has Call and Files and links: Files is empty until the first send, and Call makes the subthread under the draft's one key and opens it calling", () =>
  callFromDraft("stay"));
test("leaving a draft while Call starts does not open a call over the destination the person chose", () =>
  callFromDraft("leave"));

async function callFromDraft(move: "stay" | "leave") {
  const writes: Write[] = [];
  const pending = delayedBody();
  installServer(writes, { holdSubthread: pending.hold });
  const client = clientWith([GENERAL, WRITER]);
  client.setQueryData(deploymentKeys.capabilities(), {
    ...client.getQueryData<DeploymentCapabilities>(
      deploymentKeys.capabilities(),
    ),
    voice: true,
    conversationFiles: true,
  });
  // A browser that can call: a microphone and a secure page.
  const devices = Object.getOwnPropertyDescriptor(navigator, "mediaDevices");
  Object.defineProperty(navigator, "mediaDevices", {
    configurable: true,
    value: { getUserMedia: async () => ({}) },
  });
  try {
    const view = renderNewSubthread(client);
    await view.user.click(
      await view.findByRole("button", { name: "New Subthread" }),
    );
    await view.findByRole("heading", { level: 1, name: "New Subthread" });

    const files = view.getByRole("button", { name: "Files and links" });
    expect(files.getAttribute("aria-expanded")).toBe("false");
    await view.user.click(files);
    const panel = await view.findByRole("complementary", {
      name: "Files and links",
    });
    expect(panel.querySelector("[data-slot=files-empty]")).toBeTruthy();
    expect(
      within(panel).getByRole("link", { name: "All artifacts" }),
    ).toBeTruthy();
    expect(
      view
        .getByRole("button", { name: "Files and links" })
        .getAttribute("aria-expanded"),
    ).toBe("true");
    // Opening the panel made nothing.
    expect(writes).toEqual([]);
    await view.user.click(
      within(panel).getByRole("button", { name: "Close panel" }),
    );

    await view.user.click(await view.findByRole("button", { name: "Call" }));
    const signal = await pending.reading;
    if (move === "leave") await act(() => view.router.navigate({ to: "/" }));
    await act(async () => pending.finish());
    if (move === "leave") {
      expect(view.router.state.location.pathname).toBe("/");
      expect(signal?.aborted).toBeTrue();
      expect(client.getQueryData(channelKeys.detail("sub-1"))).toBeUndefined();
      return;
    }
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe("/channel/sub-1"),
    );
    expect(view.router.state.location.search).toEqual({ call: true });
    const made = writes.filter((write) => write.path.endsWith("/subthreads"));
    expect(made.map((write) => write.path)).toEqual([
      `${ORGANIZATION_PATH}/conversations/main-writer/subthreads`,
    ]);
    expect(made[0]?.key).toBeTruthy();
    // No message: a call is not a send.
    expect(messages(writes)).toEqual([]);
  } finally {
    if (devices) Object.defineProperty(navigator, "mediaDevices", devices);
    else Reflect.deleteProperty(navigator, "mediaDevices");
  }
}

test("the recipient rule and the picker's ranking, on the Bots people really have", () => {
  const hidden = agent({ id: "old", name: "Old Helper", hidden: true });
  const bots = [WRITER, GENERAL, CHIEF, hidden];
  // A link wins; a stale one falls through to the pick, then the memory, then the default.
  expect(homeRecipient(bots, { linked: "chief", chosen: "writer" })?.id).toBe(
    "chief",
  );
  expect(homeRecipient(bots, { linked: "gone", chosen: "writer" })?.id).toBe(
    "writer",
  );
  expect(
    homeRecipient(bots, { remembered: "chief", fallback: "general" })?.id,
  ).toBe("chief");
  expect(
    homeRecipient(bots, { remembered: "gone", fallback: "general" })?.id,
  ).toBe("general");
  // A hidden Bot is never picked for the person, only by them.
  expect(homeRecipient(bots, { remembered: "old", fallback: "old" })?.id).toBe(
    "writer",
  );
  expect(homeRecipient(bots, { chosen: "old" })?.id).toBe("old");
  expect(homeRecipient([], {})).toBeNull();

  const names = (typed: string, current = "general") =>
    recipientRows(bots, typed, current, (bot) => bot.roleDescription).map(
      (bot) => bot.name,
    );
  // Nothing typed: every Bot shown, the current first, hidden ones left out.
  expect(names("")).toEqual(["General Assistant", "Writer", "Chief of Staff"]);
  // Starts with, then holds, then what it does; a leading @ is the Bot's handle.
  expect(names("@wri")).toEqual(["Writer"]);
  expect(names("of")).toEqual(["Chief of Staff"]);
  expect(names("launch")).toEqual(["Writer"]);
  // Searching finds a hidden Bot too.
  expect(names("old")).toEqual(["Old Helper"]);
  expect(names("zzz")).toEqual([]);
});
