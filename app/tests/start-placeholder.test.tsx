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
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { BotLookProvider } from "@/components/agents/bot-look";
import { forgetHandedCaret } from "@/components/channels/composer/composer";
import {
  readSavedDraft,
  savedDraftKey,
} from "@/components/channels/composer/saved-draft";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { authKeys } from "@/lib/auth/queries";
import {
  beginPendingStart,
  endPendingStart,
  settlePendingStart,
} from "@/lib/channels/pending-start";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient as appQueryClient } from "@/query-client";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { Route as StartRoute } from "@/routes/_authed/_app/start.$startId";
import { CONVERSATIONS_PATH } from "./conversations-api";
import { drawHomeWithoutSidebarToggle } from "./home-fallback-routing.fixture";
import { settleReactWork } from "./settle-react-work";
import { signedInForEachTest } from "./signed-in";

// Somebody signed in: what the page keeps of theirs is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

await drawHomeWithoutSidebarToggle();

/**
 * THE PLACEHOLDER A MESSAGE FROM HOME OPENS, BEFORE ITS CONVERSATION EXISTS.
 *
 * It stands in for the conversation, so it has to be drawn the way the conversation is drawn, or
 * the message jumps when the real one replaces it. And it is a page in the history like any other:
 * somebody who leaves it and comes back after the conversation was made is coming back to that
 * conversation. Everything here is the real route component; only `fetch` is a fixture.
 */

const originalFetch = globalThis.fetch;

const knowledge: AgentProfile = {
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
  name: "Knowledge",
  roleDescription: "Answers company questions.",
  // The person's own General Assistant: where a message nobody was named for goes.
  systemOwned: false,
  packageBotId: "general-assistant",
  title: "Company Knowledge",
  visibility: "private",
  id: "knowledge",
};

/** What `fetch` answers in this file; a test that sends something replaces it. */
let answer: (url: string, init?: RequestInit) => Promise<Response> = (url) => {
  throw new Error(`Unexpected fetch: ${url}`);
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      answer(typeof input === "string" ? input : input.toString(), init),
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  // A box unmounted by `cleanup` while it had the caret would hand it to the next test's box.
  forgetHandedCaret();
  for (const id of ["named", "settled", "reloaded"]) endPendingStart(id);
  answer = (url) => {
    throw new Error(`Unexpected fetch: ${url}`);
  };
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

function renderAt(path: string, { home = false } = {}) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  // What the home page that sent the message had already loaded.
  queryClient.setQueryData(agentKeys.list(false), [knowledge]);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "team",
  });

  const rootRoute = createRootRoute({ component: Outlet });
  type TestFileRouteWiring = Parameters<typeof StartRoute.update>[0] & {
    id: string;
    path: string;
    getParentRoute: () => typeof rootRoute;
  };
  const routeTree = rootRoute.addChildren([
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: home ? HomeRoute.options.component : () => <p>Home</p>,
    }),
    StartRoute.update({
      id: "/start/$startId",
      path: "/start/$startId",
      getParentRoute: () => rootRoute,
    } as TestFileRouteWiring),
    createRoute({
      getParentRoute: () => rootRoute,
      path: "/channel/$channelId",
      component: () => <p>The conversation</p>,
    }),
  ]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BotLookProvider value="orb">
        <RouterProvider router={router} />
      </BotLookProvider>
    </QueryClientProvider>,
  );
  return Object.assign(view, { router });
}

test("the placeholder for a Bot named with @ is that conversation's own screen, Bot and all", async () => {
  beginPendingStart("named", {
    text: "Summarize our onboarding policy",
    agentId: "knowledge",
  });

  const view = renderAt("/start/named");

  // The Bot's intro above the message, as the conversation opens with it, from the roster at once.
  expect(
    (await view.findByRole("heading", { level: 1, name: "Knowledge" }))
      .textContent,
  ).toBe("Knowledge");
  // The message in the conversation's own transcript, not a copy of it drawn beside one.
  await waitFor(() =>
    expect(
      view.container
        .querySelector('[data-slot="message-scroller-viewport"]')
        ?.textContent?.includes("Summarize our onboarding policy"),
    ).toBe(true),
  );
  expect(
    view.container.querySelector('[data-slot="conversation-header"]')
      ?.textContent,
  ).toBe("Knowledge");
});

