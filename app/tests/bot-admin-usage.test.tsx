import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { BotActivity } from "@/components/bot-admin/bot-activity";
import { BotAdminHomeStats } from "@/components/bot-admin/home-stats";
import {
  getGetBotUsageMockHandler,
  getGetBotUsageResponseMock,
  getGetOrganizationBotUsageMockHandler,
} from "@/lib/api/generated/bot-admin-usage/bot-admin-usage.msw";
import { changeAgainst } from "@/lib/bot-usage/words";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * Bot Admin's usage, talking to the API as the spec serves it: the MSW handlers Orval generates
 * beside the client, answering with the spec's own examples. A Bot's Activity tab draws the
 * numbers in the prototype's words, each against the days before, with failed runs and the runs a
 * condition skipped beside the rest; the period menu reads again at `?days=`; Most active names the
 * people and never what they wrote; and empty, failed and refused reads each say so. Bot Admin
 * home's stats read the organization's numbers.
 */

const BOT = "deal-desk";
const requests: string[] = [];
/** Whether the server offers Bot Admin to this organization (`botAdmin` on getDeployment). */
let offered = true;
/** The billing state of the company's own license, or null where it has none to ask for. */
let billing: string | null = null;
const server = setupServer(
  getGetBotUsageMockHandler(),
  getGetOrganizationBotUsageMockHandler(),
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({
      edition: "team",
      api: ["v2"],
      botAdmin: offered,
      ...(billing === null ? {} : { licenceStatus: true }),
    }),
  ),
  http.get("*/api/v2/organizations/:organizationId/billing", () =>
    HttpResponse.json({
      status: billing,
      since: "2026-12-01T00:00:00.000Z",
      asOf: "2026-12-16T00:00:00.000Z",
      trialEndsAt: null,
      trialDaysLeft: null,
      locksAt: null,
      daysUntilLock: null,
      lockReason: null,
      canPay: false,
      billingUrl: null,
      connected: true,
      noticeDue: false,
    }),
  ),
  // The model catalogue and anything else around it: not this test's business.
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${url.pathname}${url.search}`);
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  setCurrentOrganization("default");
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  server.resetHandlers();
  requests.length = 0;
  offered = true;
  billing = null;
});
afterAll(async () => {
  setCurrentOrganization(undefined);
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function draw(node: ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
  );
}

/** A 403 as the spec's examples answer it: problem details, the sentence in `detail`. */
const problem = (code: string, detail: string, status = 403) =>
  HttpResponse.json(
    {
      type: "https://open.bot/errors/example",
      title: "Refused.",
      status,
      detail,
      code,
      category: "permission",
      retryable: false,
      requestId: "req_example",
    },
    { status, headers: { "Content-Type": "application/problem+json" } },
  );

/** A tile, found by its name, and the lines it says. */
async function tile(view: ReturnType<typeof draw>, name: string) {
  const group = await view.findByRole("group", { name });
  return {
    value: group.querySelector("[data-tile-value]")?.textContent,
    lines: [...group.querySelectorAll("[data-tile-note],[data-trend]")].map(
      (line) => line.textContent,
    ),
    trend: group.querySelector("[data-trend]")?.getAttribute("data-trend"),
    failed: group.querySelector('[data-tile-note="failed"]')?.textContent,
  };
}

const USAGE_PATH = `/api/v2/organizations/default/bots/${BOT}/usage`;

test("a Bot's Activity draws its numbers in the prototype's words, each against the days before", async () => {
  const view = draw(<BotActivity botId={BOT} days={7} />);

  expect(await tile(view, "Conversations")).toMatchObject({
    value: "42",
    lines: ["+20% vs the 7 days before"],
    trend: "up",
  });
  expect(await tile(view, "People using it")).toMatchObject({
    value: "9",
    lines: ["of 62 with access", "+29% vs the 7 days before"],
  });
  // Failures beside the runs, marked as failures, as Microsoft 365 and Glean show them.
  expect(await tile(view, "Runs")).toMatchObject({
    value: "118",
    failed: "3 failed",
  });
  expect(await tile(view, "Routine and trigger runs")).toMatchObject({
    value: "23",
    lines: ["4 skipped by their condition", "+10% vs the 7 days before"],
  });
  // Spend says it is an estimate, and names the model as the model picker does.
  expect(await tile(view, "Estimated spend")).toMatchObject({
    value: "$22.31",
    lines: ["Mostly Claude Sonnet 5.5", "+24% vs the 7 days before"],
  });

  // Conversations per day, as one picture with its sentence.
  // The date's space is the locale's own (a no-break space), so spaces are read as spaces.
  expect(
    view
      .getByRole("img", { name: /conversations over the last 7 days/ })
      .getAttribute("aria-label")
      ?.replace(/\s/g, " "),
  ).toBe("42 conversations over the last 7 days, busiest on Dec 15");

  // Most active: who, and how many conversations, most first. Never what they wrote.
  const most = view.getByRole("list", { name: "Most active" });
  const people = within(most).getAllByRole("listitem");
  expect(people.map((person) => person.textContent)).toEqual([
    "ALAda Lovelace14 conversations",
    "GHGrace Hopper9 conversations",
  ]);

  expect(requests).toContain(`GET ${USAGE_PATH}?days=7`);
});

test("the period menu reads the Bot's usage again at ?days=", async () => {
  // A server that answers for the days it was asked.
  server.use(
    getGetBotUsageMockHandler(({ request }) => ({
      ...getGetBotUsageResponseMock(),
      days: Number(new URL(request.url).searchParams.get("days")),
    })),
  );
  const user = userEvent.setup({ document });
  const view = draw(<BotActivity botId={BOT} />);
  expect((await tile(view, "Conversations")).lines).toEqual([
    "+20% vs the 30 days before",
  ]);
  expect(requests).toContain(`GET ${USAGE_PATH}?days=30`);

  await user.click(view.getByRole("button", { name: "Period: Last 30 days" }));
  await user.click(
    await view.findByRole("menuitemradio", { name: "Last 90 days" }),
  );

  await waitFor(() => expect(requests).toContain(`GET ${USAGE_PATH}?days=90`));
  expect(
    view.getByRole("button", { name: "Period: Last 90 days" }),
  ).toBeTruthy();
  await waitFor(async () =>
    expect((await tile(view, "Conversations")).lines).toEqual([
      "+20% vs the 90 days before",
    ]),
  );
});

test("a Bot nobody used says so, and draws no numbers", async () => {
  const none = { value: 0, previous: 0 };
  server.use(
    getGetBotUsageMockHandler({
      ...getGetBotUsageResponseMock(),
      conversations: none,
      people: { ...none, withAccess: 62 },
      runs: { ...none, failed: 0 },
      scheduledRuns: { ...none, skippedByCondition: 0 },
      spend: {
        estimatedUsd: 0,
        previousUsd: 0,
        mostlyModel: null,
        unpricedRequests: 0,
      },
      perDay: [],
      mostActive: [],
    }),
  );
  const view = draw(<BotActivity botId={BOT} days={7} />);
  expect(await view.findByText("No activity yet")).toBeTruthy();
  expect(view.queryAllByRole("group")).toEqual([]);
  expect(view.queryByRole("list", { name: "Most active" })).toBeNull();
});

// An organization's own or self-hosted models have no list price: their cost is their host's. A
// spend of only those is "Not priced", never $0.00, and has nothing to compare with the days before.
test("a Bot that ran only on models with no known price shows its spend as not priced, never $0.00", async () => {
  server.use(
    getGetBotUsageMockHandler({
      ...getGetBotUsageResponseMock(),
      spend: {
        estimatedUsd: 0,
        previousUsd: 4.2,
        mostlyModel: "house-model-x",
        unpricedRequests: 12,
      },
    }),
  );
  const view = draw(<BotActivity botId={BOT} days={7} />);
  expect(await tile(view, "Estimated spend")).toEqual({
    value: "Not priced",
    lines: [],
    trend: undefined,
    failed: undefined,
  });
  expect(view.container.textContent).toContain(
    "12 requests had no known price",
  );
  expect(view.container.textContent).not.toContain("$0.00");
});

test("a read that fails says so as a failure; a refusal says the server's sentence calmly", async () => {
  server.use(
    http.get("*/api/v2/organizations/:organizationId/bots/:botId/usage", () =>
      problem("INTERNAL", "Something broke.", 500),
    ),
  );
  const failed = draw(<BotActivity botId={BOT} days={7} />);
  expect(await failed.findByRole("alert")).toBeTruthy();
  expect(failed.queryAllByRole("group")).toEqual([]);
  cleanup();
  queryClient.clear();

  const sentence =
    "Only the Bot's owner, its Bot admins and your organization's admins can see how it's used.";
  server.use(
    http.get("*/api/v2/organizations/:organizationId/bots/:botId/usage", () =>
      problem("PERMISSION_DENIED", sentence),
    ),
  );
  const refused = draw(<BotActivity botId={BOT} days={7} />);
  const said = await refused.findByRole("status");
  expect(said.dataset.refused).toBe("PERMISSION_DENIED");
  expect(said.textContent).toBe(sentence);
  expect(refused.queryByRole("alert")).toBeNull();
  expect(refused.queryAllByRole("group")).toEqual([]);
});

test("where the server doesn't offer Bot Admin, nothing of it is drawn and its usage isn't asked", async () => {
  offered = false;
  const view = draw(
    <>
      <BotActivity botId={BOT} days={7} />
      <BotAdminHomeStats />
    </>,
  );
  await waitFor(() =>
    expect(requests).toContain("GET /api/v2/organizations/default/deployment"),
  );
  await settleReactWork();
  expect(view.container.innerHTML).toBe("");
  expect(requests.filter((request) => request.includes("usage"))).toEqual([]);
});

test("Bot Admin switched off while the tab is open leaves the page at once", async () => {
  server.use(
    http.get("*/api/v2/organizations/:organizationId/bots/:botId/usage", () => {
      // The server stopped offering it between the page's two reads.
      offered = false;
      return problem("BOT_ADMIN_OFF", "Bot Admin isn't available to you.");
    }),
  );
  const view = draw(<BotActivity botId={BOT} days={7} />);
  await waitFor(() => expect(requests).toContain(`GET ${USAGE_PATH}?days=7`));
  // Whether Bot Admin is offered is asked again, and the answer takes the tab away.
  await waitFor(() =>
    expect(
      requests.filter((request) => request.endsWith("/deployment")),
    ).toHaveLength(2),
  );
  await waitFor(() => expect(view.container.innerHTML).toBe(""));
});

test("Bot Admin home's stats read the organization's Bots together, against the 30 days before", async () => {
  const view = draw(<BotAdminHomeStats />);

  expect(await tile(view, "Bots")).toMatchObject({
    value: "12",
    lines: ["8 active"],
  });
  expect(await tile(view, "Conversations")).toMatchObject({
    value: "640",
    lines: ["+14% vs the 30 days before"],
  });
  expect(await tile(view, "Estimated spend")).toMatchObject({
    value: "$339.20",
    lines: ["Mostly Claude Sonnet 5.5", "+12% vs the 30 days before"],
  });
  expect(await tile(view, "People using bots")).toMatchObject({
    value: "41",
    lines: ["of 62 in the workspace", "+8% vs the 30 days before"],
  });
  expect(
    view.getByRole("region", { name: "Usage, last 30 days" }).textContent,
  ).toContain("12 requests had no known price");
  expect(requests).toContain(
    "GET /api/v2/organizations/default/bot-usage?days=30",
  );
});

// The estimate adds nothing for a request with no known price; the monthly plan's bill charges for it.
test.each([
  ["on the monthly plan", "paid", true],
  ["on a trial of it", "trial", true],
  ["on any other license", "none", false],
  ["where there is no license to ask about", null, false],
])(
  "%s, the spend's footnote says what the bill does with a request of no known price only where there is one",
  async (_where, status, billed) => {
    billing = status;
    const view = draw(<BotAdminHomeStats />);
    const usage = await view.findByRole("region", {
      name: "Usage, last 30 days",
    });
    await waitFor(() =>
      expect(usage.textContent).toContain("12 requests had no known price"),
    );
    expect(usage.textContent?.includes("Claude Opus list prices")).toBe(billed);
    expect(usage.textContent?.includes("so they add nothing")).toBe(!billed);
  },
);

test("a change against the days before reads the same from none, down and level", () => {
  expect(changeAgainst(5, 0, 7)).toEqual({
    words: "Up from none the 7 days before",
    trend: "up",
  });
  expect(changeAgainst(0, 0, 30)).toEqual({
    words: "Same as the 30 days before",
    trend: "same",
  });
  expect(changeAgainst(30, 40, 90)).toEqual({
    words: "-25% vs the 90 days before",
    trend: "down",
  });
});
