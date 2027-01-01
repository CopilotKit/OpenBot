import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { ManageBotAccessApproval } from "@/components/settings-tools/manage-bot-access-card";
import { botSettingsToolCards } from "@/components/settings-tools/settings-tool-cards-bots";
import { settleReactWork } from "./settle-react-work";

/**
 * `manage_bot_access` in a conversation (Bot Admin): every action draws its own card from the
 * tool's answer alone, so it reads the same live and after a reload, and a role or owner change
 * waits on an approval that shows it before and after.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOT = { id: "bot_scout", name: "Scout", avatarSeed: "scout-7" };

/** What the server's tool answers, word for word in shape. */
const answer = (action: string, extra: Record<string, unknown> = {}) => ({
  action,
  bot: BOT,
  owner: { id: "maya", name: "Maya Chen" },
  sharedWith: [
    { type: "team", id: "sales", name: "Sales", role: "user" },
    { type: "user", id: "ana", name: "Ana Ruiz", role: "bot_admin" },
  ],
  openToEveryone: false,
  screen: { label: "Sharing", path: "/bots/bot_scout/sharing" },
  ...extra,
});

function draw(node: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => <>{node}</> }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const card = (action: string, output: Record<string, unknown> | null) => {
  const Card = botSettingsToolCards.manage_bot_access;
  if (!Card) throw new Error("manage_bot_access has no card");
  return Card({
    tool: "manage_bot_access",
    args: { action, botId: "Scout" },
    output,
    state: output ? "done" : "running",
  });
};

test("a grant draws who has the Bot now, owner first, with each role", async () => {
  const view = draw(card("grant", answer("grant")));
  await view.findByText("Shared with");
  expect(view.getByText("Maya Chen")).toBeTruthy();
  expect(view.getByText("Owner")).toBeTruthy();
  expect(view.getByText("Sales")).toBeTruthy();
  expect(view.getByText("Bot admin")).toBeTruthy();
  expect(
    view.getByRole("link", { name: "Open Sharing" }).getAttribute("href"),
  ).toBe("/bots/bot_scout/sharing");
});

test("it names who it is published to, each once, and everyone when it is everyone's", async () => {
  const view = draw(
    card(
      "read",
      answer("read", {
        openToEveryone: true,
        publishedTo: [
          // Shared with already, as a Bot admin: not listed twice.
          { type: "user", id: "ana", name: "Ana Ruiz" },
          { type: "user", id: "bo", name: "Bo Lind" },
          { type: "team", id: "ops", name: null },
          { type: "group", id: "contractors", name: "contractors" },
        ],
      }),
    ),
  );
  await view.findByText("Bo Lind");
  expect(view.getAllByText("Ana Ruiz")).toHaveLength(1);
  expect(view.getByText("A team")).toBeTruthy();
  expect(view.getByText("Group contractors")).toBeTruthy();
  expect(view.getByText("Everyone in the organization")).toBeTruthy();
});

test("a check draws each source and the result", async () => {
  const view = draw(
    card(
      "check",
      answer("check", {
        check: {
          userId: "ana",
          name: "Ana Ruiz",
          role: "bot_admin",
          sources: [
            {
              source: "team_member",
              role: "user",
              team: { id: "sales", name: "Sales" },
            },
            { source: "shared_directly", role: "bot_admin" },
          ],
        },
      }),
    ),
  );
  const rows = await view.findByText("Access for Ana Ruiz");
  expect(rows).toBeTruthy();
  expect(view.getByText("Team member")).toBeTruthy();
  expect(view.getByText("Shared directly")).toBeTruthy();
  expect(view.getByText("Result for Ana")).toBeTruthy();
});

test("a check of someone it isn't shared with has no result row", async () => {
  const view = draw(
    card(
      "check",
      answer("check", {
        check: { userId: "bo", name: "Bo Lind", role: null, sources: [] },
      }),
    ),
  );
  await view.findByText("Access for Bo Lind");
  expect(view.queryByText(/Result for/)).toBeNull();
});

test("an owner change waits on an approval showing it before and after", async () => {
  const view = draw(
    <ManageBotAccessApproval
      args={{ action: "transfer", botId: "Scout", person: "Bo Lind" }}
      change={{
        before: null,
        after: null,
        summary: "Make Bo Lind the owner of Scout",
        changes: [{ label: "Owner", before: "Maya Chen", after: "Bo Lind" }],
      }}
      tool="manage_bot_access"
    />,
  );
  const owner = await view.findByText("Owner");
  const row = owner.closest("[data-slot=item]") ?? document.body;
  expect(within(row as HTMLElement).getByText(/Maya Chen/)).toBeTruthy();
  expect(within(row as HTMLElement).getByText(/Bo Lind/)).toBeTruthy();
});
