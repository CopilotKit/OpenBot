import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { MovedBotKeysBanner } from "@/components/moves/moved-bot-keys-notice";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { getListBotsMockHandler } from "@/lib/api/generated/bots/bots.msw";
import type { Import, MoveNote } from "@/lib/api/generated/model";
import {
  getListImportsMockHandler,
  getListImportsResponseMock,
} from "@/lib/api/generated/moving-to-openbot-cloud/moving-to-openbot-cloud.msw";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { deploymentBody } from "./admin-settings-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * After a move to OpenBot Cloud, the Bots whose key couldn't come across are named in a slim bar
 * over every page, each a link to its Key setting, until each has a key again or is gone.
 *
 * Found dogfooding OpenBot Cloud: the person's Bots connected to their own agents arrived with no
 * key, and the first they knew of it was every message refused with a 401. A move now says which
 * Bots it couldn't bring a key for (the `bot-key-not-brought` note, with the Bots by id), and this
 * bar is where the person reads it.
 *
 * The server is the spec's own: the MSW handlers Orval generates for listImports and listBots.
 */

const BASE = getListImportsResponseMock().items[0] as Import;

/** The note a move leaves for Bots whose key didn't come across, as the server writes it. */
const NOT_BROUGHT: MoveNote = {
  code: "bot-key-not-brought",
  kind: "bots",
  count: 2,
  message:
    "2 Bots need their key set again here: Research and Old Helper. Their keys couldn't come across.",
  items: ["Research", "Old Helper"],
  bots: [
    { id: "research", name: "Research" },
    // Deleted since the move: nothing to do for it.
    { id: "old-helper", name: "Old Helper" },
  ],
};

const MOVED: Import = {
  ...BASE,
  id: "imp_moved",
  status: "imported",
  finishedAt: "2026-11-30T10:00:00Z",
  notes: [NOT_BROUGHT],
};
/** A move that stopped part way has moved nothing the person would miss. */
const STOPPED: Import = {
  ...BASE,
  id: "imp_stopped",
  status: "failed",
  error: "It stopped.",
  notes: [
    {
      ...NOT_BROUGHT,
      count: 1,
      items: ["Drafts"],
      bots: [{ id: "drafts", name: "Drafts" }],
    },
  ],
};

function bot(id: string, name: string, hasAuth: boolean): AgentProfile {
  return {
    assignedToMe: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    id,
    name,
    title: "",
    roleDescription: "Works.",
    avatarSeed: id,
    visibility: "private",
    endpoint: `https://${id}.up.railway.app/ag-ui`,
    builtIn: false,
    hasAuth,
    hasCallbackToken: false,
    isolated: false,
    isolationActive: false,
    isolationOffReason: null,
    hidden: false,
    pinned: false,
    systemOwned: false,
    canManage: true,
    mine: true,
  };
}

let hosted = true;
let bots: AgentProfile[] = [];
let importsRead = 0;

const server = setupServer(
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({ ...deploymentBody(), hostedSignIn: hosted }),
  ),
  getListImportsMockHandler(() => {
    importsRead += 1;
    return { items: [MOVED, STOPPED], nextCursor: null };
  }),
  getListBotsMockHandler(({ request }) => {
    const hidden = new URL(request.url).searchParams.get("hidden") === "true";
    return { bots: hidden ? [] : bots, nextCursor: null };
  }),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  hosted = true;
  bots = [];
  importsRead = 0;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function draw() {
  const rootRoute = createRootRoute();
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/",
        component: MovedBotKeysBanner,
      }),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/bots/$agentId/setup/key",
        component: () => null,
      }),
    ]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("the Bots a move couldn't bring a key for are named, each a link to its key, until it has one", async () => {
  bots = [
    bot("research", "Research", false),
    // Listed by no move, without a key of its own: not this bar's business.
    bot("scratch", "Scratch", false),
  ];
  const view = draw();

  const bar = await view.findByRole("complementary", {
    name: "Bots that need their key",
  });
  expect(bar.querySelector("p")?.textContent).toBe(
    "1 Bot from your move needs its key added again.",
  );
  const links = [...bar.querySelectorAll("a")];
  expect(links.map((link) => link.textContent)).toEqual(["Research"]);
  expect(links[0]?.getAttribute("href")).toBe("/bots/research/setup/key");

  // The key added (on its Setup page, or anywhere): read again, the Bot has one and the bar goes.
  bots = [bot("research", "Research", true), bot("scratch", "Scratch", false)];
  await act(async () => {
    await queryClient.invalidateQueries({ queryKey: agentKeys.all });
  });
  await waitFor(() =>
    expect(
      view.queryByRole("complementary", { name: "Bots that need their key" }),
    ).toBeNull(),
  );
});

test("each Bot a move listed that is still without its key is named", async () => {
  bots = [
    bot("research", "Research", false),
    bot("old-helper", "Old Helper", false),
  ];
  const view = draw();
  const bar = await view.findByRole("complementary", {
    name: "Bots that need their key",
  });
  expect(bar.querySelector("p")?.textContent).toBe(
    "2 Bots from your move need their keys added again.",
  );
  expect(
    [...bar.querySelectorAll("a")].map((link) => link.textContent),
  ).toEqual(["Research", "Old Helper"]);
});

test("an OpenBot nobody moved to shows nothing, and isn't asked about moves", async () => {
  hosted = false;
  bots = [bot("research", "Research", false)];
  const view = draw();
  await waitFor(() =>
    expect(
      queryClient.getQueryData(deploymentKeys.capabilities()),
    ).toBeDefined(),
  );
  await settleReactWork();
  expect(
    view.queryByRole("complementary", { name: "Bots that need their key" }),
  ).toBeNull();
  expect(importsRead).toBe(0);
});
