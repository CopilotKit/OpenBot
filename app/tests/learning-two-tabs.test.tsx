import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { learningKeys } from "@/lib/learning/queries";
import { LearningPage } from "@/routes/_authed/admin/learning";
import { answerBotsList } from "./bots-api";
import {
  LEARNING,
  learningConfigurationBody,
  learningContract,
  learningSettingsChanged,
  problem,
  requestOf,
  served,
} from "./learning-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Admin, Automatic learning, open in two tabs, or by two admins, at once.
 *
 * Participation was copied whole the moment an answer changed, and Save sent that copy: the
 * switch, the default container and every Bot's own setting. A tab that had changed only the
 * switch wrote back every Bot as it had read them, undoing another tab's change to a Bot. Now Save
 * sends only the answers changed, and each Bot changed on its own.
 *
 * Each tab is its own page with its own cache, over one fake server that applies each change as the
 * real one does (learningSettingsChanged).
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

function serve(settings: Record<string, unknown>) {
  const server = {
    settings,
    saved: [] as Record<string, unknown>[],
  };
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = requestOf(input, init);
      if (request.path === LEARNING.settings) {
        if (request.method === "PATCH") {
          const body = (request.body ?? {}) as Record<string, unknown>;
          server.saved.push(body);
          server.settings = learningSettingsChanged(server.settings, body);
          return served(
            learningContract.UpdateLearningSettingsResponse,
            learningConfigurationBody({ settings: server.settings }),
          );
        }
        return served(
          learningContract.GetLearningSettingsResponse,
          learningConfigurationBody({ settings: server.settings }),
        );
      }
      const bots = answerBotsList(input, init, { visible: [] });
      if (bots) return bots;
      return problem(
        502,
        "Couldn't reach Learning in the backend. Try again.",
        "LEARNING_UNREACHABLE",
      );
    },
    { preconnect: originalFetch.preconnect },
  );
  return server;
}

/** One tab: its own page and its own cache. */
function tab() {
  const client = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
      mutations: { retry: false },
    },
  });
  const router = createRouter({
    routeTree: createRootRoute({ component: LearningPage }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    screen: within(view.container as HTMLElement),
    /** The tab reads the settings again, as it does when it is brought back to the front. */
    reread: () =>
      act(() => client.invalidateQueries({ queryKey: learningKeys.settings })),
  };
}

test("a tab that changed only the switch keeps another tab's change to a Bot", async () => {
  const server = serve({
    enabled: true,
    defaultTarget: { containerId: "support" },
    bots: { "bot-a": { containerId: "sales" } },
  });
  const user = userEvent.setup({ document });

  // Tab B turns automatic learning off, and hasn't saved yet.
  const b = tab();
  await user.click(
    await b.screen.findByRole("checkbox", {
      name: /Turn on automatic learning/,
    }),
  );

  // Tab A leaves bot-a out of Learning and saves.
  const a = tab();
  await user.click(
    await a.screen.findByRole("combobox", { name: "bot-a participation" }),
  );
  await user.click(
    await within(document.body).findByRole("option", {
      name: "Leave out of Learning",
    }),
  );
  await user.click(
    a.screen.getByRole("button", { name: "Save Learning settings" }),
  );
  await waitFor(() =>
    expect(server.settings.bots).toEqual({ "bot-a": null }),
  );

  // Tab B reads the settings again, then saves.
  await b.reread();
  await user.click(
    b.screen.getByRole("button", { name: "Save Learning settings" }),
  );
  await waitFor(() => expect(server.saved).toHaveLength(2));

  // Both changes stand, and each tab sent only what it changed.
  expect(server.settings).toMatchObject({
    enabled: false,
    defaultTarget: { containerId: "support" },
    bots: { "bot-a": null },
  });
  expect(server.saved).toEqual([
    { botChanges: { "bot-a": null } },
    { enabled: false },
  ]);
});

test("a Bot put back on the default is named alone, and the other Bots are left as saved", async () => {
  const server = serve({
    enabled: true,
    defaultTarget: { containerId: "support" },
    bots: { "bot-a": null, "bot-b": { containerId: "sales" } },
  });
  const user = userEvent.setup({ document });
  const a = tab();
  await user.click(
    await a.screen.findByRole("combobox", { name: "bot-a participation" }),
  );
  await user.click(
    await within(document.body).findByRole("option", {
      name: /^Use (deployment|this organization's) default$/,
    }),
  );
  await user.click(
    a.screen.getByRole("button", { name: "Save Learning settings" }),
  );
  await waitFor(() =>
    expect(server.saved).toEqual([{ botsToDefault: ["bot-a"] }]),
  );
  expect(server.settings.bots).toEqual({ "bot-b": { containerId: "sales" } });
});
