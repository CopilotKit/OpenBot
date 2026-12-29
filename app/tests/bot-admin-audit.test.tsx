import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ReactNode } from "react";
import { BotActivity } from "@/components/bot-admin/bot-activity";
import {
  getExportBotComplianceMockHandler,
  getGetBotRunTraceMockHandler,
  getListBotAuditLogResponseMock,
} from "@/lib/api/generated/bot-admin-audit/bot-admin-audit.msw";
import { getGetBotUsageMockHandler } from "@/lib/api/generated/bot-admin-usage/bot-admin-usage.msw";
import type { AuthenticatedUser } from "@/lib/auth/queries";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot's Audit log and traces on its Activity tab, talking to the API as the spec serves it (the
 * MSW handlers Orval generates beside the client, answering with the spec's own examples). For the
 * organization's admins only: the prototype's "Only visible to super admins", five entries then
 * Show all, filtered to conversations or changes, each in the prototype's words; View trace opens a
 * run step by step with its content hidden, and exports it as JSON, OpenTelemetry or a readable
 * transcript; the compliance file downloads. Anybody else, and anywhere Bot Admin is off, gets no
 * section and no read.
 */

const BOT = "deal-desk";
const requests: string[] = [];
let offered = true;
const PAGE = getListBotAuditLogResponseMock();
const REST = {
  ...PAGE,
  entries: [
    {
      id: "conv_run_77aa",
      kind: "conversation",
      eventType: "bot_conversation.replied",
      at: "2026-12-15T09:02:00.000Z",
      actor: { type: "person", id: "user_ada", name: "Ada Lovelace" },
      runId: "run_77aa",
      conversation: {
        threadId: "thread_77",
        shared: true,
        ownerName: "Maya Chen",
      },
      details: {},
    },
  ],
  nextCursor: null,
};

