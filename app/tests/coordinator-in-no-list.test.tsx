import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { CHECKS_FROM } from "@openbot/shared/coordinator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { useBotPicks } from "@/components/agents/bot-typeahead";
import { FindingPage } from "@/components/inbox/finding-page";
import { InboxRow } from "@/components/inbox/row";
import {
  CommandMenu,
  openCommandMenu,
} from "@/components/navigation/command-menu";
import { AllRoutinesView } from "@/components/planning/all-routines-view";
import { ShellProvider } from "@/components/redesign-shell/shell-state";
import { SidePanelProvider } from "@/components/redesign-shell/side-panel/side-panel";
import { SubthreadList } from "@/components/redesign-shell/subthread-list/subthread-list";
import { ProactivityPointer } from "@/components/routines/proactivity-pointer";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { CheckInItem, TaskListEntry } from "@/lib/api/generated/model";
import { checkInItemQueryOptions } from "@/lib/check-in-items/queries";
import { chiefOfStaffKeys } from "@/lib/chief-of-staff/queries";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import { answerBotAttention, answerBotsList, attentionOf } from "./bots-api";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { CHECK_INS_PATH, GOALS_PATH, ROUTINES_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * THE COORDINATOR IS IN NO LIST OF THE NEW DESIGN. Its Bot ("Chief of Staff") and its conversation
 * are seeded beside the person's own Sales Bot and a Sales subthread, on a stand-in server that
 * answers as the spec says, and every list of the new design is drawn through its own components:
 * each shows what is the person's, and never the coordinator's Bot, name or conversation. What the
 * coordinator found still reaches the Inbox, from "Checks across Bots", opening the finding.
 *
 * A new list of Bots or conversations joins LISTS (drawn) and READERS (the files that read the one
 * rule), in this one file.
 */
const HERE = ORGANIZATION_PATH.split("/").at(-1) as string;
const SALES = "bot_sales";
const COS = "bot_cos";
const COS_CONVERSATION = "conv_cos";
const SALES_SUBTHREAD = "sales_news";
const now = Date.parse("2026-12-31T12:00:00Z");
const ago = (minutes: number) => new Date(now - minutes * 60_000).toISOString();

function wire(id: string, botIds: string[], summary: string, minutes: number) {
  return {
    id,
    name: botIds.join(", "),
    botIds,
    threadId: `${id}_t`,
    active: true,
    lastMessageAt: ago(minutes),
    summary,
    opening: null,
    lastMessage: "Done.",
    lastMessageBotId: botIds[0] ?? null,
    lastMessagePersonId: null,
    createdAt: ago(minutes),
    pinned: false,
    pinRank: null,
    archivedAt: null,
    driver: "person" as const,
    lastReadAt: ago(minutes),
    canRename: true,
    task: false,
    work: [],
  };
}

/** The person's conversations: the coordinator's newest, as a morning run leaves it. */
const CONVERSATIONS = [
  wire(COS_CONVERSATION, [COS], "Chief of Staff morning check", 1),
  wire(SALES_SUBTHREAD, [SALES], "Check the latest news in my industry", 5),
];

const BOTS = [
  { id: COS, name: "Chief of Staff", avatarSeed: "cos" },
  { id: SALES, name: "Sales", avatarSeed: "sales" },
];

/** getChiefOfStaff's answer: OpenBot's own coordinator, with its conversation. */
const CHIEF = {
  botId: COS,
  name: "Chief of Staff",
  conversationId: COS_CONVERSATION,
  checkInId: "chk_cos",
  createdAt: ago(3000),
  lastRun: null,
  nextSweepAt: ago(-60),
  intervalMinutes: 60,
  covered: 1,
  apps: 0,
  paused: false,
  hasLooked: true,
  builtIn: true,
  builtInBotId: COS,
};

/** A Bot's proactive check, as listCheckIns answers it: the coordinator looks, and so does Sales. */
const checkIn = (botId: string) => ({
  id: `check_${botId}`,
  botId,
  conversationId: `own_${botId}`,
  subject: "",
  focus: "",
  sourceLink: null,
  enabled: true,
  intervalMinutes: 240,
  followsChiefOfStaff: false,
  nextRunAt: ago(-60),
  lastRunAt: null,
  lastStatus: "idle",
  lastError: null,
  lastRun: null,
  createdAt: ago(3000),
  updatedAt: ago(3000),
});

/** A routine, as listRoutines answers it: one the coordinator runs, one Sales runs. */
const routine = (id: string, botId: string, title: string) => ({
  id,
  botId,
  title,
  schedule: "Every weekday at 8:30 AM",
  cron: "30 8 * * 1-5",
  timezone: "America/Los_Angeles",
  instruction: title,
  conversation: {
    id: `conv_${id}`,
    name: title,
    title,
    gone: false,
    started: true,
  },
  enabled: true,
  nextRunAt: ago(-600),
  lastRun: null,
  goalId: null,
  createdAt: ago(3000),
});

/** Whether the server offers the new design; today's design keeps listing every Bot. */
let redesign = true;

/** getChiefOfStaff's answer, held back while a test says so, as a slow server answers. */
let chiefHeld: Promise<void> | undefined;

/** getChiefOfStaff refused, as a server that can't answer it refuses, while a test says so. */
let chiefFails = false;

/** What the coordinator found, as getCheckInItem answers it: from what Sales found. */
const FOUND: CheckInItem = {
  id: "find_cos",
  botId: COS,
  checkInId: "chk_cos",
  title: "Renewals slipped across two Bots",
  detail: "Two renewals are past their dates.",
  sourceApp: null,
  sourceRef: null,
  sourceLink: null,
  status: "open",
  pingId: null,
  deliveredAt: null,
  resolvedAt: null,
  createdAt: ago(30),
  openedAt: ago(10),
  originBots: [{ id: SALES, name: "Sales" }],
};

function conversations(url: URL): Response {
  const botId = url.searchParams.get("botId");
  const q = url.searchParams.get("q")?.toLowerCase();
  const rows = CONVERSATIONS.filter(
    (one) =>
      (!botId || one.botIds.includes(botId)) &&
      (!q ||
        one.summary.toLowerCase().includes(q) ||
        one.name.toLowerCase().includes(q)),
  );
  return Response.json({ conversations: rows, nextCursor: null });
}

/**
 * happy-dom lays nothing out, so the subthread list's virtual rows would draw none: its scroller gets
 * the size a desktop window gives it (the design's 310px column, 900px high), as in
 * redesign-sidebar-shared.test.tsx.
 */
function sizeTheList(): () => void {
  const proto = HTMLElement.prototype;
  const saved = {
    offsetHeight: Object.getOwnPropertyDescriptor(proto, "offsetHeight"),
    offsetWidth: Object.getOwnPropertyDescriptor(proto, "offsetWidth"),
  };
  const sized = (name: "offsetHeight" | "offsetWidth", size: number) => {
    const own = saved[name];
    Object.defineProperty(proto, name, {
      configurable: true,
      get(this: HTMLElement) {
        if (this.id === "topicList") return size;
        return own?.get?.call(this) ?? 0;
      },
    });
  };
  sized("offsetHeight", 900);
  sized("offsetWidth", 310);
  return () => {
    for (const [name, own] of Object.entries(saved))
      if (own) Object.defineProperty(proto, name, own);
      else Reflect.deleteProperty(proto, name);
  };
}
let unsize = () => {};

const originalFetch = globalThis.fetch;
let originalOrganization: string | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:53114/" });
  unsize = sizeTheList();
  originalOrganization = currentOrganizationId();
  setCurrentOrganization(HERE);
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(String(input), "http://127.0.0.1:53114");
      const method = (init?.method ?? "GET").toUpperCase();
      if (url.pathname.endsWith("/deployment"))
        return Response.json({
          edition: "team",
          sharedConversations: true,
          redesign,
          personalOrder: true,
        });
      if (url.pathname === ME_PATH)
        return meResponse({
          user: { id: "riley", role: "user", email: "riley@example.test" },
        });
      if (url.pathname === `${ME_PATH}/chief-of-staff`) {
        // As a slow server answers, where a test holds it back.
        await chiefHeld;
        if (chiefFails) return problem(404, "Not served here.", "NOT_FOUND");
        return Response.json({ chiefOfStaff: CHIEF, off: null });
      }
      if (url.pathname === `${ORGANIZATION_PATH}/check-in-items/${FOUND.id}`)
        return Response.json({ checkInItem: FOUND });
      const bots = answerBotsList(input, init, { visible: BOTS });
      if (bots) return bots;
      const counts = answerBotAttention(input, init, {
        bots: [attentionOf(SALES, "Sales"), attentionOf(COS, "Chief of Staff")],
      });
      if (counts) return counts;
      if (url.pathname === `${ORGANIZATION_PATH}/tasks`)
        return Response.json({ tasks: [], nextCursor: null });
      if (method === "GET" && url.pathname === CHECK_INS_PATH)
        return Response.json({
          checkIns: [checkIn(COS), checkIn(SALES)],
          allowed: true,
          nextCursor: null,
        });
      if (method === "GET" && url.pathname === ROUTINES_PATH)
        return Response.json({
          routines: [
            routine("rt_cos", COS, "Morning review across Bots"),
            routine("rt_sales", SALES, "Quarterly pipeline review"),
          ],
          nextCursor: null,
        });
      if (method === "GET" && url.pathname === GOALS_PATH)
        return Response.json({ goals: [], nextCursor: null });
      if (
        method === "GET" &&
        url.pathname === `${ORGANIZATION_PATH}/conversations`
      )
        return conversations(url);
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
  unsize();
  globalThis.fetch = originalFetch;
  setCurrentOrganization(originalOrganization);
  await GlobalRegistrator.unregister();
});

