import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { CHIEF_OF_STAFF_DEFAULT } from "@openbot/shared/chief-of-staff-schedule";
import { QueryClientProvider } from "@tanstack/react-query";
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
import type { ReactNode } from "react";
import { MorningBriefRow } from "@/components/chief-of-staff/morning-brief-row";
import { ChiefOfStaffNavBadge } from "@/components/chief-of-staff/needs-you-count";
import { ChiefOfStaffTasks } from "@/components/chief-of-staff/tasks-tab";
import { NeedsYouStrip } from "@/components/needs-you/strip";
import { MorningBriefCard } from "@/components/tasks-list/morning-brief-card";
import type {
  MorningBrief,
  MorningBriefSettings,
  TaskListEntry,
  TaskListPage,
} from "@/lib/api/generated/model";
import { groupTasksList } from "@/lib/tasks-list/groups";
import { queryClient } from "@/query-client";
import { problemResponse, type SentRequest, sentRequest } from "./bots-api";
import { ORGANIZATION_PATH } from "./schedules-api";
import { settleReactWork } from "./settle-react-work";

/*
 * The Tasks list where a person meets it outside the Chief of Staff's own Tasks tab (Proactivity 2,
 * slice S4): the Bots page's Needs you strip, which says how many things need the person and opens
 * the Tasks tab; the morning brief's card in the Chief of Staff's conversation, read by its id as it
 * stands now, so a reload shows what was done since; and the morning brief's row, on or off and when.
 * The server is faked at the HTTP edge with the answers api/openapi/tasks.yaml gives.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const PEOPLE = `${ORGANIZATION_PATH}/people/me`;

const SALES = { id: "sales", name: "Sales", avatarSeed: null, role: "holder" };
const SUPPORT = {
  id: "support",
  name: "Support",
  avatarSeed: null,
  role: "holder",
};
const CHIEF = { id: "cos", name: "Chief of Staff", avatarSeed: null };

function entry(given: Partial<TaskListEntry> & { id: string }): TaskListEntry {
  return {
    kind: "item",
    sourceId: given.id,
    state: "needs_you",
    speed: "today",
    rank: 1,
    title: given.id,
    detail: null,
    ask: "Decision",
    bots: [SALES],
    taskId: null,
    conversationId: null,
    link: null,
    sourceApp: null,
    waitingOn: null,
    looksDone: null,
    returnedAt: null,
    raisedAt: "2026-12-09T07:00:00Z",
    updatedAt: "2026-12-09T07:00:00Z",
    doneAt: null,
    ...given,
  };
}

/** The server: answers what the contract answers, and records every request. */
function serving(answers: {
  list?: TaskListPage;
  brief?: MorningBrief | null;
  settings?: MorningBriefSettings;
}) {
  const sent: SentRequest[] = [];
  let settings = answers.settings;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = sentRequest(input, init);
    sent.push(request);
    const path = request.path.split("?")[0];
    if (path === `${PEOPLE}/task-list` && answers.list)
      return Response.json(answers.list);
    if (path?.startsWith(`${PEOPLE}/morning-briefs/`)) {
      if (!answers.brief)
        return Response.json(
          {
            type: "about:blank",
            title: "Not found",
            status: 404,
            code: "NOT_FOUND",
          },
          {
            status: 404,
            headers: { "content-type": "application/problem+json" },
          },
        );
      return Response.json(answers.brief);
    }
    if (path === `${PEOPLE}/morning-brief` && settings) {
      if (request.method === "PATCH") {
        settings = {
          ...settings,
          ...(request.body as Partial<MorningBriefSettings>),
        };
        return Response.json(settings);
      }
      return Response.json(settings);
    }
    return problemResponse(404, "not served");
  }) as typeof fetch;
  return sent;
}

/** One component in the app's router and query client, as a screen draws it. */
async function draw(children: ReactNode) {
  const rootRoute = createRootRoute({ component: () => children });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
}

