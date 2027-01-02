import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  spyOn,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import * as NewBotSheetModule from "@/components/agents/new-bot-sheet";
import * as SidebarToggleModule from "@/components/layout/sidebar-toggle";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import { BOTS_PATH, botPath } from "./bots-api";
import {
  NewBotCreationStub,
  SidebarToggleStub,
} from "./channel-new-error-state.fixture";
import { CONVERSATIONS_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;

beforeAll(() => GlobalRegistrator.register());

// The shared preload supplies the Vite-only marks module before importing the real sheet.
// Namespace spies can be restored; mock.module would leak these handoff stubs into later suites.
const realNewBotSheet = NewBotSheetModule.NewBotSheet;
const realSidebarToggle = SidebarToggleModule.SidebarToggle;
let restoreComponents = () => {};

beforeEach(() => {
  const newBotSheetSpy = spyOn(
    NewBotSheetModule,
    "NewBotSheet",
  ).mockImplementation(NewBotCreationStub);
  const sidebarToggleSpy = spyOn(
    SidebarToggleModule,
    "SidebarToggle",
  ).mockImplementation(SidebarToggleStub);
  restoreComponents = () => {
    newBotSheetSpy.mockRestore();
    sidebarToggleSpy.mockRestore();
  };
});

afterEach(() => {
  try {
    cleanup();
  } finally {
    globalThis.fetch = originalFetch;
    restoreComponents();
    expect(NewBotSheetModule.NewBotSheet).toBe(realNewBotSheet);
    expect(SidebarToggleModule.SidebarToggle).toBe(realSidebarToggle);
  }
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function agent(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: "seed",
    builtIn: true,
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
    roleDescription: "Role",
    systemOwned: false,
    title: "Title",
    visibility: "private",
    ...overrides,
  };
}

function queryClientWithAgents(agents: AgentProfile[]) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: {
        retry: false,
        staleTime: Number.POSITIVE_INFINITY,
      },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), agents);
  return queryClient;
}

/** The roster, and which edition this is, as the API's `deployment` says it. */
function queryClientWithEdition(
  agents: AgentProfile[],
  edition: DeploymentCapabilities["edition"],
) {
  const queryClient = queryClientWithAgents(agents);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: edition === "personal",
    edition,
  } satisfies DeploymentCapabilities);
  return queryClient;
}

/** Fail the real list or detail request. The route supplies its own query function, so a
 * query default cannot stand in for the response. */
function botRead(
  path: string,
  answer = (): Response | Promise<Response> =>
    new NativeResponse(null, { status: 500 }),
) {
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = new URL(String(input), "http://openbot.invalid");
      if (url.pathname === path && (init?.method ?? "GET") === "GET")
        return answer();
      return new NativeResponse(null, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
}

/**
 * The page with the sidebar's + beside it, as the app draws them: a plain link to `/channel/new`
 * that sits outside the To: picker, so pressing it is an outside press the picker reacts to.
 */
function PlusBesidePage() {
  return (
    <>
      <Link aria-label="New conversation" to="/channel/new">
        +
      </Link>
      <Outlet />
    </>
  );
}

const rootRoute = createRootRoute({ component: PlusBesidePage });
const authedRoute = createRoute({
  id: "/_authed",
  getParentRoute: () => rootRoute,
  component: Outlet,
});
const appRoute = createRoute({
  id: "/_app",
  getParentRoute: () => authedRoute,
  component: Outlet,
});
type TestFileRouteWiring = Parameters<typeof ChannelNewRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof appRoute;
};
const testChannelNewRoute = ChannelNewRoute.update({
  id: "/channel/new",
  path: "/channel/new",
  getParentRoute: () => appRoute,
} as TestFileRouteWiring);
const routeTree = rootRoute.addChildren([
  authedRoute.addChildren([appRoute.addChildren([testChannelNewRoute])]),
]);

function renderChannelNew(
  queryClient: QueryClient,
  initialEntry = "/channel/new",
) {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [initialEntry] }),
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