/** Every Bot picker's list (Move to…, the composer's Bot switcher, Start a group, Cmd+K's Bots). */
function BotPicks({ query }: { query: string }) {
  const picks = useBotPicks({ query, untyped: "pinned-or-first" });
  return (
    <ul aria-label="Bot picks">
      {(picks.bots ?? []).map((bot) => (
        <li key={bot.id}>{bot.name}</li>
      ))}
    </ul>
  );
}

function entry(
  id: string,
  title: string,
  bot: (typeof BOTS)[number],
): TaskListEntry {
  return {
    id: `item:${id}`,
    kind: "item",
    sourceId: id,
    state: "being_handled",
    speed: "today",
    rank: 0,
    title,
    detail: null,
    ask: "review",
    bots: [{ ...bot, role: "holder" }],
    taskId: null,
    conversationId: null,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: ago(30),
    updatedAt: ago(30),
    doneAt: null,
    pausedRun: null,
    feedback: null,
  } as TaskListEntry;
}

/** The Inbox's rows: one the coordinator found, one Sales is working on. */
function InboxRows() {
  return (
    <>
      {[
        entry("find_cos", "Renewals slipped across two Bots", BOTS[0]),
        entry("find_sales", "Sales pipeline review", BOTS[1]),
      ].map((one) => (
        <InboxRow
          entry={one}
          expanded={false}
          key={one.id}
          onCollapse={() => {}}
          onToggle={() => {}}
        />
      ))}
    </>
  );
}