test("the Bots page's strip says how many things need you, the first by name, and opens the Tasks tab", async () => {
  serving({
    list: {
      entries: [
        entry({
          id: "approval:1",
          title: "Send the Acme renewal",
          speed: "now",
          bots: [SUPPORT],
        }),
        entry({ id: "item:2", title: "Pick a venue", rank: 2 }),
        entry({ id: "item:3", title: "Read the Q4 numbers", rank: 3 }),
        entry({ id: "task:4", state: "being_handled", rank: 4 }),
      ],
      counts: { needsYou: 3, beingHandled: 1, done: 0, now: 1 },
      nextCursor: null,
    },
  });
  const view = await draw(<NeedsYouStrip />);
  const strip = await view.findByRole("link", {
    name: "3 things need you. Open Tasks",
  });
  expect(strip.getAttribute("href")).toBe("/chief-of-staff/tasks");
  // The Now count says what can't wait, in the scheme's color for what needs the person.
  expect(within(strip).getByText("1 now").className).toContain("bg-warning/10");
  // The first by name, as the list ranks them, then how many more: one plus two is the three above.
  expect(strip.querySelector("[data-slot=item-description]")?.textContent).toBe(
    "Send the Acme renewal · and 2 more",
  );
});

test("the strip draws nothing while nothing needs you", async () => {
  const sent = serving({
    list: {
      entries: [entry({ id: "task:4", state: "being_handled" })],
      counts: { needsYou: 0, beingHandled: 1, done: 0, now: 0 },
      nextCursor: null,
    },
  });
  const view = await draw(<NeedsYouStrip />);
  await waitFor(() =>
    expect(sent.some((one) => one.path.includes("/task-list"))).toBe(true),
  );
  await settleReactWork();
  expect(view.queryByRole("link")).toBeNull();
});

const BRIEF: MorningBrief = {
  id: "brief_1",
  botId: "cos",
  conversationId: "conv_cos",
  localDate: "2026-12-09",
  summary:
    "A quiet morning: one decision on Acme, and Support is on the refunds.",
  counts: { needsYou: 2, beingHandled: 1, done: 0, now: 1 },
  needsYou: [
    {
      entryId: "approval:1",
      title: "Send the Acme renewal",
      speed: "now",
      bots: [
        { ...CHIEF, role: "holder" },
        { ...SALES, role: "origin" },
      ],
      firstStep: "Hi Dana, the renewal is attached. Can you sign by Friday?",
      current: entry({
        id: "approval:1",
        title: "Send the Acme renewal",
        speed: "now",
        conversationId: "conv_sales",
        bots: [
          { ...CHIEF, role: "holder" },
          { ...SALES, role: "origin" },
        ],
      }),
    },
    {
      entryId: "item:2",
      title: "Pick a venue",
      speed: "today",
      bots: [SALES],
      firstStep:
        "Two venues fit: the Hall on the 14th or the Loft on the 15th.",
      // Done since the brief: it reads Done, and its drafted step is put away.
      current: entry({
        id: "item:2",
        title: "Pick a venue",
        state: "done",
        doneAt: "2026-12-09T09:00:00Z",
      }),
    },
  ],
  beingHandled: [
    {
      entryId: "task:3",
      title: "Refund the three duplicate charges",
      speed: "today",
      bots: [SUPPORT],
      firstStep: null,
      current: entry({
        id: "task:3",
        title: "Refund the three duplicate charges",
        state: "being_handled",
        bots: [SUPPORT],
      }),
    },
    {
      entryId: "task:5",
      title: "Chase the late invoice",
      speed: "today",
      bots: [SUPPORT],
      firstStep: null,
      // No longer on the list: it doesn't wait on anyone, so it is Done.
      current: null,
    },
  ],
  createdAt: "2026-12-09T08:01:00Z",
};

test("the morning brief's card says the day, what needs you with the step drafted for you, and what is being handled", async () => {
  serving({ brief: BRIEF });
  const view = await draw(<MorningBriefCard briefId="brief_1" />);
  const card = (await view.findByText(BRIEF.summary)).closest(
    "[data-slot=morning-brief-card]",
  ) as HTMLElement;
  expect(card.getAttribute("data-state")).toBe("posted");
  const parts = within(card);
  expect(parts.getByText("Morning brief")).toBeTruthy();
  const needsYou = within(parts.getByRole("region", { name: "Needs you" }));
  // Now first, with its badge, the Bots it came from, the step drafted for review, and Open.
  const acme = card.querySelector("[data-entry='approval:1']") as HTMLElement;
  expect(within(acme).getByText("Now")).toBeTruthy();
  expect(within(acme).getByText("Chief of Staff, from Sales")).toBeTruthy();
  expect(
    within(acme).getByText(BRIEF.needsYou[0]?.firstStep ?? ""),
  ).toBeTruthy();
  expect(
    within(acme).getByRole("button", { name: "Open" }).getAttribute("href"),
  ).toBe("/channel/conv_sales");
  // Done since: it is under Done, not Needs you, says so, offers nothing, and its draft is put away.
  const done = parts.getByRole("region", { name: "Done" });
  const venue = done.querySelector("[data-entry='item:2']") as HTMLElement;
  expect(venue.getAttribute("data-state")).toBe("done");
  expect(within(venue).getByRole("status").textContent).toBe("Done");
  expect(within(venue).queryByRole("button")).toBeNull();
  expect(card.textContent).not.toContain(BRIEF.needsYou[1]?.firstStep ?? "");
  expect(needsYou.queryByText("Pick a venue")).toBeNull();
  // One gone from the list is Done too.
  const gone = done.querySelector("[data-entry='task:5']") as HTMLElement;
  expect(gone.getAttribute("data-state")).toBe("cleared");
  // Being handled, by which Bot; and the way to the whole list.
  const handled = within(parts.getByRole("region", { name: "Being handled" }));
  expect(handled.getByText("Refund the three duplicate charges")).toBeTruthy();
  expect(
    parts.getByRole("button", { name: "Open Tasks" }).getAttribute("href"),
  ).toBe("/chief-of-staff/tasks");
});

