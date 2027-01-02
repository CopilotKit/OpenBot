import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { NO_BREAK } from "@openbot/shared/time-text";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import {
  BotSpendLimitForm,
  BotSpendRow,
} from "@/components/bot-admin/bot-spend";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { PageRows } from "@/components/layout/page-parts";
import { getGetBotSpendLimitResponseMock } from "@/lib/api/generated/bot-admin-spend-limit/bot-admin-spend-limit.msw";
import type { BotSpendLimit } from "@/lib/api/generated/model";
import type { RefusedTurn } from "@/lib/channels/queries";
import { withRefusedTurns } from "@/lib/channels/refused-turns";
import { stoppedReason } from "@/lib/copilot/stopped-turn";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { approvalInboxResponse } from "./approvals-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { CALLS, type Call } from "./settings-tool-cards-bot-spend.calls";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's monthly spend limit, as a person meets it, against the API as the spec serves it:
 *
 * - the Overview's "Spend this month" row: the amount against the limit and a bar that turns amber
 *   past 85% (the server's `near`) and red at the limit, with a chevron only for an admin;
 * - the limit's form: an admin's Save sends the amount once, with an idempotency key, and the row
 *   follows; a limit under $1 is refused before anything is sent; anybody else reads it and is told
 *   who can change it; with Bot Admin off nothing is drawn and nothing is read;
 * - `manage_bot_spend_limit`'s cards: a read, a read at the limit, an admin's raise before and after,
 *   and a non-admin's raise refused in the server's words, the same after a reload;
 * - a turn refused at the limit, said in the server's words live and put back after a reload.
 */

const BOT = "deal-desk";
const PATH = `/api/v2/organizations/default/bots/${BOT}/spend-limit`;
const requests: {
  method: string;
  path: string;
  body?: unknown;
  key?: string;
}[] = [];
let offered = true;
let limit: BotSpendLimit;

const base = (): BotSpendLimit => ({
  ...getGetBotSpendLimitResponseMock(),
  botId: BOT,
  monthlyLimitUsd: 50,
  spentUsd: 44.2,
  unpricedRequests: 0,
  periodStart: "2026-12-01T00:00:00.000Z",
  resetsAt: "2027-01-01T00:00:00.000Z",
  warnAt: 0.85,
  state: "near",
  canChange: true,
  changed: null,
});

const server = setupServer(
  http.get(`*${PATH}`, () => HttpResponse.json(limit)),
  http.put(`*${PATH}`, async ({ request }) => {
    const body = (await request.json()) as { monthlyLimitUsd: number };
    limit = {
      ...limit,
      monthlyLimitUsd: body.monthlyLimitUsd,
      state: limit.spentUsd / body.monthlyLimitUsd >= 0.85 ? "near" : "under",
    };
    return HttpResponse.json(limit);
  }),
  http.delete(`*${PATH}`, () => {
    limit = { ...limit, monthlyLimitUsd: null, state: "none" };
    return HttpResponse.json(limit);
  }),
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({ edition: "team", api: ["v2"], botAdmin: offered }),
  ),
  http.all("*", ({ request }) => {
    const approvals = approvalInboxResponse(new URL(request.url).pathname, {
      requests: [],
    });
    return approvals ?? new HttpResponse(null, { status: 404 });
  }),
);
server.events.on("request:start", async ({ request }) => {
  const url = new URL(request.url);
  if (!url.pathname.endsWith("/spend-limit")) return;
  requests.push({
    method: request.method,
    path: url.pathname,
    ...(request.method === "PUT" ? { body: await request.clone().json() } : {}),
    key: request.headers.get("Idempotency-Key") ?? undefined,
  });
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  setCurrentOrganization("default");
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  requests.length = 0;
  offered = true;
  limit = base();
});
afterAll(async () => {
  setCurrentOrganization(undefined);
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);
limit = base();

function draw(node: ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
  );
}

const row = (view: ReturnType<typeof draw>) =>
  view.container.querySelector<HTMLElement>("[data-spend-row]");

