import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  isRedirect,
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
import type { ReactNode } from "react";
import { openBotSettings } from "@/components/bot-settings/bot-settings-panel";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import {
  SidePanelHost,
  SidePanelProvider,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
import { BotUsageCard } from "@/components/settings-tools/bot-usage-card";
import { botUsageResultOf } from "@/components/settings-tools/bot-usage-tool-results";
import type { AgentProfile } from "@/lib/agents/queries";
import {
  getExportBotComplianceResponseMock,
  getGetBotRunTraceResponseMock,
  getListBotAuditLogResponseMock,
} from "@/lib/api/generated/bot-admin-audit/bot-admin-audit.msw";
import { getGetBotUsageResponseMock } from "@/lib/api/generated/bot-admin-usage/bot-admin-usage.msw";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as ActivityRoute } from "@/routes/_authed/_app/bot-admin.$botId.activity";
import {
  BOTS_PATH,
  botOperationPath,
  botPath,
  botResponse,
  lifecycleOf,
  lifecycleResponse,
  sentRequest,
  TEAM_BOTS_PATH,
} from "./bots-api";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { panelViewsLoaded } from "./panel-views";
import { real } from "./real-route-ids";
import { settleReactWork } from "./settle-react-work";

/**
 * Bot Admin's Activity tab in the new design: Changes and Usage on the Bot's Activity page in Bot
 * settings, through the real side panel and the real API calls, answered with the spec's own
 * examples (the bodies Orval generates beside the client).
 *
 * Every control today's tab has, kept: the audit log's filter, rows, Show all, View trace (a page of
 * the panel, with its steps and three exports) and the compliance file; the usage period, its
 * numbers against the days before, the per-day chart and Most active. Who sees each is today's rule:
 * Changes for whoever may read the log (`seesAudit`), Usage for the owner, the Bot's admins and the
 * organization's admins (`seesActivity`), both only where Bot Admin is offered, which the server
 * never says in the personal edition. Bot Admin's Activity address opens the same page.
 */

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
  setCurrentOrganization("default");
  URL.createObjectURL = (object: Blob | MediaSource) => {
    const address = `blob:http://localhost/${blobs.size + 1}`;
    if (object instanceof Blob) blobs.set(address, object);
    return address;
  };
  document.addEventListener("click", keepDownload, true);
});

const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  saved.length = 0;
});