/**
 * `hidden: true` BECAUSE AN OPEN PICKER MAKES THE PAGE INERT, not because the composer is missing.
 *
 * While the recipient combobox is open (the person opened it, or Send found no Bot at all to send
 * to), Base UI marks everything outside its popup `data-base-ui-inert`, so the composer is removed
 * from the accessibility tree and the default role query cannot see it at all. That is the real
 * browser behaviour, and it only shows up in a test once `app/tests/preload.ts` has evaluated Base
 * UI against a DOM: without it the isomorphic layout effect is a no-op, the popup never mounts,
 * nothing is inert, and this query found the composer by accident.
 *
 * The assertion itself is unchanged and is still the property under test: `aria-disabled` says
 * whether the composer would take a message. Being behind an open picker is a second reason it
 * cannot be typed into, not a substitute for the first.
 */
async function expectMessageComposerDisabled(
  view: ReturnType<typeof render>,
  disabled: boolean,
) {
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  await waitFor(() =>
    expect(editor.getAttribute("aria-disabled") === "true").toBe(disabled),
  );
}

// The person's own General Assistant, as the server lists it to them: the default Bot.
const GENERAL_ASSISTANT = agent({
  id: "general-assistant",
  name: "General Assistant",
  title: "Everyday work",
  systemOwned: false,
  packageBotId: "general-assistant",
});
/** A team's Bots: more than one, so there is somebody to choose between in To:. */
const SEVERAL_BOTS = [
  GENERAL_ASSISTANT,
  agent({ id: "research-assistant", name: "Research Assistant" }),
];

for (const redesign of [false, true]) {
  test(`/channel/new reports a failed initial roster load, then retries from the keyboard in the ${redesign ? "new" : "current"} design`, async () => {
    const queryClient = new QueryClient({
      // The route owns the manual retry. No timer or second automatic attempt in this test.
      defaultOptions: { queries: { retry: false } },
    });
    queryClient.setQueryData(deploymentKeys.redesign("default"), redesign);
    const retry = Promise.withResolvers<Response>();
    let reads = 0;
    botRead(BOTS_PATH, () =>
      ++reads === 1 ? new NativeResponse(null, { status: 500 }) : retry.promise,
    );
    const view = renderChannelNew(queryClient);

    expect((await view.findByRole("alert")).textContent).toBe(
      "Couldn't load your Bots. Try again in a moment.",
    );
    expect(
      queryClient.getQueryState(agentKeys.list(false))?.error,
    ).toMatchObject({ status: 500 });
    expect(view.queryByText("No agents found.")).toBeNull();
    await expectMessageComposerDisabled(view, true);
    const again = view.getByRole("button", { name: "Try again" });
    // Mounting the transcript and drawing mentions must not ask for the roster again.
    expect(reads).toBe(1);

    const user = userEvent.setup({ document });
    act(() => again.focus());
    await user.keyboard("{Enter}");
    await waitFor(() => expect(again.getAttribute("aria-busy")).toBe("true"));
    expect(document.activeElement).toBe(again);
    await expectMessageComposerDisabled(view, true);
    await user.keyboard("{Enter}");
    expect(reads).toBe(2);

    retry.resolve(
      NativeResponse.json({ bots: [GENERAL_ASSISTANT], nextCursor: null }),
    );
    await expectMessageComposerDisabled(view, false);
    expect(view.queryByRole("alert")).toBeNull();
    expect(again.isConnected).toBe(false);
    expect(document.activeElement).toBe(
      view.getByRole("textbox", { name: "Message" }),
    );
    await user.keyboard("Check this");
    expect(
      view.getByRole("textbox", { name: "Message" }).textContent,
    ).toContain("Check this");
    expect(reads).toBe(2);
  });
}

test("/channel/new respects a hold instead of offering to retry early", async () => {
  const message = "OpenBot is moving this organization. Try again in a moment.";
  botRead(BOTS_PATH, () => {
    const reply = problem(503, message);
    reply.headers.set("Retry-After", "20");
    return reply;
  });
  const view = renderChannelNew(
    new QueryClient({
      defaultOptions: { queries: { retry: false } },
    }),
  );
  const alert = await view.findByRole("alert");
  expect(alert.querySelector("[data-held]")?.textContent).toBe(message);
  expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
  await expectMessageComposerDisabled(view, true);
});

