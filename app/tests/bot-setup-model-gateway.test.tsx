import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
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
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { type AgentProfile, agentQueryOptions } from "@/lib/agents/queries";
import {
  getGetBotMockHandler,
  getGetBotModelGatewayMockHandler,
  getUpdateBotModelGatewayMockHandler,
} from "@/lib/api/generated/bots/bots.msw";
import type { BotModelGateway } from "@/lib/api/generated/model";
import {
  type AuthenticatedUser,
  currentUserQueryOptions,
} from "@/lib/auth/queries";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { mockModuleForThisFile } from "./module-mock";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

setDefaultTimeout(15_000);

await mockModuleForThisFile("@/lib/marks", () => ({
  markFor: vendoredMarkFor,
}));
const { SetupSections } = await import("@/components/bot-profile/setup");

/**
 * A connected Bot may run on this OpenBot's models only once an admin turns it on, from the Bot's
 * Setup. The server is the spec's own: the MSW handlers Orval generates beside the client, so the
 * switch reads and writes through the generated client at the API's own address. The PUT handler
 * keeps what it was sent, as the server does, and the GET answers with it.
 *
 * Asserted on the switch's role, name and aria-checked state, not on the words beside it.
 */

const SWITCH = { name: "Use this OpenBot's models" } as const;

/** A Bot a person connected at an address of their own, which OpenBot doesn't run. */
const CONNECTED: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: "scout",
  name: "Scout",
  title: "",
  roleDescription: "Finds leads.",
  avatarSeed: "scout",
  visibility: "private",
  endpoint: "https://agents.example.com/scout",
  builtIn: false,
  hasAuth: true,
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

const OFF: BotModelGateway = {
  on: false,
  applies: true,
  declared: true,
  inUse: false,
  changedBy: null,
  changedAt: null,
};

const ADMIN: AuthenticatedUser = {
  id: "dana",
  email: "dana@acme.example",
  name: "Dana Whitfield",
  role: "admin",
  onboarding: null,
};
const MEMBER: AuthenticatedUser = { ...ADMIN, id: "sam", role: "member" };

let bot: AgentProfile = CONNECTED;
let gateway: BotModelGateway = OFF;
let reads = 0;
let writes: { body: unknown; idempotencyKey: string | null }[] = [];

const server = setupServer(
  getGetBotMockHandler(() => ({ bot })),
  getGetBotModelGatewayMockHandler(() => {
    reads += 1;
    return gateway;
  }),
  getUpdateBotModelGatewayMockHandler(async ({ request }) => {
    const body = await request.json();
    writes.push({
      body,
      idempotencyKey: request.headers.get("Idempotency-Key"),
    });
    gateway = {
      ...gateway,
      on: body.on,
      inUse: body.on && gateway.declared === true && gateway.applies,
      changedBy: { id: ADMIN.id, name: ADMIN.name ?? null },
      changedAt: "2026-12-15T09:30:00.000Z",
    };
    return gateway;
  }),
  // Everything else Setup asks for is not this test's business, and is not found.
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  server.resetHandlers();
  bot = CONNECTED;
  gateway = OFF;
  reads = 0;
  writes = [];
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function SetupOf({ botId }: { botId: string }) {
  const read = useQuery(agentQueryOptions(botId));
  return read.data ? <SetupSections agent={read.data} /> : null;
}

/** Setup for `who`, signed in as the gate leaves them in the cache. */
function draw(who: AuthenticatedUser, shown: AgentProfile = CONNECTED) {
  bot = shown;
  queryClient.setQueryData(currentUserQueryOptions().queryKey, who);
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <SetupOf botId={shown.id} />,
    }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

const row = (view: ReturnType<typeof draw>) =>
  view.container.querySelector("[data-model-gateway]");

test("an admin turns a connected Bot onto this OpenBot's models, and the switch reads back what the server saved", async () => {
  const view = draw(ADMIN);
  const toggle = await view.findByRole("switch", SWITCH);
  expect(toggle.getAttribute("aria-checked")).toBe("false");

  await act(async () => {
    fireEvent.click(toggle);
  });
  await settleReactWork();

  expect(writes).toHaveLength(1);
  expect(writes[0]?.body).toEqual({ on: true });
  // Every write carries its own Idempotency-Key, as the spec requires.
  expect(writes[0]?.idempotencyKey).toBeTruthy();
  await waitFor(() =>
    expect(view.getByRole("switch", SWITCH).getAttribute("aria-checked")).toBe(
      "true",
    ),
  );

  // And off again, at once.
  await act(async () => {
    fireEvent.click(view.getByRole("switch", SWITCH));
  });
  await settleReactWork();
  expect(writes.map((write) => write.body)).toEqual([
    { on: true },
    { on: false },
  ]);
  expect(writes[1]?.idempotencyKey).not.toBe(writes[0]?.idempotencyKey);
  await waitFor(() =>
    expect(view.getByRole("switch", SWITCH).getAttribute("aria-checked")).toBe(
      "false",
    ),
  );
});

test("the Bot's owner who isn't an admin sees the state and gets no switch", async () => {
  gateway = { ...OFF, on: true, inUse: true };
  const view = draw(MEMBER);
  await waitFor(() => expect(row(view)).not.toBeNull());
  expect(view.queryByRole("switch", SWITCH)).toBeNull();
  expect(writes).toHaveLength(0);
});

test("where this OpenBot can't offer its models, an admin can't turn it on", async () => {
  gateway = { ...OFF, applies: false };
  const view = draw(ADMIN);
  const toggle = await view.findByRole("switch", SWITCH);
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(
    toggle.hasAttribute("data-disabled") ||
      toggle.getAttribute("aria-disabled") === "true",
  ).toBe(true);
});

test("a Bot OpenBot runs itself has no switch and isn't asked about one", async () => {
  const view = draw(ADMIN, {
    ...CONNECTED,
    keyFromOpenBot: true,
    runsOnOpenBotModel: true,
  });
  await view.findByRole("heading", { name: "Connection" });
  await settleReactWork();
  expect(row(view)).toBeNull();
  expect(reads).toBe(0);
});

test("a server older than the switch answers 404, and the row isn't drawn", async () => {
  server.use(
    http.get(
      "*/api/v2/organizations/:organizationId/bots/:botId/model-gateway",
      () => new HttpResponse(null, { status: 404 }),
    ),
  );
  const view = draw(ADMIN);
  await view.findByRole("heading", { name: "Connection" });
  await settleReactWork();
  expect(row(view)).toBeNull();
  expect(view.queryByRole("switch", SWITCH)).toBeNull();
});
