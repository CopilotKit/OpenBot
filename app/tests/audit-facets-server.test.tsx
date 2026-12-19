import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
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
import type { ComponentType } from "react";
import { type AuditEvent, botIdOf } from "@/components/audit/audit-cells";
import { agentKeys } from "@/lib/agents/queries";
import { outcomeOf, startedByKindOf } from "@/lib/audit/outcome";
import { deploymentKeys } from "@/lib/deployment/queries";
import { Route as ActivityRoute } from "@/routes/_authed/settings/_personal/activity";
import { GONE_BOT } from "@/lib/agents/bot-names";
import {
  AUDIT_EXPORT_PATH,
  AUDIT_PATH,
  AUDIT_VOCABULARY_PATH,
  auditExport,
  auditPage,
} from "./audit-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The personal edition's Activity: its Outcome, Bot and Started by buttons narrowed only the rows the
 * page had loaded, and Export CSV never heard of them, so the page could say "1 of the newest 50
 * events" while the file held the whole trail. Where the server narrows by them (`auditFacets`), the
 * page asks it for them in the table's query and in the export, so the two agree. The server's own
 * answer, against a real database, is proven in the backend (`audit-facets-export.test.ts`).
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => cleanup());

const originalFetch = globalThis.fetch;

afterAll(async () => {
  globalThis.fetch = originalFetch;
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function row(
  n: number,
  fields: Partial<AuditEvent> & { payload: Record<string, unknown> },
) {
  return {
    id: `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`,
    actorUserId: "dev",
    initiatorKind: "person",
    initiatorId: null,
    eventType: "computer.action_allowed",
    targetType: "computer",
    targetId: null,
    createdAt: new Date(
      Date.UTC(2026, 11, 9, 12, 0) - n * 60_000,
    ).toISOString(),
    ...fields,
  };
}

/** A page the Research Assistant opened, one the Writer was refused on a routine, a key saved. */
const TRAIL = [
  row(1, {
    payload: {
      bot: "research-assistant",
      action: "computer_navigate",
      page: "https://news.example/",
    },
  }),
  row(2, {
    eventType: "computer.action_refused",
    initiatorKind: "routine",
    initiatorId: "routine_1",
    payload: {
      bot: "writer",
      action: "computer_navigate",
      page: "https://social.example/",
      decision: { allowed: false, rule: "network.deny" },
    },
  }),
  row(3, {
    eventType: "credential.created",
    targetType: "credential",
    targetId: "openai-api-key",
    payload: { name: "openai-api-key" },
  }),
];

/**
 * The trail as a server that narrows by these filters answers them, by the same rules the page
 * draws each row by; one older than them ignores them.
 */
function answered(url: URL, takesFacets: boolean, trail = TRAIL) {
  if (!takesFacets) return trail;
  const values = (name: string) =>
    url.searchParams.get(name)?.split(",").filter(Boolean);
  const outcomes = values("outcome");
  const starts = values("startedBy");
  const bots = values("bot");
  const noBot = url.searchParams.get("noBot") === "true";
  return trail.filter((event) => {
    const one = event as unknown as AuditEvent;
    if (outcomes && !outcomes.includes(outcomeOf(one))) return false;
    if (starts && !starts.includes(startedByKindOf(one))) return false;
    if (bots || noBot) {
      const bot = botIdOf(one);
      return bot ? (bots ?? []).includes(bot) : noBot;
    }
    return true;
  });
}

async function activity(
  auditFacets: boolean | undefined,
  {
    trail = TRAIL,
    trailBots,
  }: { trail?: typeof TRAIL; trailBots?: string[] } = {},
) {
  const listed: URL[] = [];
  const exported: URL[] = [];
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const url = new URL(String(input), "http://127.0.0.1");
      if (url.pathname === AUDIT_PATH) {
        listed.push(url);
        return auditPage(answered(url, auditFacets === true, trail));
      }
      if (url.pathname === `${AUDIT_VOCABULARY_PATH}/bots` && trailBots)
        return Response.json({
          bots: trailBots.map((id) => ({ id, name: id, owner: null })),
          nextCursor: null,
        });
      if (url.pathname === AUDIT_EXPORT_PATH) {
        exported.push(url);
        return auditExport("id\n");
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
  URL.createObjectURL = () => "blob:audit";
  URL.revokeObjectURL = () => {};
  const queryClient = new QueryClient({
    defaultOptions: {
      queries: { retry: false, staleTime: Number.POSITIVE_INFINITY },
    },
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "personal",
    auditSearch: true,
    ...(auditFacets === undefined ? {} : { auditFacets }),
  });
  // A Bot with nothing in the trail yet is still one the Bot button can name.
  queryClient.setQueryData(agentKeys.list(false), [
    { id: "research-assistant", name: "Research Assistant" },
    { id: "writer", name: "Writer" },
    { id: "planner", name: "Planner" },
  ]);
  queryClient.setQueryData(agentKeys.list(true), []);
  const Page = ActivityRoute.options.component as ComponentType;
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <Page /> }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  await waitFor(() => expect(rowCount(view)).toBe(trail.length));
  return { view, listed, exported };
}

type View = Awaited<ReturnType<typeof activity>>["view"];

const rowCount = (view: View) =>
  view.container.querySelectorAll("tbody tr[data-outcome]").length;

const count = (view: View) =>
  view.container.querySelector("[data-audit-count]")?.textContent;

/** Ticks or unticks one value of a filter button. */
async function tick(view: View, button: string, value: string) {
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: new RegExp(button) }));
  await user.click(
    await view.findByRole("menuitemcheckbox", { name: new RegExp(value) }),
  );
  await user.keyboard("{Escape}");
}