test("coming back to a placeholder whose conversation now exists opens the conversation", async () => {
  // The start finished while the person was elsewhere, and forgot itself, as it does.
  beginPendingStart("settled", { text: "hello", agentId: null });
  settlePendingStart("settled", "channel-9");
  endPendingStart("settled");

  const view = renderAt("/start/settled");

  expect(await view.findByText("The conversation")).toBeTruthy();
  expect(view.router.state.location.pathname).toBe("/channel/channel-9");
});

test("a placeholder nothing is being started under, after a reload, goes home", async () => {
  const view = renderAt("/start/reloaded");

  expect(await view.findByText("Home")).toBeTruthy();
  expect(view.router.state.location.pathname).toBe("/");
});

test("sent from home, left before it was made, and come back to: the conversation opens", async () => {
  // The conversation is made only when told to, so the person can leave before it is.
  let make: () => void = () => undefined;
  const made: string[] = [];
  answer = async (url, init) => {
    if (url === CONVERSATIONS_PATH && init?.method === "POST") {
      made.push(String(init.body));
      return new Promise<Response>((resolve) => {
        make = () =>
          resolve(
            Response.json(
              {
                conversation: {
                  id: "channel-made",
                  name: "Knowledge",
                  botIds: ["knowledge"],
                  threadId: "thread-made",
                  active: true,
                  lastMessageAt: null,
                },
              },
              { status: 201 },
            ),
          );
      });
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  const view = renderAt("/", { home: true });
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.type(
    await view.findByRole("textbox", { name: "Message" }),
    "What were our Q3 numbers?",
  );
  await user.click(await view.findByRole("button", { name: "Send message" }));
  await waitFor(() =>
    expect(view.router.state.location.pathname).toStartWith("/start/"),
  );

  // Off to home's own link while the conversation is being made; it is made behind it.
  await waitFor(() => expect(made).toHaveLength(1));
  await view.router.navigate({ to: "/" });
  make();
  // Not pulled back to it.
  await new Promise((resolve) => setTimeout(resolve, 20));
  expect(view.router.state.location.pathname).toBe("/");

  view.router.history.back();

  expect(await view.findByText("The conversation")).toBeTruthy();
  expect(view.router.state.location.pathname).toBe("/channel/channel-made");
});

test("sent from a Bot's own box, its words are gone when the box is opened again", async () => {
  // Drafts are kept per person: the one signed in for every test (signedInForEachTest, above). Never
  // a second person: one answered as signed in forgets the page (lib/auth/person-change.ts).
  const made: string[] = [];
  answer = async (url, init) => {
    if (url === CONVERSATIONS_PATH && init?.method === "POST") {
      made.push(String(init.body));
      return Response.json(
        {
          conversation: {
            id: "channel-bot",
            name: "Knowledge",
            botIds: ["knowledge"],
            threadId: "thread-bot",
            active: true,
            lastMessageAt: null,
          },
        },
        { status: 201 },
      );
    }
    throw new Error(`Unexpected fetch: ${url}`);
  };
  try {
    const view = renderAt("/?bot=knowledge", { home: true });
    const user = userEvent.setup({ document: view.container.ownerDocument });
    await user.type(
      await view.findByRole("textbox", { name: "Message" }),
      "What were our Q3 numbers?",
    );
    const kept = savedDraftKey("home-bot-knowledge") as string;
    await waitFor(() => expect(readSavedDraft(kept)).toBeDefined());

    await user.click(await view.findByRole("button", { name: "Send message" }));
    await waitFor(() => expect(made).toHaveLength(1));
    await waitFor(() =>
      expect(view.router.state.location.pathname).toBe("/channel/channel-bot"),
    );

    // The Bot's box keeps nothing of a message it sent: opened again, it starts empty.
    expect(readSavedDraft(kept)).toBeUndefined();
  } finally {
    appQueryClient.removeQueries({ queryKey: authKeys.currentUser() });
    window.localStorage.clear();
  }
});

/*
 * Pressing a Bot in the Bots panel opens home's box for it, to write to: the caret is in it, as a
 * conversation's box has it when the conversation opens. Home's own box leaves the caret alone.
 */
test("a Bot's own box has the caret in it when it opens; home's own box does not take it", async () => {
  const home = renderAt("/", { home: true });
  const plain = await home.findByRole("textbox", { name: "Message" });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(plain.ownerDocument.activeElement).not.toBe(plain);
  home.unmount();

  const view = renderAt("/?bot=knowledge", { home: true });
  const box = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.ownerDocument.activeElement).toBe(box));
});
