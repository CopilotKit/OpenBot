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
import { BotLookProvider } from "@/components/agents/bot-look";
import { forgetHandedCaret } from "@/components/channels/composer/composer";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import {
  rememberInvitationLink,
  takeInvitationLink,
} from "@/lib/organizations/invitation-link";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { Route as StartRoute } from "@/routes/_authed/_app/start.$startId";
import { CONVERSATIONS_PATH } from "./conversations-api";
import { drawHomeWithoutSidebarToggle } from "./home-fallback-routing.fixture";
import { settleReactWork } from "./settle-react-work";

await drawHomeWithoutSidebarToggle();

/**
 * HOME TAKES ONBOARDING'S FIRST TASK. The first task step hands its words to home in router state,
 * and home starts the conversation with them. The real home route component; only `fetch` is a
 * fixture.
 */

const originalFetch = globalThis.fetch;

const assistant: AgentProfile = {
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
  name: "Assistant",
  roleDescription: "Helps with anything.",
  // The person's own General Assistant: where a message nobody was named for goes.
  systemOwned: false,
  packageBotId: "general-assistant",
  title: "Personal Assistant",
  visibility: "private",
  id: "assistant",
};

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
  forgetHandedCaret();
  answer = (url) => {
    throw new Error(`Unexpected fetch: ${url}`);
  };
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** Onboarding's last step, then home with the words in router state, as the step leaves them. */
async function handedHome(task: string) {
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(agentKeys.list(false), [assistant]);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    edition: "team",
  });
  const rootRoute = createRootRoute({ component: Outlet });
  type Wiring = Parameters<typeof StartRoute.update>[0] & {
    id: string;
    path: string;
    getParentRoute: () => typeof rootRoute;
  };
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/onboarding",
        component: () => <p>Onboarding</p>,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: HomeRoute.options.component,
      }),
      StartRoute.update({
        id: "/start/$startId",
        path: "/start/$startId",
        getParentRoute: () => rootRoute,
      } as Wiring),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/channel/$channelId",
        component: () => <p>The conversation</p>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/onboarding"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <BotLookProvider value="orb">
        <RouterProvider router={router} />
      </BotLookProvider>
    </QueryClientProvider>,
  );
  await view.findByText("Onboarding");
  await router.navigate({ to: "/", state: { firstTask: task } as never });
  return Object.assign(view, { router });
}

test("a first task whose start fails comes back to home's box with its words and the reason", async () => {
  answer = async (url, init) => {
    if (url === CONVERSATIONS_PATH && init?.method === "POST")
      return Response.json(
        { title: "Unavailable", detail: "The server is busy." },
        {
          status: 503,
          headers: { "content-type": "application/problem+json" },
        },
      );
    throw new Error(`Unexpected fetch: ${url}`);
  };
  const view = await handedHome("Plan my week");
  await view.findByRole("alert");
  await waitFor(() =>
    expect(
      view.getByRole("textbox", { name: "Message" }).textContent,
    ).toContain("Plan my week"),
  );
  expect(view.router.state.location.pathname).toBe("/");
});

/** Home's `beforeLoad`, run as the router runs it for a visit. */
async function homeBeforeLoad(state: Record<string, unknown>) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(deploymentKeys.capabilities(), { edition: "team" });
  const run = HomeRoute.options.beforeLoad as unknown as (match: {
    context: { queryClient: QueryClient };
    preload: boolean;
    location: { pathname: string; state: Record<string, unknown> };
  }) => Promise<unknown>;
  return run({
    context: { queryClient },
    preload: false,
    location: { pathname: "/", state },
  });
}

test("an invitation remembered from before sign-in waits while home starts the first task, and is taken on the next visit", async () => {
  rememberInvitationLink("/invitations/inv-1");
  try {
    // Handed the first task: home stays, so the task is sent, and the invitation is kept.
    await homeBeforeLoad({ firstTask: "Plan my week" });
    // The next visit hands them on to it.
    const next = await homeBeforeLoad({}).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    expect(JSON.stringify(next)).toContain("inv-1");
  } finally {
    takeInvitationLink();
  }
});
