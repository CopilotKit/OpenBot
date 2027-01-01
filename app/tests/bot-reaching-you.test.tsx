import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ReachingYou } from "@/components/delivery/reaching-you";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import { answerBotsList } from "./bots-api";
import { CONVERSATIONS_PATH, conversationPage } from "./conversations-api";
import {
  CONFIRM_PHONE_PATH,
  DESTINATIONS_PATH,
  LINK_CHAT_PATH,
  notificationsResponse,
  VERIFY_PHONE_PATH,
} from "./notifications-api";
import { settleReactWork } from "./settle-react-work";

/** A Bot's Reaching you page: where this Bot's conversations continue outside OpenBot. */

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

const channel = (id: string, name: string, agentIds: string[]) => ({
  id,
  name,
  agentIds,
  active: true,
  summary: null,
  lastMessage: null,
  lastMessageAgentId: null,
  createdAt: "2026-10-09T10:00:00Z",
  pinned: false,
  lastReadAt: null,
});

const binding = (id: string, agentId: string, address: string) => ({
  id,
  transport: "slack" as const,
  channelId: `channel-${agentId}`,
  agentId,
  address,
  enabled: true,
});

const writes: { request: string; body: unknown }[] = [];
function serving(sms = false, bound = true) {
  writes.length = 0;
  const today = {
    bindings: [
      ...(bound ? [binding("b1", "expenses", "finance-bot-dm")] : []),
      binding("b2", "knowledge", "docs-bot-dm"),
    ],
    available: { slack: true, teams: false, sms, push: false },
  };
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? JSON.parse(init.body) : null;
    if (method !== "GET") writes.push({ request: `${method} ${url}`, body });
    if (method === "POST" && url === LINK_CHAT_PATH)
      return Response.json({
        platform: "slack",
        code: "abc",
        command: "link abc",
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
    if (method === "POST" && url === VERIFY_PHONE_PATH)
      return Response.json({
        verificationId: "challenge-1",
        expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      });
    const answered = notificationsResponse(method, url, today, body);
    if (answered) return answered;
    if (url.split("?")[0] === CONVERSATIONS_PATH) {
      return Response.json(
        conversationPage([
          channel("channel-expenses", "Finance desk", ["expenses"]),
          channel("channel-knowledge", "Docs desk", ["knowledge"]),
        ]),
      );
    }
    return (
      answerBotsList(input, init, {
        visible: [
          { id: "expenses", name: "Expenses" },
          { id: "knowledge", name: "Knowledge" },
        ],
      }) ?? Response.json({})
    );
  }) as unknown as typeof fetch;
}

function draw(redesign = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // The server offers the new design (getDeployment's `redesign`), or doesn't.
  client.setQueryData(redesignQueryOptions().queryKey, redesign);
  return render(
    <QueryClientProvider client={client}>
      <ReachingYou agentId="expenses" />
    </QueryClientProvider>,
  );
}

test("only this Bot's destinations are listed", async () => {
  serving();
  const view = draw();
  expect(await view.findByText(/^Slack/)).toBeTruthy();
  expect(view.getAllByRole("button", { name: "Disconnect" })).toHaveLength(1);
});

/** The link flow is a dialog: open it from its row, then choose the conversation it continues. */
async function openSlackLink(view: ReturnType<typeof draw>) {
  const user = userEvent.setup({ document });
  await view.findByRole("button", { name: "Disconnect" });
  await user.click(view.getByRole("button", { name: /^Link Slack/ }));
  return user;
}

async function chooseConversation(
  view: ReturnType<typeof draw>,
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) {
  await user.click(view.getByRole("combobox", { name: /^Conversation/ }));
  await user.click(await view.findByRole("option", { name }));
}

test("linking Slack needs only a conversation, and warns that it moves the account", async () => {
  serving();
  const view = draw();
  const user = await openSlackLink(view);
  expect(view.queryByRole("combobox", { name: /^Bot/ })).toBeNull();
  expect(view.getByText(/Linking it here moves it/)).toBeTruthy();
  await user.click(view.getByRole("combobox", { name: /^Conversation/ }));
  const options = (await view.findAllByRole("option")).map(
    (option) => option.textContent,
  );
  expect(options).toContain("Finance desk");
  expect(options).not.toContain("Docs desk");
  await user.click(view.getByRole("option", { name: "Finance desk" }));
  await user.click(view.getByRole("button", { name: "Link Slack" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      request: `POST ${LINK_CHAT_PATH}`,
      body: {
        platform: "slack",
        conversationId: "channel-expenses",
        botId: "expenses",
      },
    }),
  );
  expect(await view.findByText("link abc")).toBeTruthy();
});

test("closing the dialog keeps the link code, so reopening the row shows it again", async () => {
  serving();
  const view = draw();
  const user = await openSlackLink(view);
  await chooseConversation(view, user, "Finance desk");
  await user.click(view.getByRole("button", { name: "Link Slack" }));
  expect(await view.findByText("link abc")).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  // The row says a code is waiting, and opening it shows that code without asking for another.
  expect(view.getByText(/Your link code is ready to send/)).toBeTruthy();
  await user.click(view.getByRole("button", { name: /^Link Slack/ }));
  expect(await view.findByText("link abc")).toBeTruthy();
  // With the conversation it links, so "this conversation" still names one.
  expect(
    view.getByRole("combobox", { name: /^Conversation/ }).textContent,
  ).toContain("Finance desk");
  expect(
    writes.filter((write) => write.request === `POST ${LINK_CHAT_PATH}`),
  ).toHaveLength(1);
});