afterAll(async () => {
  document.removeEventListener("click", keepDownload, true);
  setCurrentOrganization(undefined);
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** Files the page handed the person: their name and what they hold. */
const saved: { name: string; blob: Blob }[] = [];
const blobs = new Map<string, Blob>();
const keepDownload = (event: MouseEvent) => {
  const link =
    event.target instanceof Element ? event.target.closest("a") : null;
  if (!(link instanceof HTMLAnchorElement) || !link.download) return;
  event.preventDefault();
  const blob = blobs.get(link.href);
  if (blob) saved.push({ name: link.download, blob });
};

const ORG = "/api/v2/organizations/default";

const BOT: AgentProfile = {
  assignedToMe: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  id: "deal-desk",
  name: "Deal Desk",
  title: "",
  roleDescription: "Pricing and discounts",
  instructions: "",
  avatarSeed: "d",
  visibility: "private",
  endpoint: null,
  builtIn: false,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  systemOwned: false,
  canManage: true,
  mine: false,
};

/** What the server says this person may do with the Bot (`viewerAccess`), as getBot answers it. */
function viewing(
  role: "owner" | "bot_admin" | "user" | null,
  canSeeAudit: boolean,
): AgentProfile["viewerAccess"] {
  return {
    role,
    canEdit: role === "owner" || role === "bot_admin" || canSeeAudit,
    canDelete: role === "owner",
    canShare: role !== "user",
    canManageAccess: role !== "user",
    canTransferOwnership: role === "owner",
    canSeeAudit,
  };
}

/** An organization admin who doesn't own the Bot: the one the server lets read its log. */
const ADMIN_VIEW = { ...BOT, viewerAccess: viewing(null, true) };

/**
 * The server, for one Bot, as the spec serves it: every read is kept, to see what was asked. The
 * audit log answers by kind and pages after the first five; usage echoes the period asked for.
 */
function serving(
  bot: AgentProfile,
  {
    botAdmin = true,
    role = "admin",
    reads = [],
  }: {
    botAdmin?: boolean;
    role?: "admin" | "member";
    reads?: string[];
  } = {},
) {
  const page = getListBotAuditLogResponseMock();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    const [path, query = ""] = sent.path.split("?");
    const search = new URLSearchParams(query);
    if (sent.method === "GET") reads.push(sent.path);
    if (path === `${ORG}/deployment`)
      return Response.json({
        generativeUi: true,
        selfHostBanner: false,
        localEvaluation: false,
        edition: "team",
        partialBotChanges: true,
        redesign: true,
        listFilters: true,
        botAdmin,
      });
    if (path === `${ORG}/people/me`)
      return Response.json({
        person: {
          id: "maya",
          email: "maya@example.com",
          name: "Maya Chen",
          needsName: false,
          image: null,
          role,
          onboarding: null,
        },
        openbotVersion: "main-20261231-1",
      });
    if (path === `${botPath(bot.id)}/audit-log`) {
      if (role !== "admin" || !botAdmin)
        return Response.json(
          { status: 403, code: "PERMISSION_DENIED", title: "Forbidden" },
          { status: 403 },
        );
      const kind = search.get("kind");
      if (search.get("cursor"))
        return Response.json({ ...page, nextCursor: null });
      if (kind === "changes")
        return Response.json({
          ...page,
          entries: page.entries.filter((entry) => entry.kind === "change"),
          nextCursor: null,
          total: 1,
        });
      if (kind === "conversations")
        return Response.json({
          ...page,
          entries: page.entries.filter(
            (entry) => entry.kind === "conversation",
          ),
          nextCursor: null,
          total: 1,
        });
      return Response.json(page);
    }
    if (path === `${botPath(bot.id)}/usage`) {
      const days = Number(search.get("days") ?? 30);
      return Response.json({ ...getGetBotUsageResponseMock(), days });
    }
    if (path?.startsWith(`${botPath(bot.id)}/runs/`)) {
      if (path.endsWith("/timeline"))
        return Response.json(getGetBotRunTraceResponseMock());
      const format = search.get("format");
      return Response.json(
        { resourceSpans: [] },
        {
          headers: {
            "Content-Disposition": `attachment; filename="trace.${format}"`,
          },
        },
      );
    }
    if (path === `${botPath(bot.id)}/compliance-export`)
      return Response.json(getExportBotComplianceResponseMock());
    if (path === botPath(bot.id) && sent.method === "GET")
      return botResponse(bot);
    if (path === BOTS_PATH && sent.method === "GET")
      return Response.json({ bots: [bot], nextCursor: null });
    if (path === botOperationPath(bot.id, "lifecycle"))
      return lifecycleResponse(lifecycleOf(bot.id));
    if (path === TEAM_BOTS_PATH)
      return Response.json({ teamBots: [], nextCursor: null });
    if (path === `${ORG}/conversations`)
      return Response.json({ conversations: [], nextCursor: null });
    return new Response(null, { status: 404 });
  }) as unknown as typeof fetch;
}

function Opener() {
  const panel = useSidePanel();
  return (
    <button
      onClick={() => openBotSettings(panel, { botId: BOT.id, chatId: "c-1" })}
      type="button"
    >
      Open Bot settings
    </button>
  );
}

function inRouter(node: ReactNode) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: () => node }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

function draw() {
  return inRouter(
    <ShellProvider>
      <SidePanelProvider>
        <Opener />
        <SidePanelHost />
      </SidePanelProvider>
    </ShellProvider>,
  );
}

/**
 * Open Bot settings, then its Activity page, once the panel views the frame warms have loaded, as a
 * person would (./panel-views.ts).
 */
async function openActivity(view: ReturnType<typeof render>) {
  await panelViewsLoaded();
  fireEvent.click(
    await view.findByRole("button", { name: "Open Bot settings" }),
  );
  const panel = await view.findByRole("complementary", {
    name: "Bot settings",
  });
  await within(panel).findByText("Deal Desk");
  fireEvent.click(within(panel).getByRole("button", { name: /^Activity/ }));
  return view.findByRole("complementary", { name: "Activity" });
}

const LOG = `${ORG}/bots/${BOT.id}/audit-log`;