const server = setupServer(
  getGetBotUsageMockHandler(),
  http.get(
    "*/api/v2/organizations/:organizationId/bots/:botId/audit-log",
    ({ request }) => {
      const url = new URL(request.url);
      const kind = url.searchParams.get("kind");
      if (url.searchParams.get("cursor")) return HttpResponse.json(REST);
      if (kind === "changes")
        return HttpResponse.json({
          ...PAGE,
          entries: PAGE.entries.filter((entry) => entry.kind === "change"),
          nextCursor: null,
          total: 1,
        });
      return HttpResponse.json(PAGE);
    },
  ),
  getGetBotRunTraceMockHandler(),
  http.get(
    "*/api/v2/organizations/:organizationId/bots/:botId/runs/:runId/timeline/export",
    ({ request }) => {
      const format = new URL(request.url).searchParams.get("format");
      if (format === "transcript")
        return new HttpResponse(
          "Agent trace: Deal Desk\nWhat people and the Bot wrote isn't in this file.\n",
          {
            headers: {
              "Content-Type": "text/plain; charset=utf-8",
              "Content-Disposition":
                'attachment; filename="trace-run_8f2c.txt"',
            },
          },
        );
      return HttpResponse.json(
        { resourceSpans: [] },
        {
          headers: {
            "Content-Disposition": `attachment; filename="trace-run_8f2c.${format === "opentelemetry" ? "otlp.json" : "json"}"`,
          },
        },
      );
    },
  ),
  getExportBotComplianceMockHandler(),
  http.get("*/api/v2/organizations/:organizationId/deployment", () =>
    HttpResponse.json({ edition: "team", api: ["v2"], botAdmin: offered }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
server.events.on("request:start", ({ request }) => {
  const url = new URL(request.url);
  requests.push(`${request.method} ${url.pathname}${url.search}`);
});

/** Files the page handed the person: their name and what they hold. */
const saved: { name: string; blob: Blob }[] = [];
const blobs = new Map<string, Blob>();
const realCreate = URL.createObjectURL;
const keepDownload = (event: MouseEvent) => {
  const link =
    event.target instanceof Element ? event.target.closest("a") : null;
  if (!(link instanceof HTMLAnchorElement) || !link.download) return;
  event.preventDefault();
  const blob = blobs.get(link.href);
  if (blob) saved.push({ name: link.download, blob });
};

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  setCurrentOrganization("default");
  URL.createObjectURL = (object: Blob | MediaSource) => {
    const address = `blob:http://openbot.invalid/${blobs.size + 1}`;
    if (object instanceof Blob) blobs.set(address, object);
    return address;
  };
  document.addEventListener("click", keepDownload, true);
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  server.resetHandlers();
  requests.length = 0;
  saved.length = 0;
  offered = true;
});
afterAll(async () => {
  document.removeEventListener("click", keepDownload, true);
  URL.createObjectURL = realCreate;
  setCurrentOrganization(undefined);
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function as(role: "admin" | "member") {
  queryClient.setQueryData(currentUserQueryOptions().queryKey, {
    id: `person-${role}`,
    email: `${role}@example.com`,
    name: role === "admin" ? "Maya Chen" : "Omar Haddad",
    role,
    onboarding: null,
  } as unknown as AuthenticatedUser);
}

function draw(node: ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>{node}</QueryClientProvider>,
  );
}

const LOG = `/api/v2/organizations/default/bots/${BOT}/audit-log`;
/** Each row's sentence: who, then what they did. */
const rowsOf = (list: HTMLElement) =>
  within(list)
    .getAllByRole("listitem")
    .map((item) =>
      item
        .querySelector('[data-slot="item-title"]')
        ?.textContent?.replace(/\s+/g, " ")
        .trim(),
    );

test("an admin sees the Audit log: only for super admins, in the prototype's words, then Show all", async () => {
  as("admin");
  const view = draw(<BotActivity botId={BOT} days={7} />);
  const list = await view.findByRole("list", { name: "Audit log" });
  expect(view.getByText("Only visible to super admins")).toBeTruthy();
  const first = rowsOf(list);
  expect(first[0]).toStartWith("Omar Haddad started a conversation");
  expect(first[1]).toStartWith(
    "Maya Chen changed RevOps from User to Bot admin",
  );
  // A conversation opens its trace; a change has none.
  expect(
    within(list).getAllByRole("button", { name: /View trace/ }),
  ).toHaveLength(1);
  expect(requests).toContain(`GET ${LOG}?kind=all&limit=5`);
  expect(
    view.getByText(
      /Conversations from the last 90 days\. Changes are kept 365 days\./,
    ),
  ).toBeTruthy();

  await userEvent.click(view.getByRole("button", { name: "Show all 9" }));
  await waitFor(() => expect(rowsOf(list)).toHaveLength(3));
  expect(rowsOf(list)[2]).toStartWith(
    "Ada Lovelace replied in Maya Chen’s conversation",
  );
  expect(
    requests.some((line) =>
      line.startsWith(`GET ${LOG}?kind=all&limit=50&cursor=`),
    ),
  ).toBe(true);
  expect(view.queryByRole("button", { name: /Show all/ })).toBeNull();
});

test("the filters keep to their kind, and say which is on", async () => {
  as("admin");
  const view = draw(<BotActivity botId={BOT} days={7} />);
  const filters = await view.findByRole("radiogroup", {
    name: "Filter audit log",
  });
  const changes = within(filters).getByRole("radio", { name: "Changes" });
  expect(
    within(filters)
      .getByRole("radio", { name: "All" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  await userEvent.click(changes);
  await waitFor(() =>
    expect(changes.getAttribute("aria-checked")).toBe("true"),
  );
  const list = await view.findByRole("list", { name: "Audit log" });
  await waitFor(() => expect(rowsOf(list)).toHaveLength(1));
  expect(requests).toContain(`GET ${LOG}?kind=changes&limit=5`);
});

test("View trace opens the run step by step, content hidden, and exports it in each format", async () => {
  as("admin");
  const view = draw(<BotActivity botId={BOT} days={7} />);
  await userEvent.click(
    await view.findByRole("button", { name: /View trace: Omar Haddad/ }),
  );
  const trace = await view.findByRole("region", { name: "Agent trace" });
  const steps = await within(trace).findByRole("list", { name: "Steps" });
  expect(
    within(steps)
      .getAllByRole("listitem")
      .map((step) => step.getAttribute("data-step")),
  ).toEqual(["message", "model"]);
  expect(
    within(trace)
      .getAllByRole("listitem")
      .map((chip) => chip.textContent)
      .slice(0, 3),
  ).toEqual(["7.6 s", "6,658 tokens", "$0.04"]);

  // A step opens to its input and output: models, tokens and timings, and "hidden" for content.
  const model = within(steps).getAllByRole("button")[1] as HTMLElement;
  expect(model.getAttribute("aria-expanded")).toBe("false");
  await userEvent.click(model);
  expect(model.getAttribute("aria-expanded")).toBe("true");
  const input =
    trace.querySelector('[data-payload="input"]')?.textContent ?? "";
  expect(input).toContain('"prompt": "hidden"');
  expect(input).toContain('"inputTokens": 1840');

  for (const [label, format, name] of [
    ["Readable transcript", "transcript", "trace-run_8f2c.txt"],
    ["JSON", "json", "trace-run_8f2c.json"],
    ["OpenTelemetry", "opentelemetry", "trace-run_8f2c.otlp.json"],
  ] as const) {
    await userEvent.click(
      within(trace).getByRole("button", { name: "Export" }),
    );
    await userEvent.click(
      await view.findByRole("menuitem", { name: new RegExp(`^${label}`) }),
    );
    await waitFor(() => expect(saved.at(-1)?.name).toBe(name));
    expect(requests).toContain(
      `GET /api/v2/organizations/default/bots/${BOT}/runs/run_8f2c/timeline/export?format=${format}`,
    );
  }
  expect(await saved[0]?.blob.text()).toContain(
    "What people and the Bot wrote isn't in this file.",
  );

  await userEvent.click(
    within(trace).getByRole("button", { name: "Audit log" }),
  );
  expect(await view.findByRole("list", { name: "Audit log" })).toBeTruthy();
});

test("Export hands the admin the compliance file", async () => {
  as("admin");
  const view = draw(<BotActivity botId={BOT} days={7} />);
  await view.findByRole("list", { name: "Audit log" });
  await userEvent.click(view.getByRole("button", { name: "Export" }));
  await userEvent.click(
    await view.findByRole("menuitem", { name: /^Compliance file/ }),
  );
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(requests).toContain(
    `GET /api/v2/organizations/default/bots/${BOT}/compliance-export`,
  );
  const file = JSON.parse(await (saved[0]?.blob.text() ?? "{}"));
  expect(file.kind).toBe("openbot.bot_compliance_export");
  expect(file.personalLearned[0].items[0].kind).toBe("memory");
});

test("a member, the Bot's owner or a Bot admin among them, gets no Audit log and no read", async () => {
  as("member");
  const view = draw(<BotActivity botId={BOT} days={7} />);
  await view.findByRole("group", { name: "Conversations" });
  await settleReactWork();
  expect(view.queryByText("Audit log")).toBeNull();
  expect(requests.some((line) => line.includes("/audit-log"))).toBe(false);
});

test("where Bot Admin is off, nothing is drawn and nothing is read", async () => {
  offered = false;
  as("admin");
  const view = draw(<BotActivity botId={BOT} days={7} />);
  await waitFor(() =>
    expect(requests.some((line) => line.endsWith("/deployment"))).toBe(true),
  );
  await settleReactWork();
  expect(view.container.textContent).toBe("");
  expect(requests.some((line) => line.includes("/audit-log"))).toBe(false);
});