function Shell({ children }: { children: ReactNode }) {
  return (
    <ShellProvider>
      <SidePanelProvider>{children}</SidePanelProvider>
    </ShellProvider>
  );
}

type List = {
  /** The list, as the person sees it. */
  list: string;
  path: string;
  draw: () => ReactNode;
  /** What the person does to see it, once drawn. */
  open?: () => void | Promise<void>;
  /** What of the person's own the list shows, once it has answered. */
  shows: string;
  /** Something the list no longer shows once it has answered, where what it shows was there before. */
  gone?: string;
};

/** Every list of the new design that draws Bots or conversations. */
const LISTS: List[] = [
  {
    list: "the sidebar's Subthreads, on Home",
    path: "/",
    draw: () => (
      <Shell>
        <SubthreadList />
      </Shell>
    ),
    shows: "Check the latest news in my industry",
  },
  {
    list: "Cmd+K, before anything is typed: recent conversations and Bots",
    path: "/",
    draw: () => <CommandMenu />,
    // An awaited async act: the menu's body may still be loading, and a sync act drops its render.
    open: () =>
      act(async () => {
        openCommandMenu();
      }),
    shows: "Check the latest news in my industry",
  },
  {
    list: "Cmd+K, searching",
    path: "/",
    draw: () => <CommandMenu />,
    open: async () => {
      await act(async () => {
        openCommandMenu();
      });
      // The new design's search menu (search-menu.tsx), as this list is drawn with the design on.
      const box = await within(document.body).findByRole("combobox", {
        name: "Search OpenBot",
      });
      // Typed as a person does, key by key, as command-menu.test.tsx types.
      await userEvent.setup({ document }).type(box, "check");
    },
    shows: "Check the latest news in my industry",
    // The pages that don't have the words go once the search is typed.
    gone: "Routines",
  },
  {
    list: "every Bot picker, nothing typed",
    path: "/",
    draw: () => <BotPicks query="" />,
    shows: "Sales",
  },
  {
    list: "every Bot picker, searching",
    path: "/",
    draw: () => <BotPicks query="s" />,
    shows: "Sales",
  },
  {
    list: "the Inbox's rows",
    path: "/",
    draw: () => <InboxRows />,
    shows: "Sales pipeline review",
  },
  {
    // Each Bot's routines under its name, the sentence box's example, and each Bot's proactivity.
    list: "Routines for all Bots",
    path: "/",
    draw: () => (
      <Shell>
        <AllRoutinesView chat={null} />
      </Shell>
    ),
    shows: "Sales's proactivity",
  },
];