/*
 * Found on the test box (10 Dec 2026): 16 things needed Marcus and his brief named 8, with nothing to
 * say the other 8 were there. A brief names the top of the Tasks list and says how many more need the
 * person, from its counts of the whole list when it was posted.
 */
test("the morning brief's card says how many more need you than it names, and nothing when it names them all", async () => {
  serving({
    brief: {
      ...BRIEF,
      id: "brief_more",
      counts: { ...BRIEF.counts, needsYou: 9 },
    },
  });
  const view = await draw(<MorningBriefCard briefId="brief_more" />);
  const card = (await view.findByText(BRIEF.summary)).closest(
    "[data-slot=morning-brief-card]",
  ) as HTMLElement;
  // It named 2 of the 9.
  expect(
    card.querySelector("[data-slot=morning-brief-more]")?.textContent,
  ).toBe("7 more need you");
  view.unmount();

  serving({ brief: BRIEF });
  const all = await draw(<MorningBriefCard briefId="brief_1" />);
  const named = (await all.findByText(BRIEF.summary)).closest(
    "[data-slot=morning-brief-card]",
  ) as HTMLElement;
  expect(named.querySelector("[data-slot=morning-brief-more]")).toBeNull();
});

test("the strip, the brief's card, the Tasks tab, the menu's count and the Tasks list count the same things as needing you, never a done one", async () => {
  // One list: three that need the person (one can't wait, one with a title too long for a line),
  // one a Bot is on, and one the person finished, which waits on nobody. More than the strip names.
  const LONG =
    "Send the Acme renewal to Dana before her Friday board meeting, with the revised seat count";
  const list = [
    entry({ id: "approval:1", title: LONG, speed: "now", rank: 1 }),
    entry({ id: "item:2", title: "Pick a venue", rank: 2 }),
    entry({ id: "question:3", title: "Which plan for Fernhill?", rank: 3 }),
    // Task 8's run asked the person a question since the brief: the list shows the question in the
    // task's place (found in dogfooding, 11 Dec 2026: the brief called the task Done).
    entry({
      id: "question:9",
      kind: "question",
      ask: "question",
      title: "Which quarter should the forecast cover?",
      taskId: "8",
      conversationId: "conv_forecast",
      rank: 4,
    }),
    // A run outside any task paused at its limit, asking whether to keep going. A card's id is opaque.
    entry({
      id: "card:conv_scan:call_10",
      kind: "card",
      ask: "question",
      speed: "now",
      title: "Keep going with the competitor scan?",
      conversationId: "conv_scan",
      rank: 5,
    }),
    entry({ id: "task:4", title: "Refunds", state: "being_handled", rank: 6 }),
    entry({
      id: "item:5",
      title: "Read the Q4 numbers",
      state: "done",
      doneAt: "2026-12-09T09:00:00Z",
      rank: 7,
    }),
  ];
  /** An entry the brief named, read now: `standing` is what stands for it on the list now. */
  const named = (id: string, standing = id) => {
    const one = list.find((each) => each.id === standing) as TaskListEntry;
    return {
      entryId: id,
      title: one.title,
      speed: one.speed,
      bots: one.bots,
      firstStep: null,
      current: one,
    };
  };
  serving({
    list: {
      entries: list,
      counts: { needsYou: 5, beingHandled: 1, done: 1, now: 2 },
      nextCursor: null,
    },
    // The brief named the Q4 numbers under Needs you this morning; the person has read them since.
    // It named task 8 as a task; its Bot now waits on the person's answer.
    brief: {
      ...BRIEF,
      needsYou: [
        named("approval:1"),
        named("item:2"),
        named("question:3"),
        named("task:8", "question:9"),
        named("card:conv_scan:call_10"),
        named("item:5"),
      ],
      beingHandled: [named("task:4")],
    },
  });

  const tasks = groupTasksList(list);
  expect(tasks.needsYou.map((one) => one.id)).toEqual([
    "approval:1",
    "item:2",
    "question:3",
    "question:9",
    "card:conv_scan:call_10",
  ]);
  expect(tasks.now).toBe(2);

  const view = await draw(
    <>
      <NeedsYouStrip />
      <MorningBriefCard briefId="brief_1" />
      <ChiefOfStaffNavBadge />
      <ChiefOfStaffTasks page={{ chiefOfStaff: null, off: null }} />
    </>,
  );

  // The strip: its headline is the Tasks list's count, and the name it shows plus "and N more" is too.
  const strip = await view.findByRole("link", {
    name: `${tasks.needsYou.length} things need you. Open Tasks`,
  });
  expect(within(strip).getByText(`${tasks.now} now`)).toBeTruthy();
  expect(strip.querySelector("[data-slot=item-description]")?.textContent).toBe(
    `${LONG} · and ${tasks.needsYou.length - 1} more`,
  );

  // The card: Needs you counts and lists the same work, each by what stands for it on the list now
  // (task 8 by the question it asks); the finished one is under Done.
  const card = (await view.findByText(BRIEF.summary)).closest(
    "[data-slot=morning-brief-card]",
  ) as HTMLElement;
  const part = (name: string) => {
    const region = within(card).getByRole("region", { name });
    return {
      count: Number(region.querySelector("h3 span")?.textContent),
      ids: [...region.querySelectorAll("[data-entry]")].map((one) =>
        one.getAttribute("data-current"),
      ),
    };
  };
  expect(part("Needs you")).toEqual({
    count: tasks.needsYou.length,
    ids: tasks.needsYou.map((one) => one.id),
  });
  expect(part("Being handled")).toEqual({
    count: tasks.beingHandled.length,
    ids: tasks.beingHandled.map((one) => one.id),
  });
  expect(part("Done")).toEqual({
    count: tasks.done.length,
    ids: tasks.done.map((one) => one.id),
  });
  // The task its Bot waits on the person for says what it asks now, and opens where it is answered.
  const forecast = card.querySelector("[data-entry='task:8']") as HTMLElement;
  expect(forecast.getAttribute("data-state")).toBe("needs_you");
  expect(
    within(forecast).getByText("Which quarter should the forecast cover?"),
  ).toBeTruthy();
  expect(
    within(forecast).getByRole("button", { name: "Open" }).getAttribute("href"),
  ).toBe("/channel/conv_forecast");

  // The Chief of Staff's count in the main menu: the same number.
  const badge = view.container.querySelector(
    "[data-chief-of-staff-badge]",
  ) as HTMLElement;
  expect(Number(badge.textContent)).toBe(tasks.needsYou.length);

  // The Tasks tab: each section counts and lists the same entries, Done once it is shown.
  fireEvent.click(view.getByRole("button", { name: "Show done tasks" }));
  const section = (title: string) => {
    const heading = [
      ...view.container.querySelectorAll("[data-slot=page-section-title]"),
    ].find((one) => one.firstChild?.textContent === title);
    const region = heading?.closest("section") as HTMLElement;
    return {
      count: Number(
        region.querySelector("[data-slot=page-section-count]")?.textContent,
      ),
      ids: [...region.querySelectorAll("[data-slot=task-list-entry]")].map(
        (one) => one.getAttribute("data-entry"),
      ),
    };
  };
  expect(section("Needs you")).toEqual({
    count: tasks.needsYou.length,
    ids: tasks.needsYou.map((one) => one.id),
  });
  expect(section("Being handled")).toEqual({
    count: tasks.beingHandled.length,
    ids: tasks.beingHandled.map((one) => one.id),
  });
  expect(section("Done")).toEqual({
    count: tasks.done.length,
    ids: tasks.done.map((one) => one.id),
  });
});