test("/channel/new reports a failed URL-selected hidden detail load", async () => {
  botRead(botPath("hidden-bot"));
  const queryClient = queryClientWithAgents([GENERAL_ASSISTANT]);
  const view = renderChannelNew(queryClient, "/channel/new?agent=hidden-bot");

  expect((await view.findByRole("alert")).textContent).toBe(
    "Couldn't load that Bot. Try again in a moment.",
  );
  expect(
    queryClient.getQueryState(agentKeys.detail("hidden-bot"))?.error,
  ).toMatchObject({ status: 500 });
  expect(view.queryByText("No agents found.")).toBeNull();
  await expectMessageComposerDisabled(view, true);
});

test("/channel/new keeps a successful empty roster as an empty picker", async () => {
  const view = renderChannelNew(queryClientWithAgents([]));

  expect(view.queryByRole("alert")).toBeNull();
  await expectSendHeldForABot(view);
});

test("/channel/new in the team edition with several Bots leaves the To: field empty", async () => {
  const view = renderChannelNew(
    queryClientWithEdition(
      [
        agent({ id: "picked-harness", name: "Picked Harness" }),
        GENERAL_ASSISTANT,
      ],
      "team",
    ),
  );

  await expectFreshNewConversation(view);
  expect(
    view.queryByRole("button", { hidden: true, name: /^Remove / }),
  ).toBeNull();
});