function drawAt(path: string, page: () => ReactNode) {
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: createRootRoute({ component: page }),
  });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test.each(LISTS)(
  "$list: the person's own, never the coordinator's Bot or conversation",
  async ({ path, draw, open, shows, gone }) => {
    drawAt(path, draw);
    await open?.();
    await waitFor(
      () => {
        const text = document.body.textContent ?? "";
        expect(text).toContain(shows);
        if (gone) expect(text).not.toContain(gone);
      },
      { timeout: 4000 },
    );
    await settleReactWork();
    const said = document.body.textContent ?? "";
    expect(said).not.toContain("Chief of Staff");
    // Nothing opens the coordinator's conversation or its Bot.
    const opens = [...document.body.querySelectorAll("a, button")].flatMap(
      (one) => [
        one.getAttribute("href") ?? "",
        (one as HTMLElement).dataset.ref ?? "",
      ],
    );
    expect(opens.filter((to) => to.includes(COS_CONVERSATION))).toEqual([]);
    expect(opens.filter((to) => to.includes(COS))).toEqual([]);
  },
);

test("today's design still lists the coordinator's proactivity on Routines", async () => {
  redesign = false;
  try {
    drawAt("/", () => <ProactivityPointer />);
    await waitFor(
      () => {
        const text = document.body.textContent ?? "";
        expect(text).toContain("Sales's proactivity");
        expect(text).toContain("Chief of Staff's proactivity");
      },
      { timeout: 4000 },
    );
    const links = [...document.body.querySelectorAll("a")].map((a) =>
      a.getAttribute("href"),
    );
    expect(links).toContain(`/bots/${COS}/proactivity`);
  } finally {
    redesign = true;
  }
});

test("what the coordinator found is from Checks across Bots, and opens the finding", async () => {
  drawAt("/", () => <InboxRows />);
  await waitFor(
    () =>
      expect(document.body.textContent ?? "").toContain("Checks across Bots"),
    { timeout: 4000 },
  );
  const row = [...document.body.querySelectorAll("article")].find((one) =>
    one.textContent?.includes("Renewals slipped"),
  );
  expect(
    [...(row?.querySelectorAll("a") ?? [])].map((a) => a.getAttribute("href")),
  ).toContain("/inbox/findings/find_cos");
});

