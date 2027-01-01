import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { takeFailedStart } from "@/lib/channels/pending-start";
import { NO_BOT_HAS_THE_SKILLS, pickBotFor } from "@/lib/channels/start";
import { billingKey } from "@/lib/licence/billing";
import { pluginKeys } from "@/lib/plugins/queries";
import { queryClient as appQueryClient } from "@/query-client";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { BOT_GRANTS_READ_PATH } from "./bot-grants-api";
import { CONVERSATIONS_PATH, problem, ROUTE_PATH } from "./conversations-api";
import { drawHomeWithoutSidebarToggle } from "./home-fallback-routing.fixture";

await drawHomeWithoutSidebarToggle();

beforeAll(() => {
  GlobalRegistrator.register();
  // prompt-area positions its skill menu at a caret with a non-empty box.
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
});

const originalFetch = global.fetch;

afterEach(() => {
  global.fetch = originalFetch;
  cleanup();
  // A failed start waits in the tab for the next home page; each test is its own tab.
  takeFailedStart();
});

afterAll(() => GlobalRegistrator.unregister());

function agent(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    avatarSeed: "seed",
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
    roleDescription: "Role",
    systemOwned: false,
    title: "Title",
    visibility: "private",
    ...overrides,
  };
}

/** The person's own General Assistant, as the server lists it to them: the default Bot. */
function ownGeneral(
  overrides: Partial<AgentProfile> & { id: string },
): AgentProfile {
  return agent({
    systemOwned: false,
    packageBotId: "general-assistant",
    ...overrides,
  });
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

function renderHome(queryClient: QueryClient, entry = "/") {
  // Home and the placeholder it opens on send, so a start that fails behind the placeholder comes
  // back to a freshly mounted home page, as it does in the app.
  const rootRoute = createRootRoute({ component: Outlet });
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      validateSearch: HomeRoute.options.validateSearch,
      component: HomeRoute.options.component,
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

async function submitHomeMessage(
  view: ReturnType<typeof renderHome>,
  text: string,
) {
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(await view.findByRole("textbox", { name: "Message" }), text);
  await user.click(await view.findByRole("button", { name: "Send message" }));
}

function installHomeRoutingFetch(options: {
  routeResponse: Response;
  starts: string[][];
}) {
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === ROUTE_PATH) return options.routeResponse.clone();
      if (url === CONVERSATIONS_PATH && init?.method === "POST") {
        const body = JSON.parse(String(init?.body)) as { botIds: string[] };
        options.starts.push(body.botIds);
        return Response.json(
          {
            conversation: {
              id: `channel-${options.starts.length}`,
              name: "Conversation",
              botIds: body.botIds,
              threadId: `thread-${options.starts.length}`,
              active: true,
              lastMessageAt: null,
            },
          },
          { status: 201 },
        );
      }
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
}

// Teach a Bot's Try it, once a Bot learned a task from a recording: a new conversation with the task in the box.
test("/ starts the box with the words a link hands over, and sends them only when the person does", async () => {
  const own = ownGeneral({ id: "own-public", name: "Own Public" });
  const starts: string[][] = [];
  installHomeRoutingFetch({
    routeResponse: problem(503, "router down"),
    starts,
  });
  const view = renderHome(
    queryClientWithAgents([own]),
    "/?ask=Find%20my%20meeting",
  );
  const box = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe("Find my meeting"));
  expect(starts).toEqual([]);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name: "Send message" }));
  await waitFor(() => expect(starts).toEqual([["own-public"]]));
});

/*
 * NO MODEL PICKS THE BOT (harness round, 16 Dec 2026). A message with no `@` used to be sent to the
 * server first (`POST /conversations/route`), where a small model chose a Bot, in front of the run.
 * Now it goes to the default Bot the hint names, picked here with no request. The server's router is
 * still installed below and would pick somebody else, so a request to it would show.
 */