test("an admin sees the amber bar past 85%, raises the limit, and the row follows", async () => {
  const view = draw(
    <>
      <PageRows>
        <BotSpendRow botId={BOT} render={<a href="/limit" />} />
      </PageRows>
      <BotSpendLimitForm botId={BOT} />
    </>,
  );
  const bar = await view.findByRole("progressbar", {
    name: "Spend this month",
  });
  expect(row(view)?.dataset.spendState).toBe("near");
  expect(bar.getAttribute("aria-valuetext")).toBe("$44.20 of $50.00");
  expect(
    bar.querySelector('[data-slot="progress-indicator"]')?.className,
  ).toContain("bg-warning");
  // An admin's row opens the limit's screen.
  expect(view.getByRole("link").getAttribute("href")).toBe("/limit");

  const field = view.getByLabelText("Monthly limit") as HTMLInputElement;
  expect(field.value).toBe("50");
  const user = userEvent.setup({ document });
  await user.clear(field);
  await user.type(field, "0.5");
  await user.click(view.getByRole("button", { name: "Save" }));
  expect(view.getByText("A limit is at least $1 a month.")).toBeTruthy();
  expect(requests.filter((one) => one.method === "PUT")).toHaveLength(0);

  await user.clear(field);
  await user.type(field, "$150");
  await user.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(row(view)?.dataset.spendState).toBe("under"));
  const puts = requests.filter((one) => one.method === "PUT");
  expect(puts).toHaveLength(1);
  expect(puts[0]?.body).toEqual({ monthlyLimitUsd: 150 });
  expect(puts[0]?.key).toBeTruthy();
  expect(view.getByRole("progressbar").getAttribute("aria-valuetext")).toBe(
    "$44.20 of $150.00",
  );

  await user.click(view.getByRole("button", { name: "Remove limit" }));
  await waitFor(() => expect(row(view)?.dataset.spendState).toBe("none"));
  expect(view.queryByRole("progressbar")).toBeNull();
});

test("at the limit the bar is red and says when the Bot can start again", async () => {
  limit = { ...base(), spentUsd: 51.07, state: "reached", canChange: false };
  const view = draw(
    <PageRows>
      <BotSpendRow botId={BOT} render={<a href="/limit" />} />
    </PageRows>,
  );
  const bar = await view.findByRole("progressbar");
  expect(
    bar.querySelector('[data-slot="progress-indicator"]')?.className,
  ).toContain("bg-destructive");
  expect(row(view)?.textContent).toContain(
    `It can't start anything new until January${NO_BREAK}1, unless an admin raises the limit.`,
  );
  // Somebody who can't change it reads it: no link, no chevron.
  expect(view.queryByRole("link")).toBeNull();
});

// An organization's own models have no list price and don't count toward the limit: a month of only
// those is "Not priced" against the limit, never "$0.00 of $50.00".
test("a month only on models with no known price reads as not priced, never $0.00", async () => {
  limit = { ...base(), spentUsd: 0, unpricedRequests: 7, state: "under" };
  const view = draw(
    <PageRows>
      <BotSpendRow botId={BOT} />
    </PageRows>,
  );
  const bar = await view.findByRole("progressbar");
  expect(bar.getAttribute("aria-valuetext")).toBe("Not priced · $50.00 limit");
  expect(row(view)?.textContent).toContain("Not priced · $50.00 limit");
  expect(row(view)?.textContent).not.toContain("$0.00");
});

test("somebody who isn't an admin reads the limit and is told who can change it", async () => {
  limit = { ...base(), canChange: false };
  const view = draw(<BotSpendLimitForm botId={BOT} />);
  await waitFor(() =>
    expect(view.container.querySelector("[data-spend-read-only]")).toBeTruthy(),
  );
  expect(view.queryByRole("textbox")).toBeNull();
  expect(view.queryByRole("button")).toBeNull();
});

test("with Bot Admin off nothing is drawn and the limit is never read", async () => {
  offered = false;
  const view = draw(
    <>
      <PageRows>
        <BotSpendRow botId={BOT} />
      </PageRows>
      <BotSpendLimitForm botId={BOT} />
    </>,
  );
  await settleReactWork();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(row(view)).toBeNull();
  expect(view.container.querySelector("form")).toBeNull();
  expect(requests).toHaveLength(0);
});

function messagesOf(calls: readonly Call[]): Message[] {
  return calls.flatMap((call): Message[] => [
    { id: `${call.id}-ask`, role: "user", content: call.ask },
    {
      id: `${call.id}-call`,
      role: "assistant",
      content: "",
      toolCalls: [
        {
          id: call.id,
          type: "function",
          function: {
            name: `mcp__openbot-settings__${call.tool}`,
            arguments: JSON.stringify(call.args),
          },
        },
      ],
    },
    {
      id: `${call.id}-result`,
      role: "tool" as const,
      toolCallId: call.id,
      content: call.result,
    },
  ]);
}