test("/channel/new keeps a successful visible recipient enabled", async () => {
  const view = renderChannelNew(
    queryClientWithAgents([GENERAL_ASSISTANT]),
    "/channel/new?agent=general-assistant",
  );

  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

test("/channel/new ignores stale detail errors when the URL agent is listed", async () => {
  const queryClient = queryClientWithAgents([GENERAL_ASSISTANT]);
  await queryClient.prefetchQuery({
    queryKey: agentKeys.detail("general-assistant"),
    queryFn: async () => {
      throw new Error("stale detail exploded");
    },
    retry: false,
  });
  const view = renderChannelNew(
    queryClient,
    "/channel/new?agent=general-assistant",
  );

  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

test("/channel/new keeps a successful hidden URL recipient enabled", async () => {
  const hiddenBot = agent({
    hidden: true,
    id: "hidden-bot",
    name: "Hidden Bot",
    title: "Hidden Bot",
  });
  const queryClient = queryClientWithAgents([GENERAL_ASSISTANT]);
  queryClient.setQueryData(agentKeys.detail("hidden-bot"), hiddenBot);
  const view = renderChannelNew(queryClient, "/channel/new?agent=hidden-bot");

  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

test("/channel/new keeps a usable hidden detail when a background refetch fails", async () => {
  const hiddenBot = agent({
    hidden: true,
    id: "hidden-bot",
    name: "Hidden Bot",
    title: "Hidden Bot",
  });
  botRead(botPath("hidden-bot"));
  const queryClient = queryClientWithAgents([GENERAL_ASSISTANT]);
  const key = agentKeys.detail("hidden-bot");
  queryClient.setQueryDefaults(key, { staleTime: 0 });
  queryClient.setQueryData(key, hiddenBot, { updatedAt: 0 });
  const view = renderChannelNew(queryClient, "/channel/new?agent=hidden-bot");

  await waitFor(() =>
    expect(queryClient.getQueryState(key)?.error).toMatchObject({
      status: 500,
    }),
  );
  expect(queryClient.getQueryData<AgentProfile>(key)).toEqual(hiddenBot);
  expect(view.queryByRole("alert")).toBeNull();
  await expectMessageComposerDisabled(view, false);
});

/**
 * Opens To: as a person does from the keyboard: in the field, then the down arrow. A bare
 * `fireEvent.keyDown` on a field nothing had focused opened it only after an earlier test had put
 * user-event's handling on the page's document, so these passed only in the order they were written.
 */
async function openToFromTheKeyboard(view: ReturnType<typeof render>) {
  const input = await view.findByRole("combobox");
  const user = userEvent.setup({ document });
  act(() => input.focus());
  await user.keyboard("{ArrowDown}");
  return input;
}

test("New Bot is a fixed action outside the auto-highlighted recipient options", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  await openToFromTheKeyboard(view);
  const create = await view.findByRole("button", {
    name: "New Bot Create a new Bot",
  });
  expect(view.queryByRole("option", { name: /New Bot/ })).toBeNull();
  expect(create.hasAttribute("data-highlighted")).toBe(false);
  const input = view.getByRole("combobox");
  await userEvent.setup({ document }).type(input, "no matching recipient");
  await view.findByText("No Bots found.");
  expect(
    view.getByRole("button", { name: "New Bot Create a new Bot" }),
  ).toBeTruthy();
  fireEvent.click(create);
  expect(await view.findByRole("dialog", { name: "New Bot" })).toBeTruthy();
});

test("creating a Bot preserves existing recipients and selects the created Bot", async () => {
  const query = queryClientWithAgents([GENERAL_ASSISTANT]);
  query.setQueryData(
    agentKeys.detail("created-bot"),
    agent({ id: "created-bot", name: "Created Bot" }),
  );
  const view = renderChannelNew(query, "/channel/new?agent=general-assistant");
  await openToFromTheKeyboard(view);
  fireEvent.click(
    await view.findByRole("button", { name: "New Bot Create a new Bot" }),
  );
  fireEvent.click(await view.findByRole("button", { name: "Finish creation" }));
  await waitFor(() => {
    expect(
      view.getByRole("button", { name: "Remove General Assistant" }),
    ).toBeTruthy();
    expect(
      view.getByRole("button", { name: "Remove Created Bot" }),
    ).toBeTruthy();
  });
});

/** What the sidebar's + does: a plain link to `/channel/new`, no recipient, no state. */
async function pressPlus(view: ReturnType<typeof renderChannelNew>) {
  await view.router.navigate({ to: "/channel/new" });
}

async function typeDraft(
  text: string,
  view: ReturnType<typeof renderChannelNew>,
) {
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  const user = userEvent.setup({ document });
  await user.click(editor);
  await user.keyboard(text);
  await waitFor(() => expect(editor.textContent).toBe(text));
}

test("+ while composing a new conversation with a Bot picked starts a fresh one", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  // Picked in To:, as a person does, not handed over in the URL.
  await userEvent
    .setup({ document })
    .type(await view.findByRole("combobox"), "General");
  fireEvent.click(
    await view.findByRole("option", { name: /General Assistant/ }),
  );
  expect(
    await view.findByRole("button", { name: "Remove General Assistant" }),
  ).toBeTruthy();
  expect(view.router.state.location.search).toEqual({
    agent: "general-assistant",
  });
  await typeDraft("half a thought", view);

  await pressPlus(view);

  // The URL names no Bot, so neither does the screen, and the half-written message is gone.
  expect(view.router.state.location.href).toBe("/channel/new");
  // And the caret is in the new, empty message, with To: naming the default Bot.
  await expectFreshNewConversation(view);
  await waitFor(() =>
    expect(
      view.queryByRole("button", {
        hidden: true,
        name: "Remove General Assistant",
      }),
    ).toBeNull(),
  );
  expect(
    (view.getByRole("combobox", { hidden: true }) as HTMLInputElement)
      .placeholder,
  ).toMatch(DEFAULT_BOT_ANSWERS);
});

test("picking and removing Bots keeps the conversation being written", async () => {
  const second = agent({ id: "second-bot", name: "Second Bot" });
  const view = renderChannelNew(
    queryClientWithAgents([GENERAL_ASSISTANT, second]),
    "/channel/new?agent=general-assistant",
  );
  await typeDraft("for both of you", view);
  const input = await view.findByRole("combobox", { hidden: true });
  await userEvent.setup({ document }).type(input, "Second");
  fireEvent.click(await view.findByRole("option", { name: /Second Bot/ }));
  await view.findByRole("button", { hidden: true, name: "Remove Second Bot" });
  fireEvent.click(
    view.getByRole("button", {
      hidden: true,
      name: "Remove General Assistant",
    }),
  );

  // The page's own navigation moved the first Bot in the URL; nothing was thrown away.
  await waitFor(() =>
    expect(view.router.state.location.search).toEqual({ agent: "second-bot" }),
  );
  expect(
    view.getByRole("button", { hidden: true, name: "Remove Second Bot" }),
  ).toBeTruthy();
  expect(
    (await view.findByRole("textbox", { hidden: true, name: "Message" }))
      .textContent,
  ).toBe("for both of you");
});

/**
 * What To: says while nobody is in it and there is a default Bot: home's own hint, naming the Bot a
 * message with nobody in To: goes to.
 */
const DEFAULT_BOT_ANSWERS = /^.+ answers, or choose a Bot…$/;

/**
 * What one + press gives: To: empty and closed, naming the default Bot, and the caret in an empty
 * message, ready to type. Nobody is picked on the person's behalf.
 */
async function expectFreshNewConversation(
  view: ReturnType<typeof renderChannelNew>,
) {
  const editor = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() => {
    const input = view.getByRole("combobox") as HTMLInputElement;
    expect(input.getAttribute("aria-expanded")).toBe("false");
    expect(input.placeholder).toMatch(DEFAULT_BOT_ANSWERS);
    expect(document.activeElement).toBe(editor);
  });
  expect(editor.textContent).toBe("");
  expect(view.queryByRole("button", { name: /^Remove / })).toBeNull();
}

/** The To: picker is open and the caret is in it, ready for a Bot's name. */
async function expectPickerOpenAndFocused(
  view: ReturnType<typeof renderChannelNew>,
) {
  await waitFor(() => {
    const input = view.getByRole("combobox", { hidden: true });
    expect(input.getAttribute("aria-expanded")).toBe("true");
    expect(document.activeElement).toBe(input);
  });
}

/**
 * No Bot at all for OpenBot to pick, so nothing can be sent: the composer takes words, and Enter
 * keeps them and asks for a Bot (To: offers New Bot) rather than sending them anywhere.
 */
async function expectSendHeldForABot(
  view: ReturnType<typeof renderChannelNew>,
) {
  await expectMessageComposerDisabled(view, false);
  await typeDraft("for whoever", view);
  await userEvent.setup({ document }).keyboard("{Enter}");
  expect(await view.findByText("Choose a Bot first.")).toBeTruthy();
  expect(
    (await view.findByRole("textbox", { hidden: true, name: "Message" }))
      .textContent,
  ).toBe("for whoever");
}

function plusButton(view: ReturnType<typeof renderChannelNew>) {
  return view.getByLabelText("New conversation");
}

test("+ pressed twice fast opens a fresh new conversation exactly as one press does", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  await expectFreshNewConversation(view);

  await userEvent.setup({ document }).dblClick(plusButton(view));

  await expectFreshNewConversation(view);
});

test("+ pressed again after the screen has settled opens a fresh new conversation again", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  const user = userEvent.setup({ document });
  await expectFreshNewConversation(view);
  await user.click(plusButton(view));
  await expectFreshNewConversation(view);
  await settleReactWork();

  await user.click(plusButton(view));

  await expectFreshNewConversation(view);
  expect(view.router.state.location.pathname).toBe("/channel/new");
});

test("+ while writing to nobody yet starts a fresh conversation", async () => {
  const view = renderChannelNew(queryClientWithAgents(SEVERAL_BOTS));
  await typeDraft("not for anyone yet", view);

  await userEvent.setup({ document }).click(plusButton(view));

  await expectFreshNewConversation(view);
});

test("Enter with no Bot at all keeps the message, says so, and opens To: to make one", async () => {
  const query = queryClientWithAgents([]);
  query.setQueryData(
    agentKeys.detail("created-bot"),
    agent({ id: "created-bot", name: "Created Bot" }),
  );
  const view = renderChannelNew(query);
  // Nobody for OpenBot to pick, so To: asks for one in its own words.
  expect(
    ((await view.findByRole("combobox")) as HTMLInputElement).placeholder,
  ).toBe("Choose a Bot…");
  await typeDraft("hello there", view);

  await userEvent.setup({ document }).keyboard("{Enter}");

  const hint = await view.findByText("Choose a Bot first.");
  expect(hint.getAttribute("role")).toBe("status");
  // Inset to the composer's text, not flush with the column's edge.
  expect(hint.className).toContain("px-3.5");
  await expectPickerOpenAndFocused(view);
  const editor = await view.findByRole("textbox", {
    hidden: true,
    name: "Message",
  });
  expect(editor.textContent).toBe("hello there");

  // Answering the question clears it, and the message is still there to send.
  fireEvent.click(
    await view.findByRole("button", {
      hidden: true,
      name: "New Bot Create a new Bot",
    }),
  );
  fireEvent.click(await view.findByRole("button", { name: "Finish creation" }));
  await view.findByRole("button", {
    hidden: true,
    name: "Remove Created Bot",
  });
  await waitFor(() =>
    expect(view.queryByText("Choose a Bot first.")).toBeNull(),
  );
  expect(editor.textContent).toBe("hello there");
  await expectMessageComposerDisabled(view, false);
});

/*
 * + opens To: empty and closed in either edition, however many Bots there are, and the message
 * goes to the default Bot (new-conversation-openbot-picks.test.tsx). Nobody is put in To: on
 * the person's behalf: a Bot picked there was one they had to notice and remove.
 */
test("+ in the personal edition opens To: empty, and picks nobody for the person", async () => {
  // The personal edition has no General Assistant: its everyday Bot is the one picked at setup.
  const errandHelper = agent({
    id: "picked-harness",
    name: "Errand Helper",
    mine: false,
    packageBotId: "picked-harness",
    instructions: "Help with errands.",
  });
  const research = agent({ id: "research", name: "Research Assistant" });
  const view = renderChannelNew(
    queryClientWithEdition([research, errandHelper], "personal"),
  );

  await expectFreshNewConversation(view);
  expect((view.getByRole("combobox") as HTMLInputElement).placeholder).toBe(
    "Errand Helper answers, or choose a Bot…",
  );
  expect(view.router.state.location.href).toBe("/channel/new");
});

test("+ with only one Bot opens To: empty, and the Bot picked there is the one Enter sends to", async () => {
  const created: unknown[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = (async (
    input: Parameters<typeof fetch>[0],
    init?: RequestInit,
  ) => {
    const url = new URL(
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.href
          : input.url,
      "http://localhost",
    );
    if (url.pathname === CONVERSATIONS_PATH && init?.method === "POST") {
      created.push(JSON.parse(String(init.body)));
      return NativeResponse.json(
        {
          conversation: {
            id: "assistant-channel",
            name: "General Assistant",
            botIds: [GENERAL_ASSISTANT.id],
            threadId: "assistant-thread",
            active: true,
            lastMessageAt: null,
          },
        },
        { status: 201 },
      );
    }
    return NativeResponse.json({ error: "Not here." }, { status: 404 });
  }) as typeof fetch;
  try {
    const view = renderChannelNew(
      queryClientWithEdition([GENERAL_ASSISTANT], "team"),
    );
    await expectFreshNewConversation(view);

    await openToFromTheKeyboard(view);
    fireEvent.click(
      await view.findByRole("option", {
        hidden: true,
        name: /General Assistant/,
      }),
    );
    await view.findByRole("button", {
      hidden: true,
      name: "Remove General Assistant",
    });
    await typeDraft("what changed in the latest release?", view);
    await userEvent.setup({ document }).keyboard("{Enter}");

    await waitFor(() =>
      expect(created).toEqual([{ botIds: [GENERAL_ASSISTANT.id] }]),
    );
    expect(view.queryByText("Choose a Bot first.")).toBeNull();
  } finally {
    globalThis.fetch = originalFetch;
  }
});