test("/ sends a message with no @ to the default Bot, and asks the server nothing first", async () => {
  const ownPublic = ownGeneral({ id: "own-public", name: "Own Public" });
  const sharedPublic = agent({
    id: "shared-public",
    mine: false,
    name: "Shared Public",
    visibility: "public",
  });
  const starts: string[][] = [];
  installHomeRoutingFetch({
    routeResponse: Response.json({
      botId: "shared-public",
      fallback: false,
      name: "Shared Public",
      reason: "matched",
      viaMention: false,
    }),
    starts,
  });
  const routed: string[] = [];
  const installed = global.fetch;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === ROUTE_PATH) routed.push(String(init?.body));
      return installed(input, init);
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderHome(queryClientWithAgents([ownPublic, sharedPublic]));
  // The hint under the heading names who answers.
  expect(
    await view.findByText("Own Public answers.", { exact: false }),
  ).toBeTruthy();

  await submitHomeMessage(view, "hello");

  await waitFor(() => expect(starts).toEqual([["own-public"]]));
  expect(routed).toEqual([]);
});

test("send opens the placeholder at once, and the only write before the run is the conversation", async () => {
  const asked: string[] = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      // Only the writes: the page's own reads (who is signed in, the roster, every Bot's skills,
      // which is a POST with the Bots in its body) are not the start.
      if (init?.method === "POST" && url !== BOT_GRANTS_READ_PATH)
        asked.push(url);
      // The conversation never answers: whatever is on screen got there without it.
      if (url === CONVERSATIONS_PATH) return new Promise<Response>(() => {});
      // The page's reads answer, as a server's do, so they never hold the page's places in flight.
      return Response.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = renderHome(
    queryClientWithAgents([ownGeneral({ id: "default", name: "Default" })]),
  );

  await submitHomeMessage(view, "hello");

  expect(await view.findByText("Starting")).toBeTruthy();
  await waitFor(() => expect(asked).toEqual([CONVERSATIONS_PATH]));
});

/** The server's refusal to make a conversation, which the start carries back home. */
const PAUSED = "New conversations are paused for a moment. Try again soon.";

/** A fetch whose conversation answers only when told to, so the person can leave the placeholder. */
function installHeldConversation(): { answer: (response: Response) => void } {
  const held: { answer: (response: Response) => void } = {
    answer: () => undefined,
  };
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url === CONVERSATIONS_PATH && init?.method === "POST")
        return new Promise<Response>((resolve) => {
          held.answer = resolve;
        });
      if (url === BOT_GRANTS_READ_PATH) return Response.json({ bots: [] });
      throw new Error(`Unexpected fetch: ${url}`);
    },
    { preconnect: originalFetch.preconnect },
  );
  return held;
}

test("a start that fails after the person went back home shows its words and reason on that home page", async () => {
  const held = installHeldConversation();
  const view = renderHome(
    queryClientWithAgents([ownGeneral({ id: "default", name: "Default" })]),
  );

  await submitHomeMessage(view, "ask analyst");
  expect(await view.findByText("Starting")).toBeTruthy();
  // Home's own link, while the conversation is still being made: a home page mounted before the
  // failure.
  await view.router.navigate({ to: "/" });
  await view.findByRole("textbox", { name: "Message" });

  held.answer(problem(503, PAUSED));

  // Both, in one wait. The reason shows in the render that restores the start, and the words reach
  // the box after it, in PromptArea's own effect, which under load runs a task later.
  await waitFor(() => {
    expect(view.getByRole("alert").textContent).toContain(PAUSED);
    expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
      "ask analyst",
    );
  });
});

test("a start that fails while the person is writing something else on home leaves the box alone", async () => {
  const held = installHeldConversation();
  const view = renderHome(
    queryClientWithAgents([ownGeneral({ id: "default", name: "Default" })]),
  );

  await submitHomeMessage(view, "ask analyst");
  expect(await view.findByText("Starting")).toBeTruthy();
  await view.router.navigate({ to: "/" });
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "something new",
  );

  held.answer(problem(503, PAUSED));

  // Nothing to wait on but the failure itself; give it the turns it needs to land.
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(view.getByRole("textbox", { name: "Message" }).textContent).toBe(
    "something new",
  );
  // Kept for the next home page, which is not this test's to open.
  expect(takeFailedStart()?.text).toBe("ask analyst");
});

/*
 * A MESSAGE THAT SPEAKS TO A BOT BY NAME GOES TO THAT BOT (18 Dec 2026). Onboarding Email 1's button
 * opens Home with "Chief of Staff, plan my week with me…" typed in. Until 1.2.25 the server's route
 * matched that name before it asked its model; taking the call away sent every new person to their
 * General Assistant. Emails already sent carry the link, so the words alone have to reach the Bot.
 */