test("nothing can be linked until a conversation is chosen", async () => {
  serving();
  const view = draw();
  const user = await openSlackLink(view);
  expect(
    view.getByRole("button", { name: "Link Slack" }).hasAttribute("disabled"),
  ).toBe(true);
  await chooseConversation(view, user, "Finance desk");
  await waitFor(() =>
    expect(
      view.getByRole("button", { name: "Link Slack" }).hasAttribute("disabled"),
    ).toBe(false),
  );
});

test("a transport the deployment cannot reach says why instead of opening", async () => {
  serving();
  const view = draw();
  await view.findByRole("button", { name: "Disconnect" });
  expect(
    view.queryByRole("button", { name: /^Link Microsoft Teams/ }),
  ).toBeNull();
  // Said by the one rule (shared/feature-gates.ts): not available here, and nobody is sent to an admin.
  expect(
    await view.findByText(
      "Microsoft Teams isn't available on this OpenBot yet.",
    ),
  ).toBeTruthy();
});

test("a phone is verified for the chosen conversation, then asks for its code", async () => {
  serving(true);
  sessionStorage.clear();
  const view = draw();
  const user = userEvent.setup({ document });
  await view.findByRole("button", { name: "Disconnect" });
  await user.click(view.getByRole("button", { name: /^Connect a phone/ }));
  await chooseConversation(view, user, "Finance desk");
  await user.type(view.getByLabelText("Phone number"), "+15551234567");
  await user.click(
    view.getByRole("button", { name: "Send verification code" }),
  );
  await waitFor(() =>
    expect(writes).toContainEqual({
      request: `POST ${VERIFY_PHONE_PATH}`,
      body: {
        phone: "+15551234567",
        conversationId: "channel-expenses",
        botId: "expenses",
      },
    }),
  );
  await user.type(await view.findByLabelText("Verification code"), "123456");
  await user.click(view.getByRole("button", { name: "Confirm phone" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      request: `POST ${CONFIRM_PHONE_PATH}`,
      body: { verificationId: "challenge-1", code: "123456" },
    }),
  );
});

/*
 * The new design (Bot settings' Notifications). Found on the staging walk: the ways this OpenBot
 * doesn't offer were lines of grey text, and "No destinations connected" was a box of its own. The
 * design draws one row per way under Continue a conversation, each with a chevron, the state said
 * on the row, and no box.
 */
async function reachRows(view: ReturnType<typeof draw>) {
  const group = await view.findByRole("region", {
    name: "Continue a conversation",
  });
  const rows = within(group);
  await rows.findByRole("button", { name: /^Slack/ });
  return rows;
}

test("in the new design each way is a row, the connected one saying where it goes, and there is no empty box", async () => {
  serving();
  const view = draw(true);
  const rows = await reachRows(view);
  const slack = rows.getByRole("button", { name: /^Slack/ });
  // The conversation it continues, under its title.
  await waitFor(() => expect(slack.textContent).toContain("Finance desk"));
  // Microsoft Teams and SMS aren't offered here: still rows, saying so, that can't be pressed.
  for (const way of [/^Microsoft Teams/, /^SMS/]) {
    const row = rows.getByRole("button", { name: way });
    expect(row.hasAttribute("disabled")).toBe(true);
    expect(row.textContent).toMatch(/isn't available|aren't available/);
  }
  expect(view.container.querySelector('[data-slot="empty"]')).toBeNull();
  expect(view.queryByRole("heading", { name: "Connected destinations" })).toBe(
    null,
  );
});

test("in the new design a way not connected opens what connects it", async () => {
  serving(true, false);
  const view = draw(true);
  const rows = await reachRows(view);
  const user = userEvent.setup({ document });
  const slack = rows.getByRole("button", { name: /^Slack/ });
  expect(slack.textContent).toContain("Connect a conversation");
  await user.click(slack);
  expect(await view.findByRole("dialog", { name: "Link Slack" })).toBeTruthy();
  await user.keyboard("{Escape}");
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  await user.click(rows.getByRole("button", { name: /^SMS/ }));
  expect(
    await view.findByRole("dialog", { name: "Connect a phone" }),
  ).toBeTruthy();
  // Still no box for "none connected": the rows say it.
  expect(view.container.querySelector('[data-slot="empty"]')).toBeNull();
});

test("in the new design a connected way's row asks before disconnecting it", async () => {
  serving();
  const view = draw(true);
  const rows = await reachRows(view);
  const user = userEvent.setup({ document });
  await user.click(rows.getByRole("button", { name: /^Slack/ }));
  const ask = await view.findByRole("dialog", { name: "Disconnect Slack?" });
  await user.click(within(ask).getByRole("button", { name: "Disconnect" }));
  await waitFor(() =>
    expect(writes).toContainEqual({
      request: `DELETE ${DESTINATIONS_PATH}/b1`,
      body: null,
    }),
  );
});
