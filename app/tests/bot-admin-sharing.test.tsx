import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { SharingSections } from "@/components/bot-profile/sharing";
import type { AgentProfile } from "@/lib/agents/queries";
import type { BotAccess, BotAccessCheck } from "@/lib/api/generated/model";
import { meResponse } from "./accounts-api";
import {
  botAccessCheckOf,
  botAccessCheckPath,
  botAccessGrantPath,
  botAccessOf,
  botAccessPath,
  botOwnerPath,
  viewerAccessOf,
} from "./bot-access-api";
import { answerTeamBots, type SentRequest, sentRequest } from "./bots-api";
import { settleReactWork } from "./settle-react-work";
import { answerTeamsApi } from "./team-grants-api";

/**
 * Bot Admin on a Bot's Sharing tab: who it is shared with, as User or Bot admin, its owner locked,
 * changing a role, taking access away, giving it a new owner, and checking one person's access. Each
 * control is offered only where the server's viewerAccess says so, and none of it appears where the
 * server sends no viewerAccess (Bot Admin off), so that page is as it was.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: false,
  keyFromOpenBot: false,
  id: "expenses",
  name: "Expenses",
  title: "Finance",
  roleDescription: "Receipts.",
  avatarSeed: "e",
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

const MEMBERS_PATH = "/api/v2/organizations/default/members";
const MEMBERS = [
  { id: "ana", email: "a@example.test", name: "Ana Ruiz" },
  { id: "bo", email: "bo@example.test", name: "Bo Lind" },
  { id: "maya", email: "maya@example.test", name: "Maya Chen" },
].map((one) => ({
  ...one,
  image: null,
  role: "member" as const,
  joinedAt: "2026-11-01T09:00:00.000Z",
  removable: true,
  assignableRoles: [],
}));

const writes: SentRequest[] = [];

function serving(
  access: BotAccess,
  checks: Record<string, BotAccessCheck> = {},
) {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const path = sent.path.split("?")[0];
    if (sent.method === "GET" && path.endsWith("/deployment"))
      return Response.json({ generativeUi: false, botAdmin: true });
    if (sent.method !== "GET") {
      writes.push(sent);
      return Response.json(access);
    }
    if (path === botAccessPath(access.botId)) return Response.json(access);
    if (path === botAccessCheckPath(access.botId)) {
      const userId =
        new URL(sent.path, "http://openbot.invalid").searchParams.get(
          "userId",
        ) ?? "";
      return Response.json(
        checks[userId] ?? botAccessCheckOf(userId, { role: null, sources: [] }),
      );
    }
    const listed = answerTeamBots(input, init, []);
    if (listed) return listed;
    const teams = answerTeamsApi(input, init, []);
    if (teams) return teams;
    if (path === MEMBERS_PATH) {
      const typed = (
        new URL(sent.path, "http://openbot.invalid").searchParams.get(
          "search",
        ) ?? ""
      ).toLowerCase();
      return Response.json({
        members: MEMBERS.filter((one) => one.email.includes(typed)),
        nextCursor: null,
      });
    }
    if (sent.path.includes("/shared-use"))
      return Response.json({ apps: [], requests: [] });
    return meResponse({
      user: {
        id: "maya",
        role: "user",
        email: "maya@example.test",
        name: "Maya Chen",
      },
    });
  }) as unknown as typeof fetch;
}

function draw(agent: AgentProfile) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => <SharingSections agent={agent} />,
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("outside Bot Admin the Sharing page shows no Shared with and asks for no access", async () => {
  serving(botAccessOf("expenses"));
  const view = draw(BOT);
  await view.findByRole("button", { name: /Audience/ });
  expect(view.queryByRole("button", { name: /Remove access/ })).toBeNull();
  expect(
    view.queryByRole("combobox", { name: "Add people or teams" }),
  ).toBeNull();
});

test("the owner sees who it is shared with, changes a role and takes access away", async () => {
  serving(botAccessOf("expenses"));
  const view = draw({ ...BOT, viewerAccess: viewerAccessOf("owner") });
  const user = userEvent.setup({ document });
  // The owner's row is locked: no role to change and no way to take it away.
  await view.findByRole("button", { name: "Remove access for Ana Ruiz" });
  expect(view.queryByRole("combobox", { name: /Role for Maya/ })).toBeNull();
  expect(
    view.queryByRole("button", { name: /Remove access for Maya/ }),
  ).toBeNull();
  expect(view.getByText("1 team, 1 person")).toBeTruthy();

  await user.click(view.getByRole("combobox", { name: "Role for Sales" }));
  await user.click(await view.findByRole("option", { name: "Bot admin" }));
  await waitFor(() =>
    expect(writes.at(-1)).toEqual({
      path: botAccessGrantPath("expenses", "team", "sales"),
      method: "PUT",
      key: expect.stringMatching(/^[0-9a-f]{32}$/),
      body: { role: "bot_admin" },
    }),
  );

  await user.click(
    view.getByRole("button", { name: "Remove access for Ana Ruiz" }),
  );
  await waitFor(() =>
    expect(writes.at(-1)).toMatchObject({
      path: botAccessGrantPath("expenses", "user", "ana"),
      method: "DELETE",
    }),
  );
});

test("sharing with a person sends them with the role chosen", async () => {
  serving(botAccessOf("expenses", { grants: [] }));
  const view = draw({ ...BOT, viewerAccess: viewerAccessOf("bot_admin") });
  const user = userEvent.setup({ document });
  expect(await view.findByText("Only the owner")).toBeTruthy();
  await user.click(view.getByRole("combobox", { name: "Share as" }));
  await user.click(await view.findByRole("option", { name: "Bot admin" }));
  await user.type(
    view.getByRole("combobox", { name: "Add people or teams" }),
    "bo@",
  );
  await user.click(await view.findByRole("option", { name: /^Bo Lind,/ }));
  await waitFor(() =>
    expect(writes.at(-1)).toMatchObject({
      path: botAccessGrantPath("expenses", "user", "bo"),
      method: "PUT",
      body: { role: "bot_admin" },
    }),
  );
});

test("a User reads who it is shared with and changes nothing", async () => {
  serving(botAccessOf("expenses"));
  const view = draw({
    ...BOT,
    mine: false,
    canManage: false,
    viewerAccess: viewerAccessOf("user"),
  });
  await view.findByText("Ana Ruiz");
  expect(
    view.queryByRole("combobox", { name: "Add people or teams" }),
  ).toBeNull();
  expect(view.queryByRole("combobox", { name: /Role for/ })).toBeNull();
  expect(view.queryByRole("button", { name: /Remove access/ })).toBeNull();
  expect(view.queryByRole("button", { name: "Change owner" })).toBeNull();
  // Checking someone's access is for whoever manages it.
  expect(view.queryByText("Check someone's access")).toBeNull();
});

test("the owner gives the Bot to someone else", async () => {
  serving(botAccessOf("expenses"));
  const view = draw({ ...BOT, viewerAccess: viewerAccessOf("owner") });
  const user = userEvent.setup({ document });
  await user.click(await view.findByRole("button", { name: "Change owner" }));
  await user.type(
    view.getByRole("combobox", { name: "New owner's name or email" }),
    "bo@",
  );
  await user.click(await view.findByRole("option", { name: /^Bo Lind,/ }));
  await user.click(view.getByRole("button", { name: "Make owner" }));
  await waitFor(() =>
    expect(writes.at(-1)).toMatchObject({
      path: botOwnerPath("expenses"),
      method: "PUT",
      body: { userId: "bo" },
    }),
  );
});

test("a Bot admin can't give the Bot away", async () => {
  serving(botAccessOf("expenses"));
  const view = draw({ ...BOT, viewerAccess: viewerAccessOf("bot_admin") });
  await view.findByRole("button", { name: "Remove access for Ana Ruiz" });
  expect(view.queryByRole("button", { name: "Change owner" })).toBeNull();
});

test("checking someone's access lists each source and the most permissive result", async () => {
  serving(botAccessOf("expenses"), { ana: botAccessCheckOf("ana") });
  const view = draw({ ...BOT, viewerAccess: viewerAccessOf("owner") });
  const user = userEvent.setup({ document });
  await user.type(
    await view.findByRole("combobox", { name: "Name or email" }),
    "a@",
  );
  await user.click(await view.findByRole("option", { name: /^Ana Ruiz,/ }));
  const rows = await view.findByLabelText("Access for Ana Ruiz");
  expect(within(rows).getByText("Team member")).toBeTruthy();
  expect(within(rows).getByText("Shared directly")).toBeTruthy();
  expect(within(rows).getByText("Result for Ana")).toBeTruthy();
});

test("checking someone it isn't shared with says so", async () => {
  serving(botAccessOf("expenses"));
  const view = draw({ ...BOT, viewerAccess: viewerAccessOf("owner") });
  const user = userEvent.setup({ document });
  await user.type(
    await view.findByRole("combobox", { name: "Name or email" }),
    "bo@",
  );
  await user.click(await view.findByRole("option", { name: /^Bo Lind,/ }));
  const rows = await view.findByLabelText("Access for Bo Lind");
  expect(within(rows).queryByText(/Result for/)).toBeNull();
});