/** The filters a request asked, without paging. */
const filtersOf = (url: URL | undefined) => {
  const {
    cursor: _cursor,
    limit: _limit,
    ...filters
  } = Object.fromEntries(url?.searchParams ?? []);
  return filters;
};

/** Export CSV, and the filters the file was asked with, which must be the table's. */
async function exportMatchesTable(
  view: View,
  listed: URL[],
  exported: URL[],
): Promise<Record<string, string>> {
  const before = exported.length;
  fireEvent.click(view.getByRole("button", { name: "Export CSV" }));
  await waitFor(() => expect(exported).toHaveLength(before + 1));
  const file = filtersOf(exported.at(-1));
  expect(file).toEqual(filtersOf(listed.at(-1)));
  return file;
}

test("where the server narrows by them, the table and Export CSV ask it the same Outcome, Bot and Started by", async () => {
  const { view, listed, exported } = await activity(true);

  // Outcome: Blocked is asked of the server, and the table and its count are its answer.
  await tick(view, "Outcome", "Blocked");
  await waitFor(() =>
    expect(listed.at(-1)?.searchParams.get("outcome")).toBe("refused"),
  );
  await waitFor(() => expect(rowCount(view)).toBe(1));
  expect(count(view)).toBe("1 event");
  expect((await exportMatchesTable(view, listed, exported)).outcome).toBe(
    "refused",
  );
  await tick(view, "Outcome", "Blocked");
  await waitFor(() => expect(rowCount(view)).toBe(3));

  // Bot: every Bot is offered, those with nothing loaded too, and "None" for the rows about no Bot.
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: /Bot/ }));
  const menu = await view.findByRole("menu");
  expect(
    within(menu)
      .getAllByRole("menuitemcheckbox")
      .map((item) => item.textContent),
  ).toEqual(["Planner", "Research Assistant", "Writer", "None"]);
  await user.keyboard("{Escape}");
  await tick(view, "Bot", "Writer");
  await waitFor(() =>
    expect(listed.at(-1)?.searchParams.get("bot")).toBe("writer"),
  );
  await waitFor(() => expect(rowCount(view)).toBe(1));
  await tick(view, "Bot", "None");
  await waitFor(() =>
    expect(listed.at(-1)?.searchParams.get("noBot")).toBe("true"),
  );
  await waitFor(() => expect(rowCount(view)).toBe(2));
  expect(count(view)).toBe("2 events");
  const byBot = await exportMatchesTable(view, listed, exported);
  expect([byBot.bot, byBot.noBot]).toEqual(["writer", "true"]);
  await tick(view, "Bot", "Writer");
  await tick(view, "Bot", "None");
  await waitFor(() => expect(rowCount(view)).toBe(3));

  // Started by: what started a row, asked by its kind.
  await tick(view, "Started by", "A routine");
  await waitFor(() =>
    expect(listed.at(-1)?.searchParams.get("startedBy")).toBe("routine"),
  );
  await waitFor(() => expect(rowCount(view)).toBe(1));
  expect((await exportMatchesTable(view, listed, exported)).startedBy).toBe(
    "routine",
  );

  // The view the page always asks (OpenBot's own working left out) is still asked beside them.
  expect(exported.at(-1)?.searchParams.has("excludeEventType")).toBe(true);
});

test("the Bot button's deleted Bots stand for every deleted Bot the trail names, not only those loaded", async () => {
  const trail = [
    ...TRAIL,
    row(4, {
      payload: { bot: "drafter", action: "computer_navigate" },
    }),
  ];
  const { view, listed } = await activity(true, {
    trail,
    trailBots: ["research-assistant", "writer", "drafter", "old-scout"],
  });
  await tick(view, "Bot", GONE_BOT);
  await waitFor(() =>
    expect(listed.at(-1)?.searchParams.get("bot")?.split(",").sort()).toEqual([
      "drafter",
      "old-scout",
    ]),
  );
});

test("a server older than these filters is asked nothing new, and they narrow the rows loaded", async () => {
  const { view, listed, exported } = await activity(undefined);

  await tick(view, "Outcome", "Blocked");
  await waitFor(() => expect(rowCount(view)).toBe(1));
  expect(count(view)).toBe("1 of 3 events");
  await tick(view, "Bot", "None");
  await waitFor(() => expect(rowCount(view)).toBe(0));

  fireEvent.click(view.getByRole("button", { name: "Export CSV" }));
  await waitFor(() => expect(exported).toHaveLength(1));
  for (const url of [...listed, ...exported])
    for (const name of ["outcome", "startedBy", "noBot", "bot"])
      expect(url.searchParams.has(name)).toBe(false);
});