function transcript(calls: readonly Call[]) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({
      component: () => (
        <ChatTranscript
          busy={false}
          messages={messagesOf(calls)}
          restoring={false}
        />
      ),
    }),
  });
  return draw(
    <CopilotKitProvider>
      <RouterProvider router={router as never} />
    </CopilotKitProvider>,
  );
}

const cardsOf = (container: HTMLElement) => [
  ...container.querySelectorAll<HTMLElement>("[data-settings-card]"),
];

test("manage_bot_spend_limit's cards: near, reached, an admin's raise, and a refusal before any card", async () => {
  const view = transcript(CALLS);
  await waitFor(() => expect(cardsOf(view.container)).toHaveLength(4));
  const [near, reached, raised, refused] = cardsOf(view.container) as [
    HTMLElement,
    HTMLElement,
    HTMLElement,
    HTMLElement,
  ];
  expect(
    [near, reached, raised, refused].map((card) => card.dataset.state),
  ).toEqual(["done", "done", "done", "refused"]);

  const spendOf = (card: HTMLElement) =>
    card.querySelector<HTMLElement>("[data-bot-spend]")?.dataset.spendState;
  expect([spendOf(near), spendOf(reached), spendOf(raised)]).toEqual([
    "near",
    "reached",
    "under",
  ]);
  expect(
    within(near).getByRole("progressbar").getAttribute("aria-valuetext"),
  ).toBe("$44.20 of $50.00");
  expect(reached.textContent).toContain(`until January${NO_BREAK}1`);

  // The raise: the limit before and after, the rows the approval card showed.
  expect(raised.textContent).toContain("$50 a month");
  expect(raised.textContent).toContain("$150 a month");
  expect(
    within(raised)
      .getByRole("link", { name: /Open Bot Admin/i })
      .getAttribute("href"),
  ).toBe("/bot-admin/bots/bag_7f3c21d9");

  // Refused in the server's words, with no approval asked.
  expect(within(refused).getByRole("status").textContent).toBe(
    "Only your organization's admins can change a Bot's spend limit.",
  );
  expect(view.queryByRole("button", { name: /Allow/ })).toBeNull();
});

test("a card drawn again from history is the same card", async () => {
  const markup = (container: HTMLElement) =>
    cardsOf(container).map((card) =>
      card.outerHTML.replace(/_r_[0-9a-z]+_/g, "_r_"),
    );
  const first = transcript(CALLS);
  await waitFor(() => expect(cardsOf(first.container)).toHaveLength(4));
  await settleReactWork();
  const before = markup(first.container);
  cleanup();
  queryClient.clear();
  const again = transcript(CALLS);
  await waitFor(() => expect(cardsOf(again.container)).toHaveLength(4));
  await settleReactWork();
  expect(markup(again.container)).toEqual(before);
});

/** The refusal as the server sends it (the backend's spend admission). */
const REFUSAL = {
  type: "https://open.bot/errors/bot-spend-limit-reached",
  title: "This Bot has reached its monthly spend limit.",
  status: 429,
  detail:
    "This Bot has reached its monthly spend limit, so it can't start anything new until January 1. An admin in your organization can raise the limit.",
  code: "BOT_SPEND_LIMIT_REACHED",
  category: "rate_limit",
  retryable: false,
  resetsAt: "2027-01-01T00:00:00.000Z",
  requestId: "req_example",
};

test("a turn refused at the limit is said in the server's words, live and after a reload", () => {
  // Live: the runtime's client throws the problem as it came.
  expect(
    stoppedReason(
      new Error(`REST run request failed: ${JSON.stringify(REFUSAL)}`),
    ),
  ).toBe(REFUSAL.detail);
  expect(stoppedReason(new Error(`HTTP 429: ${JSON.stringify(REFUSAL)}`))).toBe(
    REFUSAL.detail,
  );
  // After a reload: the kept turn is put back, its notice under it.
  const turn = {
    id: "refused_1",
    threadId: "thread_1",
    agentId: BOT,
    initiator: "person",
    code: "BOT_SPEND_LIMIT_REACHED",
    detail: REFUSAL.detail,
    message: { id: "msg_2", text: "Draft the renewal email." },
    afterMessageId: "msg_1",
    afterMessageIds: ["msg_1"],
    createdAt: "2026-12-16T10:00:00.000Z",
  } as unknown as RefusedTurn;
  const drawn = withRefusedTurns(
    [{ id: "msg_1", role: "assistant", content: "Done." }],
    [turn],
  );
  expect(drawn.messages.map((message) => message.id)).toEqual([
    "msg_1",
    "msg_2",
  ]);
  expect(drawn.refusals.get("msg_2")).toBe(REFUSAL.detail);
});