/*
 * Seen in real use: a finding's page named the coordinator's Bot "Chief of Staff" until the rule's answer came,
 * which is read after the page's first content. The page names no Bot until it has that answer.
 */
test("a finding the coordinator raised never says Chief of Staff, even while its state is on the way", async () => {
  let release = () => {};
  chiefHeld = new Promise<void>((done) => {
    release = done;
  });
  try {
    // The design is known before the page draws, as its route makes sure.
    await queryClient.ensureQueryData(redesignQueryOptions());
    drawAt("/", () => <FindingPage itemId={FOUND.id} />);
    // The finding and the Bot list are in; the coordinator's state is not.
    await waitFor(
      () => {
        expect(
          queryClient.getQueryData(checkInItemQueryOptions(FOUND.id).queryKey),
        ).toBeDefined();
        expect(
          queryClient.getQueryData(agentListQueryOptions().queryKey),
        ).toBeDefined();
      },
      { timeout: 4000 },
    );
    await settleReactWork();
    expect(document.body.textContent ?? "").not.toContain("Chief of Staff");
    release();
    await waitFor(
      () =>
        expect(document.body.textContent ?? "").toContain(
          "Renewals slipped across two Bots",
        ),
      { timeout: 4000 },
    );
    const said = document.body.textContent ?? "";
    expect(said).toContain(CHECKS_FROM);
    expect(said).not.toContain("Chief of Staff");
  } finally {
    release();
    chiefHeld = undefined;
  }
});

/*
 * The list leaves the coordinator's Bot out, never the person's work: a routine that Bot runs is
 * listed in Routines for all Bots, in a group from "Checks across Bots" that opens no Bot, beside the
 * person's own Bots' groups, each opening its Bot's Routines (seen in real use: a
 * hidden owner's routines were listed nowhere).
 */
test("Routines for all Bots lists the coordinator's routine, from Checks across Bots", async () => {
  drawAt("/", () => (
    <Shell>
      <AllRoutinesView chat={null} />
    </Shell>
  ));
  const group = (name: string) =>
    [...document.body.querySelectorAll("section.plan-group")].find(
      (one) =>
        one.querySelector(".plan-group-name")?.textContent?.trim() === name,
    );
  await waitFor(
    () => {
      expect(group("Sales")).toBeDefined();
      expect(group("Checks across Bots")).toBeDefined();
    },
    { timeout: 4000 },
  );
  await settleReactWork();
  const checks = group("Checks across Bots") as HTMLElement;
  expect(checks.textContent).toContain("Morning review across Bots");
  // Its head is no control: the coordinator has no Bot to open. Each row opens its own view.
  expect(checks.querySelector(".plan-group-head")?.tagName).toBe("DIV");
  expect(group("Sales")?.querySelector(".plan-group-head")?.tagName).toBe(
    "BUTTON",
  );
  expect(document.body.textContent ?? "").not.toContain("Chief of Staff");
  // The box's examples are only for a person with nothing to list.
  expect(document.body.querySelector(".plan-empty")).toBeNull();
});

/*
 * A read of the coordinator's state that failed counts as answered, and reading it again never takes
 * a drawn list away. Each row of Routines for all Bots reads the rule too, and TanStack Query reads a
 * failed read again for each observer that mounts, putting it back in `pending`: the list hid itself
 * on every such read, which mounted its rows again, which read it again, so it never showed the
 * person's routines while the read failed.
 */
