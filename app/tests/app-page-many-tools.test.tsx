import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PluginPage } from "@/components/manage/plugin-page";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import type { Bot } from "@/lib/api/generated/model";
import { deploymentKeys } from "@/lib/deployment/queries";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerAppsApi, type TodayServer } from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList, sentRequest } from "./bots-api";
import { connectionPage, MY_CONNECTIONS_PATH } from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/**
 * An app's page under Admin, for an app with more tools than a page holds: the two hundred actions
 * of a CRM, say, given to several Bots at once.
 *
 * FOUND IN THE PAGINATION AUDIT (2026-12-06): the page drew every one of an app's tools in one list,
 * with no search, and "Grant tools" with Select all wrote one request per tool per Bot, one after
 * another: two hundred tools for six Bots was twelve hundred requests in a row behind a button. The
 * tools now come fifty at a time from listAppTools with the server's search, and a bulk grant is one
 * write per Bot (batchUpdateBotGrants), a few at a time, saying which Bots it couldn't reach and why.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const APP = "acme-crm";
/** A hundred and thirty tools: the first sixty-five read, the rest change things. */
const TOOLS = Array.from({ length: 130 }, (_, index) => {
  const name = `crm_action_${String(index).padStart(3, "0")}`;
  return {
    name,
    ref: `${APP}/${name}`,
    description:
      index === 77 ? "Sends the weekly pipeline digest." : `Does ${name}.`,
    serverId: APP,
    inputSchema: {},
    effect: index < 65 ? "read" : "write",
    destructive: false,
    grantedTo: index === 0 ? ["bot-ada"] : [],
  };
});

const crm = {
  id: APP,
  title: "Acme CRM",
  vendor: "Acme",
  url: "https://crm.example/mcp",
  summary: "Accounts and deals.",
  docsUrl: "",
  provenance: "custom",
  hasCredential: true,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "me",
  dynamicClient: false,
  authScheme: null,
  tools: TOOLS,
  withdrawn: [],
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "any",
  ownerGrantsChosen: null,
} as TodayServer;

function bot(id: string, name: string): Bot {
  return {
    id,
    name,
    title: "",
    roleDescription: "",
    avatarSeed: id,
    visibility: "public",
    hidden: false,
    pinned: false,
    systemOwned: false,
    packageBotId: null,
    endpoint: null,
    hasAuth: false,
    hasCallbackToken: false,
    isolated: false,
    canManage: true,
    mine: true,
    withheld: false,
    assignedToMe: false,
    builtIn: false,
    runsOnOpenBotModel: false,
    keyFromOpenBot: false,
    isolationActive: false,
    isolationOffReason: null,
  };
}

const BOTS = [
  bot("bot-ada", "Ada"),
  bot("bot-ben", "Ben"),
  bot("bot-cy", "Cy"),
];

/** The Bots whose grant the server refuses, with its sentence. */
let refusing: Map<string, string>;
let sent: ReturnType<typeof sentRequest>[];
const originalFetch = global.fetch;

beforeEach(() => {
  sent = [];
  refusing = new Map();
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = sentRequest(input, init);
      sent.push(request);
      const path = request.path.split("?")[0] ?? "";
      const batch = path.match(/\/bots\/([^/]+)\/grants\/batch-update$/);
      if (request.method === "POST" && batch) {
        const botId = decodeURIComponent(batch[1] ?? "");
        const refusal = refusing.get(botId);
        if (refusal)
          return Response.json(
            {
              type: "https://open.bot/errors/permission-denied",
              title: "Permission denied.",
              status: 403,
              detail: refusal,
              code: "PERMISSION_DENIED",
              category: "permission",
              retryable: false,
              requestId: "req_test",
              traceId: "trace_test",
            },
            {
              status: 403,
              headers: { "content-type": "application/problem+json" },
            },
          );
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          add: string[];
        };
        return Response.json({ added: body.add, removed: [] });
      }
      if (request.method !== "GET") return new Response(null, { status: 204 });
      if (path === ME_PATH)
        return meResponse({
          user: {
            id: "user_me",
            name: "Dana Whitfield",
            email: "dana@example.com",
            role: "admin",
          },
        });
      if (path === MY_CONNECTIONS_PATH) return connectionPage([]);
      if (path === APP_ACCESS_REQUESTS_PATH)
        return appAccessRequestsResponse([]);
      return (
        answerBotsList(input, init, { visible: BOTS, hidden: [] }) ??
        answerAppsApi(input, init, {
          catalogue: [],
          servers: [crm],
          botsMayCallBack: true,
          redirectUri: null,
          composioConfigured: true,
          provider: "composio",
          authorizesPerAction: false,
        }) ??
        Response.json({ detail: "Not here." }, { status: 404 })
      );
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
});