/** Every line of words a card shows, as a person reads them, in order. */
function linesOf(card: HTMLElement): string[] {
  return [...card.querySelectorAll("p, h3, li")]
    .map((line) => (line.textContent ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/*
 * ONE STATEMENT, NO ECHO. Found in dogfooding (11 Dec 2026, Sam's and Alex's briefs): the Chief of
 * Staff's read said nothing needed them, and the card said "Nothing needs you this morning." again
 * under it. A quiet brief is its read alone; the empty Needs you part is left out.
 */
test("a quiet brief says it once: its read, with no empty Needs you part under it", async () => {
  serving({
    brief: {
      ...BRIEF,
      id: "brief_quiet",
      summary:
        "Nothing new needs you this morning. Your Personal Assistant has no open items.",
      counts: { needsYou: 0, beingHandled: 0, done: 0, now: 0 },
      needsYou: [],
      beingHandled: [],
    },
  });
  const view = await draw(<MorningBriefCard briefId="brief_quiet" />);
  const card = await waitFor(() => {
    const drawn = view.container.querySelector(
      "[data-slot=morning-brief-card][data-state=posted]",
    ) as HTMLElement | null;
    if (!drawn) throw new Error("not drawn yet");
    return drawn;
  });
  expect(within(card).queryByRole("region", { name: "Needs you" })).toBeNull();
  const lines = linesOf(card);
  // No line is said twice, and no line restates another.
  expect(new Set(lines).size).toBe(lines.length);
  expect(
    lines.filter((line) => /needs you/i.test(line) && !/more need/i.test(line)),
  ).toHaveLength(1);
  // Open Tasks is still there to go to.
  expect(within(card).getByRole("button", { name: /Open Tasks/ })).toBeTruthy();
});

test("a brief with no read of its own still says nothing needs you, once", async () => {
  serving({
    brief: {
      ...BRIEF,
      id: "brief_unsaid",
      summary: "",
      counts: { needsYou: 0, beingHandled: 0, done: 0, now: 0 },
      needsYou: [],
      beingHandled: [],
    },
  });
  const view = await draw(<MorningBriefCard briefId="brief_unsaid" />);
  const card = await waitFor(() => {
    const drawn = view.container.querySelector(
      "[data-slot=morning-brief-card][data-state=posted]",
    ) as HTMLElement | null;
    if (!drawn) throw new Error("not drawn yet");
    return drawn;
  });
  const lines = linesOf(card);
  expect(new Set(lines).size).toBe(lines.length);
  expect(lines.filter((line) => /needs you/i.test(line))).toHaveLength(1);
});

test("a brief this OpenBot doesn't have draws nothing, and is asked for once", async () => {
  const sent = serving({ brief: null });
  const view = await draw(<MorningBriefCard briefId="brief_elsewhere" />);
  await waitFor(() =>
    expect(
      sent.filter((one) => one.path.includes("/morning-briefs/")),
    ).toHaveLength(1),
  );
  await settleReactWork();
  expect(
    view.container.querySelector("[data-slot=morning-brief-card]"),
  ).toBeNull();
});

const SETTINGS: MorningBriefSettings = {
  enabled: true,
  time: CHIEF_OF_STAFF_DEFAULT.briefTime,
  timeZone: "Europe/London",
  weekdays: [...CHIEF_OF_STAFF_DEFAULT.briefWeekdays],
  nextAt: "2026-12-10T08:00:00Z",
  lastAt: null,
  lastBriefId: null,
};

test("the morning brief's row turns it off and on, each saved at once with its own key", async () => {
  const sent = serving({ settings: SETTINGS });
  const view = await draw(<MorningBriefRow />);
  const toggle = await view.findByRole("switch", { name: "Morning brief" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");
  expect(
    view.getByRole("combobox", { name: "Morning brief time" }),
  ).toBeTruthy();
  fireEvent.click(toggle);
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Morning brief" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  // Off, there is no time to pick.
  expect(
    view.queryByRole("combobox", { name: "Morning brief time" }),
  ).toBeNull();
  fireEvent.click(view.getByRole("switch", { name: "Morning brief" }));
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Morning brief" })
        .getAttribute("aria-checked"),
    ).toBe("true"),
  );
  const writes = sent.filter((one) => one.method === "PATCH");
  expect(writes.map((one) => [one.path, one.body])).toEqual([
    [`${PEOPLE}/morning-brief`, { enabled: false }],
    [`${PEOPLE}/morning-brief`, { enabled: true }],
  ]);
  expect(new Set(writes.map((one) => one.key)).size).toBe(2);
  expect(writes.every((one) => Boolean(one.key))).toBe(true);
});

/*
 * Found on a test box: opening OpenBot on a cloud Mac set to UTC moved a person's zone, and their
 * 8:00 brief to midnight, with nothing said. The server no longer moves it. The row says so when this
 * device keeps another clock, and moves it only when the person says Update.
 */
test("a device on another zone is told so on the morning brief's row, and only Update moves the zone", async () => {
  localStorage.clear();
  const pacific = { ...SETTINGS, timeZone: "America/Los_Angeles" };
  const sent = serving({ settings: pacific });
  const view = await draw(<MorningBriefRow device="UTC" />);
  await view.findByRole("switch", { name: "Morning brief" });
  const update = await view.findByRole("button", { name: "Update" });
  // Nothing is written by opening the screen.
  expect(sent.filter((one) => one.method === "PATCH")).toEqual([]);
  fireEvent.click(update);
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Update" })).toBeNull(),
  );
  expect(
    sent
      .filter((one) => one.method === "PATCH")
      .map((one) => [one.path, one.body]),
  ).toEqual([[`${PEOPLE}/morning-brief`, { timeZone: "UTC" }]]);
  view.unmount();
});

test("Keep leaves the zone and hides the notice for that device; a device on the same clock is never asked", async () => {
  localStorage.clear();
  const pacific = { ...SETTINGS, timeZone: "America/Los_Angeles" };
  const sent = serving({ settings: pacific });
  const asked = await draw(<MorningBriefRow device="UTC" />);
  fireEvent.click(await asked.findByRole("button", { name: "Keep" }));
  await waitFor(() =>
    expect(asked.queryByRole("button", { name: "Update" })).toBeNull(),
  );
  asked.unmount();
  const again = await draw(<MorningBriefRow device="UTC" />);
  await again.findByRole("switch", { name: "Morning brief" });
  expect(again.queryByRole("button", { name: "Update" })).toBeNull();
  again.unmount();
  const home = await draw(<MorningBriefRow device="US/Pacific" />);
  await home.findByRole("switch", { name: "Morning brief" });
  expect(home.queryByRole("button", { name: "Update" })).toBeNull();
  expect(sent.filter((one) => one.method === "PATCH")).toEqual([]);
});

/*
 * A Bot the person can no longer use (its share taken by the admin's script, found with a customer on
 * 16 Dec 2026): the server leaves its items off the list and names it in `unavailable`. The Tasks tab
 * says which Bot, how many items, why and who to ask, in place, and lists the rest as before.
 */
test("the Tasks tab names a Bot the person can no longer use, why and who to ask, and lists the rest", async () => {
  const SENTENCE =
    "Sales Bot isn't shared with you any more. Ask Ana Ruiz to share it with you again.";
  serving({
    list: {
      entries: [entry({ id: "item:1", title: "Reply to Sam about the spec" })],
      counts: { needsYou: 1, beingHandled: 0, done: 0, now: 0 },
      nextCursor: null,
      unavailable: [
        {
          botId: "sales",
          botName: "Sales Bot",
          ownerName: "Ana Ruiz",
          reason: "unshared",
          sentence: SENTENCE,
          items: 2,
        },
      ],
    },
  });
  const view = await draw(
    <ChiefOfStaffTasks page={{ chiefOfStaff: null, off: null }} />,
  );
  // Named by its Bot, so a screen reader says which Bot it is about.
  const card = await view.findByRole("status", {
    name: "2 items from Sales Bot are off your list",
  });
  expect(card.getAttribute("data-reason")).toBe("unshared");
  expect(within(card).getByText(SENTENCE)).toBeTruthy();
  expect(view.getByText("Reply to Sam about the spec")).toBeTruthy();
  // Never the old sentence for every case.
  expect(
    view.queryByText(
      "This Bot or its conversation is no longer available to you.",
    ),
  ).toBeNull();
  view.unmount();
});

test("a server from before it says nothing of Bots the person lost", async () => {
  serving({
    list: {
      entries: [entry({ id: "item:1", title: "Reply to Sam about the spec" })],
      counts: { needsYou: 1, beingHandled: 0, done: 0, now: 0 },
      nextCursor: null,
    },
  });
  const view = await draw(
    <ChiefOfStaffTasks page={{ chiefOfStaff: null, off: null }} />,
  );
  await view.findByText("Reply to Sam about the spec");
  expect(
    view.container.querySelector("[data-slot=unavailable-bot]"),
  ).toBeNull();
  view.unmount();
});