test("a list stays drawn while a coordinator state that failed is read again", async () => {
  chiefFails = true;
  let release = () => {};
  try {
    drawAt("/", () => (
      <Shell>
        <AllRoutinesView chat={null} />
      </Shell>
    ));
    const sales = () =>
      [...document.body.querySelectorAll("section.plan-group")].find(
        (one) =>
          one.querySelector(".plan-group-name")?.textContent?.trim() ===
          "Sales",
      );
    await waitFor(() => expect(sales()).toBeDefined(), { timeout: 4000 });
    // Read again, and held on its way, as a row that mounts or a reconnect reads it.
    chiefHeld = new Promise<void>((done) => {
      release = done;
    });
    await act(async () => {
      void queryClient.refetchQueries({ queryKey: chiefOfStaffKeys.state });
    });
    expect(queryClient.isFetching({ queryKey: chiefOfStaffKeys.state })).toBe(
      1,
    );
    expect(sales()).toBeDefined();
    release();
    await waitFor(
      () =>
        expect(
          queryClient.isFetching({ queryKey: chiefOfStaffKeys.state }),
        ).toBe(0),
      { timeout: 4000 },
    );
    expect(sales()).toBeDefined();
  } finally {
    release();
    chiefHeld = undefined;
    chiefFails = false;
  }
});

/**
 * The files of the new design that draw the person's Bots or conversations, each reading the one
 * rule (lib/chief-of-staff/coordinator.ts, on shared/coordinator.ts) directly or through the hook
 * every list of its kind reads. A new list joins here.
 */
const READERS: [string, RegExp][] = [
  ["components/redesign-shell/bot-rail/rail-model.ts", /useListedBot\(/],
  ["components/redesign-shell/bot-rail/phone-bot-list.tsx", /useListedBot\(/],
  [
    "components/redesign-shell/subthread-list/use-subthreads.ts",
    /useListedBot\(/,
  ],
  [
    "components/redesign-shell/subthread-list/subthread-list.tsx",
    /useSubthreads\(/,
  ],
  ["components/navigation/command-menu.tsx", /useListedBot\(/],
  ["components/navigation/command-menu.tsx", /useBotPicks\(/],
  ["components/agents/bot-typeahead.tsx", /useListedBot\(/],
  // Every Bot picker draws BotTypeahead, whose list is useBotPicks, which reads the rule.
  ["components/agents/bot-typeahead.tsx", /picks = useBotPicks\(/],
  ["components/channels/move-conversation-dialog.tsx", /<BotTypeahead/],
  ["components/channels/composer/bot-switcher.tsx", /<BotTypeahead/],
  [
    "components/settings-tools/offer-conversation-move-card.tsx",
    /<BotTypeahead/,
  ],
  ["components/agents/handoff-panel.tsx", /<BotTypeahead/],
  ["components/artifacts/comments/send-to-bot.tsx", /<BotTypeahead/],
  [
    "components/artifacts/page-consent/page-consent-dialog.tsx",
    /useBotPicks\(/,
  ],
  ["components/channels/group-people.tsx", /useListedBots\(/],
  ["components/shared-conversation/people-panel.tsx", /useListedBots\(/],
  ["components/channels/channel-chat.tsx", /useListedBot\(/],
  ["components/bots/bot-roster.tsx", /useListedBot\(/],
  ["components/bot-settings/explore-bots.tsx", /useListedBot\(/],
  ["routes/_authed/_app/index.tsx", /useListedBots?\(/],
  ["routes/_authed/_app/channel/new.tsx", /useListedBots\(/],
  ["components/inbox/row.tsx", /useListedBot\(/],
  ["components/planning/all-routines-view.tsx", /useListedBot\(/],
  ["components/routines/proactivity-pointer.tsx", /useListedBot\(/],
  ["components/routines/routine-box.tsx", /useListedBots\(/],
  // Pages, as the command menu and every frame list them: the Inbox, never the Chief of Staff.
  ["lib/navigation.ts", /newDesignNavigation\(/],
  ["components/inbox/finding-page.tsx", /useListedBot\(/],
];

test.each(READERS)("%s reads the one rule", (file, reads) => {
  const source = readFileSync(join(import.meta.dir, "..", "src", file), "utf8");
  expect(source).toMatch(reads);
});
