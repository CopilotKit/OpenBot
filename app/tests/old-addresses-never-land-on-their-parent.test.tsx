import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { AgentProfile } from "@/lib/agents/queries";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import { botPath, botResponse } from "./bots-api";
import { answerServer, type World } from "./inbox-scene";
import { settleReactWork } from "./settle-react-work";

// Every old page of a Bot and of the Chief of Staff is opened through the app's own route tree.
setDefaultTimeout(180_000);

/*
 * NO OLD ADDRESS LANDS ON ITS PARENT'S PAGE IN THE NEW DESIGN.
 *
 * FOUND RESTORING 1.5's DROPPED FEATURES (1 Jan 2027). A Bot's Proactivity opens pages of its own
 * (Reports to, Schedule, Add focus, Add event, What it has learned, a focus's page), and the Chief of
 * Staff had a Made list. The new design gave each one's address to its parent: every one of
 * `/bots/<id>/proactivity/<page>` opened Proactivity, and `/chief-of-staff/made` opened Inbox. A row
 * on Proactivity that linked its page then led back to the Proactivity it was on, and the page was
 * gone, with nothing to say so. The tests of those addresses pinned where each one landed, so the
 * collapse read as a feature.
 *
 * One rule for every old page of a Bot and of the Chief of Staff, whatever is added later: opened with
 * the new design on, a page's address never lands where the page it sits under lands. A page the new
 * design holds as part of its parent, on purpose, is named below with why.
 */

/** The families of old addresses the rule holds, as the route tree names them. */
const FAMILIES = [
  "/bots/$agentId/",
  "/chief-of-staff",
  "/settings/chief-of-staff",
];

/**
 * Old pages that do land where their parent does, each because the new design holds the same thing
 * there, never a page of its own dropped.
 */
const SAME_AS_PARENT: Record<string, string> = {
  // The Chief of Staff's page opened on its Tasks, which are Inbox's list in the new design.
  "/chief-of-staff/tasks":
    "the Chief of Staff's page opened on Tasks: Inbox is that list",
  // Bot Admin's Add connector is Plugins' own Add connector section, on the same page.
  "/bots/$agentId/connectors/new":
    "Add connector is a section of Plugins, not a page of its own",
};

const BOT = "growth";

const GROWTH: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  id: BOT,
  name: "Growth Analyst",
  title: "",
  roleDescription: "Signups, activation and retention",
  instructions: "Compare equal periods.",
  avatarSeed: "g",
  visibility: "private",
  endpoint: null,
  builtIn: true,
  hasAuth: false,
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

let world: World;
const held: ((answer: Response) => void)[] = [];
const originalFetch = globalThis.fetch;

async function answer(
  input: RequestInfo | URL,
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(
    input instanceof Request ? input.url : String(input),
    location.origin,
  );
  const method = (
    init?.method ?? (input instanceof Request ? input.method : "GET")
  ).toUpperCase();
  if (url.pathname === botPath(BOT) && method === "GET")
    return botResponse(GROWTH);
  // The Bot's main chat is held, so the app stays on the address it landed on.
  if (url.pathname === `${botPath(BOT)}/main-conversation`)
    return new Promise<Response>((resolve) => held.push(resolve));
  const served = await answerServer(world, input, init, {
    asked: [],
    unanswered: [],
  });
  // Bot Admin off: its own redirects are another rule's (lib/bot-admin/redirect.ts).
  if (url.pathname === "/api/v2/organizations/default/deployment")
    return Response.json({ ...(await served.json()), botAdmin: false });
  return served;
}

beforeAll(() =>
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  }),
);
beforeEach(() => {
  world = { scene: "inbox", usedUp: false, redesign: true };
  queryClient.clear();
  setCurrentOrganization("default");
  globalThis.fetch = Object.assign(answer, {
    preconnect: originalFetch.preconnect,
  }) as typeof fetch;
});
afterEach(async () => {
  cleanup();
  for (const resolve of held.splice(0))
    resolve(new Response(null, { status: 503 }));
  await settleReactWork();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

/** Every old address the rule holds: no parameter but the Bot's, and not a Bot's own page. */
function oldAddresses(): string[] {
  const router = createRouter({ routeTree, context: { queryClient } });
  return Object.keys(router.routesByPath)
    .map((path) => (path.length > 1 ? path.replace(/\/$/, "") : path))
    .filter(
      (path) =>
        FAMILIES.some((family) => path.startsWith(family)) &&
        !path.replace("$agentId", "").includes("$"),
    );
}

/** The page an address lands on with the new design: its path, and the page of Bot settings it names. */
async function landing(address: string): Promise<string> {
  const from = address.replace("$agentId", BOT);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [from] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  await waitFor(
    () => {
      expect(`${from} ${router.state.location.pathname}`).not.toBe(
        `${from} ${from}`,
      );
      expect(router.state.status).toBe("idle");
    },
    { timeout: 15_000 },
  );
  const { pathname, search } = router.state.location;
  const page = (search as Record<string, unknown>).settings;
  const landed = page ? `${pathname}?settings=${String(page)}` : pathname;
  cleanup();
  for (const resolve of held.splice(0))
    resolve(new Response(null, { status: 503 }));
  queryClient.clear();
  return landed;
}

/** The old address `address` sits under, in the same family, if any. A Bot's own page is none. */
function parentOf(address: string, all: string[]): string | null {
  const parts = address.split("/");
  for (let cut = parts.length - 1; cut > 1; cut--) {
    const parent = parts.slice(0, cut).join("/");
    if (parent === "/bots/$agentId") return null;
    if (all.includes(parent)) return parent;
  }
  return null;
}

test("with the new design, no old page of a Bot or of the Chief of Staff lands where its parent does", async () => {
  const all = oldAddresses();
  // The families are all there: a Bot's pages, the Chief of Staff's and its older Settings address.
  expect(all).toContain("/bots/$agentId/proactivity/learned");
  expect(all).toContain("/chief-of-staff/made");
  expect(all).toContain("/settings/chief-of-staff/instructions");

  const landed = new Map<string, string>();
  for (const address of all) landed.set(address, await landing(address));

  const collapsed = all.flatMap((address) => {
    const parent = parentOf(address, all);
    if (!parent || Object.hasOwn(SAME_AS_PARENT, address)) return [];
    return landed.get(address) === landed.get(parent)
      ? [`${address} lands where ${parent} does: ${landed.get(address)}`]
      : [];
  });
  expect(collapsed).toEqual([]);
  // Each page named as part of its parent still is, so the list only holds what is true.
  for (const address of Object.keys(SAME_AS_PARENT)) {
    const parent = parentOf(address, all);
    expect(parent).not.toBeNull();
    expect(landed.get(address)).toBe(landed.get(parent ?? "") ?? "");
  }
});