test("Changes is the Bot's audit log: changes first, the filter reads each kind, Show all pages, and the compliance file downloads", async () => {
  const reads: string[] = [];
  serving(ADMIN_VIEW, { reads });
  const view = draw();
  const page = await openActivity(view);
  const changes = await within(page).findByRole("region", { name: "Changes" });
  const list = await within(changes).findByRole("list", { name: "Changes" });
  expect(
    within(list)
      .getAllByRole("listitem")
      .map((row) => row.getAttribute("data-kind")),
  ).toEqual(["change"]);
  expect(reads).toContain(`${LOG}?kind=changes&limit=5`);

  const filter = within(changes).getByRole("group", {
    name: "Show in Changes",
  });
  expect(
    within(filter)
      .getByRole("button", { name: "Changes" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  await userEvent.click(within(filter).getByRole("button", { name: "All" }));
  await waitFor(() => expect(reads).toContain(`${LOG}?kind=all&limit=5`));
  // The list is drawn again for the kind chosen.
  await waitFor(() =>
    expect(
      within(within(changes).getByRole("list", { name: "Changes" }))
        .getAllByRole("listitem")
        .map((row) => row.getAttribute("data-kind")),
    ).toContain("conversation"),
  );
  // Today's Show all N, then a page of 50 after the cursor.
  await userEvent.click(
    within(changes).getByRole("button", { name: /^Show all 9/ }),
  );
  await waitFor(() =>
    expect(
      reads.some((read) => read.startsWith(`${LOG}?kind=all&limit=50&cursor=`)),
    ).toBe(true),
  );
  await waitFor(() =>
    expect(within(changes).queryByRole("button", { name: /^Show all/ })).toBe(
      null,
    ),
  );

  await userEvent.click(
    within(changes).getByRole("button", { name: /^Export compliance file/ }),
  );
  await waitFor(() => expect(saved).toHaveLength(1));
  expect(reads).toContain(`${ORG}/bots/${BOT.id}/compliance-export`);
  const file = JSON.parse(await (saved[0]?.blob.text() ?? "{}"));
  expect(file.kind).toBe("openbot.bot_compliance_export");
});

test("View trace opens the run as a page of Bot settings: its steps open to input and output, it exports in each format, and Back returns to Activity", async () => {
  const reads: string[] = [];
  serving(ADMIN_VIEW, { reads });
  const view = draw();
  const page = await openActivity(view);
  const changes = await within(page).findByRole("region", { name: "Changes" });
  await userEvent.click(
    within(changes).getByRole("button", { name: "Conversations" }),
  );
  await userEvent.click(
    await within(changes).findByRole("button", { name: /^View trace: / }),
  );
  const panel = await view.findByRole("complementary", {
    name: "Agent trace",
  });
  const trace = await within(panel).findByRole("region", {
    name: "Agent trace",
  });
  const runId = getGetBotRunTraceResponseMock().runId;
  expect(reads).toContain(`${ORG}/bots/${BOT.id}/runs/${runId}/timeline`);
  const steps = within(trace).getByRole("list", { name: "Steps" });
  expect(
    within(steps)
      .getAllByRole("listitem")
      .map((step) => step.getAttribute("data-step")),
  ).toEqual(getGetBotRunTraceResponseMock().steps.map((step) => step.kind));

  const model = within(steps).getAllByRole("button")[1] as HTMLElement;
  expect(model.getAttribute("aria-expanded")).toBe("false");
  await userEvent.click(model);
  expect(model.getAttribute("aria-expanded")).toBe("true");
  expect(
    trace.querySelector('[data-payload="input"]')?.textContent ?? "",
  ).toContain("hidden");

  for (const [label, format] of [
    ["Export as JSON", "json"],
    ["Export as OpenTelemetry", "opentelemetry"],
    ["Export as readable transcript", "transcript"],
  ] as const) {
    await userEvent.click(
      within(trace).getByRole("button", { name: new RegExp(`^${label}`) }),
    );
    await waitFor(() =>
      expect(reads).toContain(
        `${ORG}/bots/${BOT.id}/runs/${runId}/timeline/export?format=${format}`,
      ),
    );
  }
  await waitFor(() => expect(saved).toHaveLength(3));

  await userEvent.click(within(panel).getByRole("button", { name: "Back" }));
  expect(
    await view.findByRole("complementary", { name: "Activity" }),
  ).toBeTruthy();
});

test("Usage: the Activity page's row opens 30 days, the period re-reads, and each number stands beside the days before", async () => {
  const reads: string[] = [];
  serving(ADMIN_VIEW, { reads });
  const view = draw();
  const activity = await openActivity(view);
  await userEvent.click(
    await within(activity).findByRole("button", { name: /^Usage/ }),
  );
  const page = await view.findByRole("complementary", { name: "Usage" });
  const days = await within(page).findByRole("group", { name: "Days" });
  expect(
    within(days)
      .getByRole("button", { name: "30 days" })
      .getAttribute("aria-pressed"),
  ).toBe("true");
  expect(reads).toContain(`${ORG}/bots/${BOT.id}/usage?days=30`);
  await within(page).findByRole("list", { name: "Most active" });

  await userEvent.click(within(days).getByRole("button", { name: "7 days" }));
  await waitFor(() =>
    expect(reads).toContain(`${ORG}/bots/${BOT.id}/usage?days=7`),
  );
  await waitFor(() =>
    expect(
      within(days)
        .getByRole("button", { name: "7 days" })
        .getAttribute("aria-pressed"),
    ).toBe("true"),
  );
  const runs = within(page).getByRole("group", { name: "Runs" });
  expect(runs.querySelector("[data-tile-value]")?.textContent).toBe("118");
  expect(
    [...runs.querySelectorAll("[data-tile-note],[data-trend]")].map(
      (line) => line.textContent,
    ),
  ).toEqual(["3 failed", "+23% vs the 7 days before"]);
  expect(
    within(within(page).getByRole("list", { name: "Most active" }))
      .getAllByRole("listitem")
      .map((row) => row.getAttribute("data-person")),
  ).toEqual(["user_8f2c", "user_19ab"]);
});

test("who sees what is today's rule: the owner gets Usage but no Changes, a member neither, and without Bot Admin nothing is read", async () => {
  for (const [who, bot, options, sees] of [
    [
      "owner",
      { ...BOT, mine: true, viewerAccess: viewing("owner", false) },
      { role: "member" as const },
      { usage: true, changes: false },
    ],
    [
      "member",
      { ...BOT, canManage: false, viewerAccess: viewing("user", false) },
      { role: "member" as const },
      { usage: false, changes: false },
    ],
    // The personal edition, or a deployment Bot Admin isn't offered in: the server says no.
    [
      "no Bot Admin",
      { ...BOT, mine: true },
      { role: "admin" as const, botAdmin: false },
      { usage: false, changes: false },
    ],
  ] as const) {
    const reads: string[] = [];
    serving(bot, { ...options, reads });
    const view = draw();
    const page = await openActivity(view);
    // The Bot's conversations have answered (none yet), and what follows them is drawn.
    await waitFor(() =>
      expect(page.querySelector(".bot-settings-copy[data-empty]")).toBeTruthy(),
    );
    await settleReactWork();
    expect([
      who,
      within(page).queryByRole("button", { name: /^Usage/ }) !== null,
      within(page).queryByRole("region", { name: "Changes" }) !== null,
      reads.some((read) => read.includes("/audit-log")),
      reads.some((read) => read.includes("/usage")),
    ]).toEqual([who, sees.usage, sees.changes, sees.changes, false]);
    cleanup();
    queryClient.clear();
  }
});

/** Where Bot Admin's Activity address takes this person: null to stay, or where it redirects. */
async function activityOpens(
  botId: string,
  search: { days?: number },
): Promise<{ to: string; search: unknown } | null> {
  const beforeLoad = real(ActivityRoute, { take: ["beforeLoad"] }).options
    .beforeLoad as unknown as (match: {
    context: { queryClient: typeof queryClient };
    params: { botId: string };
    search: { days?: number };
  }) => Promise<void>;
  try {
    await beforeLoad({ context: { queryClient }, params: { botId }, search });
    return null;
  } catch (thrown) {
    if (!isRedirect(thrown)) throw thrown;
    return {
      to: String(thrown.options.to),
      search: thrown.options.search,
    };
  }
}

test("Bot Admin's Activity address opens the Bot's Activity page in the new design, and Usage when it names a period", async () => {
  serving(ADMIN_VIEW);
  queryClient.setQueryData(redesignQueryOptions().queryKey, true);
  expect(await activityOpens(BOT.id, {})).toEqual({
    to: "/bots/$agentId",
    search: { settings: "activity" },
  });
  expect(await activityOpens(BOT.id, { days: 7 })).toEqual({
    to: "/bots/$agentId",
    search: { settings: "usage" },
  });
  // Without the new design, today's tab opens, for whoever may see it.
  queryClient.setQueryData(redesignQueryOptions().queryKey, false);
  expect(await activityOpens(BOT.id, { days: 7 })).toBeNull();
});

test("get_bot_usage's card in the new design reads as the Usage page, and links to it", async () => {
  serving(ADMIN_VIEW);
  queryClient.setQueryData(redesignQueryOptions().queryKey, true);
  const { botId: _id, ...usage } = getGetBotUsageResponseMock();
  const result = botUsageResultOf({
    kind: "bot_usage",
    action: "bot",
    days: 7,
    from: usage.from,
    to: usage.to,
    bot: { ...usage, botId: BOT.id, name: BOT.name },
    notes: [],
    screens: [
      { label: "Activity", path: `/bot-admin/${BOT.id}/activity?days=7` },
    ],
  });
  const view = inRouter(
    <BotUsageCard asked={{ action: "bot" }} result={result} state="done" />,
  );
  const card = await view.findByRole("list", { name: "Most active" });
  const root = card.closest("[data-card-usage]") as HTMLElement;
  expect(root).toBeTruthy();
  expect(
    within(root)
      .getAllByRole("group")
      .map((group) => group.getAttribute("aria-label")),
  ).toContain("Estimated spend");
  expect(
    view.getByRole("link", { name: /activity/i }).getAttribute("href"),
  ).toBe(`/bot-admin/${BOT.id}/activity?days=7`);
});
