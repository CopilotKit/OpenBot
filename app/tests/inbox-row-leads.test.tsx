import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { FindingPage } from "@/components/inbox/finding-page";
import { InboxRow } from "@/components/inbox/row";
import type { TaskListEntry } from "@/lib/api/generated/model";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotsList } from "./bots-api";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { CHECK_IN_ITEMS_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * EVERY INBOX ROW HAS A MARK WHERE ITS BOT'S ORB GOES, NEVER AN EMPTY SLOT (staging, 1.5 build 351:
 * the checks across Bots' rows had a blank where every other row had an orb). Each kind of row with
 * no Bot of the person's behind it, drawn by the real row over a stand-in server answering in the
 * API's shapes: what the checks across Bots raised (the coordinator's Bot, in the new design), and an
 * entry that names no Bot at all. Each leads with a glyph on the app's icon tile; the person's own
 * Bot's row leads with its orb. A finding's own page leads the same way as its row.
 */
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const SALES = "bot_sales";
const COS = "bot_cos";
const at = "2026-12-31T11:30:00.000Z";

const BOTS = [
  { id: COS, name: "Chief of Staff", avatarSeed: "cos" },
  { id: SALES, name: "Sales", avatarSeed: "sales" },
];

/** getChiefOfStaff's answer: OpenBot's own coordinator. */
const CHIEF = {
  botId: COS,
  name: "Chief of Staff",
  conversationId: "conv_cos",
  checkInId: "chk_cos",
  createdAt: at,
  lastRun: null,
  nextSweepAt: at,
  intervalMinutes: 60,
  covered: 1,
  apps: 0,
  paused: false,
  hasLooked: true,
  builtIn: true,
  builtInBotId: COS,
};

const FINDING = {
  id: "find_cos_page",
  botId: COS,
  checkInId: "chk_cos",
  title: "Renewals slipped across two Bots",
  detail: "Two renewals are past due.",
  status: "open",
  sourceApp: null,
  sourceRef: null,
  sourceLink: null,
  excerpt: null,
  openedAt: at,
  createdAt: at,
  updatedAt: at,
};

const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:53115/" });
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1:53115");
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname.endsWith("/deployment"))
        return Response.json({
          edition: "team",
          sharedConversations: true,
          redesign: true,
          inbox: true,
        });
      if (url.pathname === ME_PATH)
        return meResponse({
          user: { id: "riley", role: "user", email: "riley@example.test" },
        });
      if (url.pathname === `${ME_PATH}/chief-of-staff`)
        return Response.json({ chiefOfStaff: CHIEF, off: null });
      const bots = answerBotsList(input, init, { visible: BOTS });
      if (bots) return bots;
      if (
        method === "GET" &&
        url.pathname === `${CHECK_IN_ITEMS_PATH}/${FINDING.id}`
      )
        return Response.json({ checkInItem: FINDING });
      return problem(404, "Not served here.", "NOT_FOUND");
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(async () => {
  cleanup();
  queryClient.clear();
  await settleReactWork();
});

afterAll(async () => {
  globalThis.fetch = originalFetch;
  setCurrentOrganization(originalOrganization);
  await GlobalRegistrator.unregister();
});

function entry(
  kind: string,
  bots: TaskListEntry["bots"],
  over: Partial<TaskListEntry> = {},
): TaskListEntry {
  const id = `${kind}_${bots[0]?.id ?? "none"}`;
  return {
    id: `${kind}:${id}`,
    kind,
    sourceId: id,
    state: "needs_you",
    speed: "today",
    rank: 1,
    title: `${kind} from ${bots[0]?.name ?? "no Bot"}`,
    detail: null,
    ask: kind === "approval" ? "approval" : "review",
    bots,
    taskId: null,
    conversationId: null,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: at,
    updatedAt: at,
    doneAt: null,
    pausedRun: null,
    feedback: null,
    ...over,
  } as TaskListEntry;
}

const cos = [{ ...BOTS[0], role: "holder" }] as TaskListEntry["bots"];
const sales = [{ ...BOTS[1], role: "holder" }] as TaskListEntry["bots"];
const KINDS = ["item", "approval", "question", "task", "card", "handoff"];

/** Every kind of row, raised by the checks across Bots and with no Bot named; and the person's own. */
const ROWS: { entry: TaskListEntry; lead: "checks" | "kind" | "orb" }[] = [
  ...KINDS.map((kind) => ({
    entry: entry(kind, cos),
    lead: "checks" as const,
  })),
  ...KINDS.map((kind) => ({ entry: entry(kind, []), lead: "kind" as const })),
  { entry: entry("item", sales), lead: "orb" },
];

function drawAt(page: () => ReactNode) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: page }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** What leads a row: the slot the design's orb takes, and what is drawn in it. */
function leadOf(scope: Element) {
  const slot = scope.querySelector(".inbox-orb");
  return {
    slot,
    drawn: slot?.querySelector("svg") ?? null,
    tile: slot?.querySelector('[data-slot="item-media"][data-variant="icon"]'),
    lead: slot?.getAttribute("data-lead") ?? null,
  };
}

test("every kind of Inbox row leads with a mark: its Bot's orb, or a glyph on the icon tile, never an empty slot", async () => {
  drawAt(() => (
    <>
      {ROWS.map(({ entry: one }) => (
        <InboxRow
          entry={one}
          expanded={false}
          key={one.id}
          onCollapse={() => {}}
          onToggle={() => {}}
        />
      ))}
    </>
  ));
  // Once whose it is is known: the coordinator's is said as the checks across Bots.
  await waitFor(
    () =>
      expect(document.body.textContent ?? "").toContain("Checks across Bots"),
    { timeout: 4000 },
  );
  await settleReactWork();
  for (const { entry: one, lead } of ROWS) {
    const row = document.body.querySelector(
      `article[data-entry-key="${one.id}"]`,
    );
    expect(row, one.id).not.toBeNull();
    const drawn = leadOf(row as Element);
    expect(drawn.slot, `${one.id}: the lead's slot`).not.toBeNull();
    // The slot comes first on the row's line, before its title, as every row's does: so each
    // title starts in one column (measured in a browser by inbox-layout-browser.test.tsx).
    expect(
      row?.querySelector(".inbox-row-main")?.firstElementChild,
      `${one.id}: the slot before the title`,
    ).toBe(drawn.slot);
    // Never blank: something is drawn where the orb goes.
    expect(drawn.drawn, `${one.id}: drawn in the slot`).not.toBeNull();
    expect(drawn.lead, `${one.id}: what leads it`).toBe(lead);
    // A Bot's orb is its own; anything else is a glyph on the app's icon tile.
    if (lead === "orb") expect(drawn.tile ?? null).toBeNull();
    else
      expect(drawn.tile ?? null, `${one.id}: on the icon tile`).not.toBeNull();
  }
});

test("a finding the checks across Bots raised leads its own page with their mark, not a Bot's orb", async () => {
  drawAt(() => <FindingPage itemId={FINDING.id} />);
  const page = await waitFor(
    () => {
      const found = document.body.querySelector(".inbox-finding");
      if (!found?.textContent?.includes("Checks across Bots"))
        throw new Error("the finding isn't drawn yet");
      return found;
    },
    { timeout: 4000 },
  );
  await settleReactWork();
  const drawn = leadOf(page);
  expect(drawn.drawn).not.toBeNull();
  expect(drawn.lead).toBe("checks");
  expect(drawn.tile ?? null).not.toBeNull();
});