afterEach(() => {
  global.fetch = originalFetch;
});

function draw() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <PluginPage pluginKey={APP} />,
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <BotListScopeProvider scope="organization">
        <RouterProvider router={router as never} />
      </BotListScopeProvider>
    </QueryClientProvider>,
  );
}

type View = ReturnType<typeof draw>;

/** How many tool rows the Tools list draws now. */
const toolRows = (view: View) => view.queryAllByText(/^CRM action \d{3}$/);

describe("an app with more tools than a page holds", () => {
  test("its page draws fifty at a time, says how many there are, and shows more on asking", async () => {
    const view = draw();
    await view.findByText("CRM action 000");
    expect(toolRows(view)).toHaveLength(50);
    expect(view.getByText("Showing 50 of 130")).toBeTruthy();
    // Read a page at a time from the server, never drawn whole from the app.
    expect(
      sent.some((request) =>
        request.path.startsWith(
          `/api/v2/organizations/default/apps/${APP}/tools`,
        ),
      ),
    ).toBe(true);

    fireEvent.click(view.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(toolRows(view)).toHaveLength(100));
    expect(view.getByText("Showing 100 of 130")).toBeTruthy();
    fireEvent.click(view.getByRole("button", { name: "Show more" }));
    await waitFor(() => expect(toolRows(view)).toHaveLength(130));
    // Every tool shown: nothing more to ask for.
    expect(view.queryByRole("button", { name: "Show more" })).toBeNull();
  });

  test("its search asks the server, so a tool past the first page is found", async () => {
    const view = draw();
    const user = userEvent.setup({ document });
    await view.findByText("CRM action 000");
    const search = view.getByRole("searchbox", { name: "Search tools" });
    await user.type(search, "weekly pipeline");
    await waitFor(() => expect(toolRows(view)).toHaveLength(1));
    expect(view.getByText("CRM action 077")).toBeTruthy();
    expect(sent.some((request) => request.path.includes("search=weekly"))).toBe(
      true,
    );

    await user.clear(search);
    await user.type(search, "nothing like this");
    expect(await view.findByText("No matches")).toBeTruthy();
  });
});

describe("granting every tool to several Bots", () => {
  async function chooseAll(view: View) {
    fireEvent.click(await view.findByRole("button", { name: "Grant tools…" }));
    const dialog = await view.findByRole("dialog");
    for (const id of ["bot-ada", "bot-ben", "bot-cy"])
      fireEvent.click(dialog.querySelector(`#grant-bot-${id}`) as HTMLElement);
    for (const select of within(dialog).getAllByRole("button", {
      name: "Select all",
    }))
      fireEvent.click(select);
    return dialog;
  }

  test("is one write per Bot with every tool in it, never one per tool", async () => {
    const view = draw();
    const dialog = await chooseAll(view);
    expect(
      // Under Admin, any person's copy of a Bot could be the one ticked, so each says whose it is.
      within(dialog).getByText(
        /^Grant 130 tools to Ada \(yours\), Ben \(yours\), Cy \(yours\)\./,
      ),
    ).toBeTruthy();
    fireEvent.click(within(dialog).getByRole("button", { name: "Grant" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());

    const writes = sent.filter((request) => request.method !== "GET");
    expect(writes).toHaveLength(3);
    expect(writes.map((request) => request.path.split("/")[6]).sort()).toEqual([
      "bot-ada",
      "bot-ben",
      "bot-cy",
    ]);
    for (const write of writes) {
      expect(write.path).toEndWith("/grants/batch-update");
      const body = write.body as { appId: string; add: string[] };
      expect(body.appId).toBe(APP);
      expect(body.add).toHaveLength(130);
    }
  });

  test("says which Bot it couldn't give them to and why, and Try again asks only for that one", async () => {
    refusing.set("bot-ben", "You can only give apps to Bots you own.");
    const view = draw();
    const dialog = await chooseAll(view);
    fireEvent.click(within(dialog).getByRole("button", { name: "Grant" }));

    const alert = await within(dialog).findByRole("alert");
    expect(alert.textContent).toContain(
      "Couldn't grant to 1 of the Bots you chose. The others have the tools.",
    );
    expect(alert.textContent).toContain(
      "Ben (yours): You can only give apps to Bots you own.",
    );
    // Every Bot was asked: the refused one stopped nobody.
    expect(sent.filter((request) => request.method === "POST")).toHaveLength(3);

    refusing.clear();
    sent.length = 0;
    fireEvent.click(within(dialog).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    const again = sent.filter((request) => request.method === "POST");
    expect(again).toHaveLength(1);
    expect(again[0]?.path).toContain("/bots/bot-ben/grants/batch-update");
  });
});