const EMAIL_ONE =
  "Chief of Staff, plan my week with me. Look at my calendar and tell me what needs me.";
const CHIEF_PATH = "/api/v2/organizations/default/people/me/chief-of-staff";

function chiefOfStaffState(botId: string) {
  return {
    chiefOfStaff: {
      botId,
      name: "Chief of Staff",
      conversationId: "chief-conversation",
      checkInId: "chief-check-in",
      createdAt: "2026-12-16T09:00:00.000Z",
      lastRun: null,
      nextSweepAt: null,
      covered: 1,
    },
    off: null,
  };
}

/** A new person's roster: their own General Assistant and their own Chief of Staff. */
function newPersonsBots() {
  return [
    ownGeneral({ id: "general", name: "General Assistant" }),
    agent({ id: "chief", name: "Chief of Staff" }),
  ];
}

function installChiefAwareFetch(starts: string[][]) {
  installHomeRoutingFetch({
    routeResponse: problem(500, "The router is not asked."),
    starts,
  });
  const installed = global.fetch;
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === CHIEF_PATH)
        return Response.json(chiefOfStaffState("chief"));
      return installed(input, init);
    },
    { preconnect: originalFetch.preconnect },
  );
}

test("/ with Email 1's words: the Chief of Staff is named above the box, and gets the message only when sent", async () => {
  const starts: string[][] = [];
  installChiefAwareFetch(starts);
  const view = renderHome(
    queryClientWithAgents(newPersonsBots()),
    `/?ask=${encodeURIComponent(EMAIL_ONE)}`,
  );
  const box = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe(EMAIL_ONE));
  await waitFor(() =>
    expect(
      view.container
        .querySelector("[data-answers]")
        ?.getAttribute("data-answers"),
    ).toBe("chief"),
  );
  expect(starts).toEqual([]);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name: "Send message" }));
  await waitFor(() => expect(starts).toEqual([["chief"]]));
});

test("/ names nobody who answers while OpenBot is read-only, and does again once it's paid for", async () => {
  installChiefAwareFetch([]);
  const billing = (status: "locked" | "none") =>
    act(() =>
      appQueryClient.setQueryData(billingKey, { status, cardExpiresOn: null }),
    );
  billing("locked");
  try {
    const view = renderHome(queryClientWithAgents(newPersonsBots()));
    await view.findByRole("heading", { level: 1 });
    expect(view.container.querySelector("[data-answers]")).toBeNull();
    billing("none");
    await waitFor(() =>
      expect(view.container.querySelector("[data-answers]")).not.toBeNull(),
    );
  } finally {
    appQueryClient.removeQueries({ queryKey: billingKey });
  }
});

test("/?bot=chief-of-staff locks the box to the person's own Chief of Staff, with the words in it", async () => {
  const starts: string[][] = [];
  installChiefAwareFetch(starts);
  const view = renderHome(
    queryClientWithAgents(newPersonsBots()),
    `/?bot=chief-of-staff&ask=${encodeURIComponent("plan my week with me")}`,
  );
  const box = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() =>
    expect(box.textContent).toContain("plan my week with me"),
  );
  expect(starts).toEqual([]);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name: "Send message" }));
  await waitFor(() => expect(starts).toEqual([["chief"]]));
});

test("/ typed in the box: a Bot spoken to by name gets it, a Bot only mentioned doesn't", async () => {
  const starts: string[][] = [];
  installChiefAwareFetch(starts);
  const view = renderHome(queryClientWithAgents(newPersonsBots()));
  await submitHomeMessage(view, "hey chief of staff what needs me today");
  await waitFor(() => expect(starts).toEqual([["chief"]]));

  cleanup();
  const again: string[][] = [];
  installChiefAwareFetch(again);
  const second = renderHome(queryClientWithAgents(newPersonsBots()));
  await submitHomeMessage(second, "don't tell my Chief of Staff about this");
  await waitFor(() => expect(again).toEqual([["general"]]));
});

test("the name rule, on the words people and emails really use", () => {
  const roster = [
    ...newPersonsBots(),
    agent({ id: "research", name: "Research" }),
    agent({ id: "research-lead", name: "Research Lead" }),
    agent({ id: "org-chief", name: "Chief of Staff", mine: false }),
  ];
  const to = (text: string) => pickBotFor({ text, skills: [], roster });
  // Emails 1 and 3, as sent.
  expect(to(EMAIL_ONE)).toBe("chief");
  expect(
    to(
      "Chief of Staff, every Monday at 8am send me a brief of my week: meetings, deadlines and what needs me.",
    ),
  ).toBe("chief");
  // Greeted, asked, or with an @ typed as words. Case and spacing don't matter.
  expect(to("Hi Chief of Staff, what's on today?")).toBe("chief");
  expect(to("can you ask   CHIEF OF STAFF to look at my inbox")).toBe("chief");
  expect(to("@Research find three papers on tides")).toBe("research");
  // The longer name wins where both start at the same place.
  expect(to("Research Lead, review this plan")).toBe("research-lead");
  // A name only mentioned, or inside a word, is not spoken to: the default Bot.
  expect(to("don't send this to Research")).toBe("general");
  expect(to("Researchers say tides are slowing")).toBe("general");
  expect(to("plan my week")).toBe("general");
  // Two Bots spoken to: the person picks one with @.
  expect(() => to("ask Research and Chief of Staff to compare notes")).toThrow(
    /Choose one with @/,
  );
});

/** A skill as the one read of every Bot's skills answers it (`botsSkillsQueryOptions`). */
function skill(slug: string, title: string) {
  return { slug, title, summary: "", instructions: "", tools: [] };
}

test("a / skill only another Bot has goes to that Bot, with no request first", async () => {
  const starts: string[][] = [];
  installHomeRoutingFetch({
    routeResponse: problem(500, "The router is not asked."),
    starts,
  });
  const client = queryClientWithAgents([
    ownGeneral({ id: "default", name: "Default" }),
    agent({ id: "writer", name: "Writer", visibility: "public" }),
  ]);
  client.setQueryData(pluginKeys.skillsForAgents(["default", "writer"]), {
    writer: [skill("draft", "Draft skill")],
  });
  const view = renderHome(client);
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("textbox", { name: "Message" }));
  await user.keyboard("/draft");
  await user.click(await view.findByRole("option", { name: /Draft skill/ }));
  await user.click(await view.findByRole("button", { name: "Send message" }));

  await waitFor(() => expect(starts).toEqual([["writer"]]));
});

test("the rule: the default Bot, else the first Bot with every skill, else a refusal", () => {
  const mine = ownGeneral({ id: "mine", name: "Mine" });
  const writer = agent({ id: "writer", name: "Writer", mine: false });
  const roster = [writer, mine];
  const held: Record<string, string[]> = {
    first: ["mine"],
    draft: ["writer"],
    own: ["mine", "writer"],
  };
  const botsFor = (slug: string) => held[slug] ?? [];

  // No skill: the default Bot, the person's own ahead of one shared with them.
  expect(pickBotFor({ skills: [], roster, botsFor })).toBe("mine");
  // A skill everyone's runs have (a person's own skill): still the default.
  expect(pickBotFor({ skills: ["own"], roster, botsFor })).toBe("mine");
  // A skill only another Bot has: that Bot.
  expect(pickBotFor({ skills: ["draft"], roster, botsFor })).toBe("writer");
  // Skills no one Bot has together: refused, and the composer keeps the message.
  expect(() =>
    pickBotFor({ skills: ["first", "draft"], roster, botsFor }),
  ).toThrow(NO_BOT_HAS_THE_SKILLS);
  // No Bot at all: refused.
  expect(() => pickBotFor({ skills: [], roster: [], botsFor })).toThrow();
  // No General Assistant of their own: as before, the Bot they last talked to, else their own first
  // Bot. A skill still finds the Bot that has it.
  const ownOther = agent({ id: "other", name: "Other", mine: true });
  expect(pickBotFor({ skills: [], roster: [writer, ownOther], botsFor })).toBe(
    "other",
  );
  const talkedTo = { ...writer, lastTalkedToAt: "2026-12-15T09:00:00.000Z" };
  expect(
    pickBotFor({ skills: [], roster: [talkedTo, ownOther], botsFor }),
  ).toBe("writer");
  expect(
    pickBotFor({ skills: ["draft"], roster: [writer, ownOther], botsFor }),
  ).toBe("writer");
});
