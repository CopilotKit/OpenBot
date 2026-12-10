/**
 * Proactivity 2 on the phone: the Tasks tab lists what the web app's Tasks tab lists, in the same three parts with Now
 * first; a swiped-away item can be brought back until Undo goes and comes back if the hide fails; a Now push opens its
 * item and the morning brief's push opens the Chief of Staff's conversation; and every screen is reachable. The
 * screens need a phone, so where they are wired, their source is read.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { notificationDestination } from "../src/links";
import { createPendingHides, UNDO_MS } from "../src/pending-hide";
import { proactiveLine, watchesLine } from "../src/proactivity";
import {
  appsOf,
  lookLine,
  looksOf,
  morningBriefOf,
  offers,
  taskListOf,
  wakeEventLine,
  wakeEventsOf,
  wokeByWords,
} from "../src/proactivity-contracts";
import {
  buildTaskList,
  needsYouCount,
  sectionHeading,
  type TaskLike,
} from "../src/task-list";

const source = (...parts: string[]) =>
  readFileSync(join(import.meta.dir, "..", ...parts), "utf8");

const NOW = new Date("2026-12-09T15:00:00");
const at = (hours: number) =>
  new Date(`2026-12-09T${String(hours).padStart(2, "0")}:00:00`).toISOString();

const task = (over: Partial<TaskLike> & { id: string }): TaskLike => ({
  botId: "bot_sales",
  status: "working",
  createdAt: at(9),
  updatedAt: at(9),
  resolvedAt: null,
  suggestionId: null,
  ...over,
});

const records = {
  approvals: [
    {
      id: "ap_1",
      status: "pending",
      createdAt: at(8),
      action: { botId: "bot_sales" },
    },
    {
      id: "ap_old",
      status: "approved",
      createdAt: at(7),
      action: { botId: "bot_sales" },
    },
  ],
  questions: [{ id: "q_1", botId: "bot_ops", createdAt: at(10) }],
  items: [
    { id: "ci_today", botId: "bot_sales", status: "open", createdAt: at(11) },
    {
      id: "ci_now",
      botId: "bot_ops",
      status: "open",
      createdAt: at(6),
      speed: "now",
    },
    { id: "ci_started", botId: "bot_ops", status: "started", createdAt: at(5) },
  ],
  tasks: [
    task({ id: "t_working", status: "working" }),
    task({ id: "t_reply", status: "needs_reply" }),
    task({
      id: "t_done_today",
      status: "resolved",
      resolvedAt: at(12),
      updatedAt: at(12),
    }),
    task({
      id: "t_done_before",
      status: "resolved",
      resolvedAt: "2026-12-01T12:00:00.000Z",
      updatedAt: "2026-12-01T12:00:00.000Z",
    }),
    task({ id: "t_new_status", status: "thinking_hard" }),
  ],
};
const keys = (entries: { key: string }[]) => entries.map((one) => one.key);

describe("the Tasks tab lists what the web app's Tasks tab lists", () => {
  test("Needs you, Being handled and Done, with Now first and nothing that no longer waits", () => {
    const list = buildTaskList(records, null, NOW);
    expect(keys(list.needs_you)).toEqual([
      // Now first, whatever it is.
      "item:ci_now",
      // Then what blocks a Bot: approvals, questions, items, then the tasks that wait on the person.
      "approval:ap_1",
      "question:q_1",
      "item:ci_today",
      "task:t_reply",
      // A status this app doesn't know is still shown, as the person's.
      "task:t_new_status",
    ]);
    expect(keys(list.being_handled)).toEqual(["task:t_working"]);
    // Only today's: one done last week is history, not a task.
    expect(keys(list.done)).toEqual(["task:t_done_today"]);
    expect(list.needs_you[0]?.speed).toBe("now");
    // The tab's badge counts Needs you and nothing else.
    expect(needsYouCount(list)).toBe(6);
    expect(sectionHeading("needs_you", 6)).toBe("Needs you · 6");
  });

  test("where the server ranks the list, its parts, speeds and order win, and a value it adds later reads safely", () => {
    const list = buildTaskList(
      records,
      [
        { kind: "task", id: "t_working", state: "needs_you", speed: "now" },
        { kind: "question", id: "q_1", state: "needs_you" },
        { kind: "approval", id: "ap_1", state: "needs_you", speed: "today" },
        // A part from a newer server: read as Needs you, so nothing that may wait on the person is hidden.
        { kind: "item", id: "ci_today", state: "snoozed", speed: "soon" },
        { kind: "task", id: "t_reply", state: "being_handled" },
      ],
      NOW,
    );
    expect(keys(list.needs_you)).toEqual([
      // The server's Now goes first, then the server's own order, then what its list didn't name yet.
      "task:t_working",
      "item:ci_now",
      "question:q_1",
      "approval:ap_1",
      "item:ci_today",
      "task:t_new_status",
    ]);
    expect(keys(list.being_handled)).toEqual(["task:t_reply"]);
    expect(
      list.needs_you.find((one) => one.key === "item:ci_today")?.speed,
    ).toBe("today");
  });

  test("the server's answers are read tolerantly: an entry it can't read is dropped, never the list", () => {
    expect(taskListOf(null)).toEqual([]);
    expect(
      taskListOf({
        entries: [
          { kind: "item", id: "ci_1", state: "needs_you", speed: "now" },
          { kind: "item", id: 7, state: "needs_you" },
          "nonsense",
        ],
      }),
    ).toEqual([{ kind: "item", id: "ci_1", state: "needs_you", speed: "now" }]);
    expect(
      looksOf(
        { looks: [{ id: "l1", at: at(9), reads: [{ app: "Gmail" }] }, {}] },
        "bot_sales",
      ),
    ).toEqual([
      {
        id: "l1",
        botId: "bot_sales",
        at: at(9),
        wokeBy: "other",
        wokeByLabel: undefined,
        outcome: "other",
        raised: 0,
        why: undefined,
        cost: 0,
        reads: [],
      },
    ]);
    expect(wakeEventsOf({ events: [{ id: "e1" }] })).toEqual([
      { id: "e1", app: "", event: "", condition: "", enabled: true },
    ]);
  });

  test("the list is offered only where the server says so, and its badge is the tab's", () => {
    expect(offers({ taskList: true }, "taskList")).toBe(true);
    for (const deployment of [null, {}, { taskList: "yes" }, { taskList: 1 }])
      expect(offers(deployment, "taskList")).toBe(false);
    expect(source("src", "waiting-count.ts")).toContain("needsYouCount(");
    const tabs = source("app", "(tabs)", "_layout.tsx");
    expect(tabs).toContain(
      "<NativeTabs.Trigger.Label hidden>Tasks</NativeTabs.Trigger.Label>",
    );
    expect(tabs).toContain('name="(notifications)"');
  });
});

/** Timers the test moves by hand. */
function handTimers() {
  let next: { run: () => void; ms: number } | null = null;
  return {
    timers: {
      set: (run: () => void, ms: number) => {
        next = { run, ms };
        return next;
      },
      clear: (handle: unknown) => {
        if (handle === next) next = null;
      },
    },
    fire: () => {
      const due = next;
      next = null;
      due?.run();
      return due?.ms;
    },
  };
}

const settle = () => new Promise((done) => setTimeout(done, 0));

describe("swiping an item away", () => {
  test("hides it at once, sends nothing until Undo goes, and Undo brings it back unsent", async () => {
    const sent: string[] = [];
    const clock = handTimers();
    const hides = createPendingHides(
      async (id) => {
        sent.push(id);
      },
      () => {},
      clock.timers,
    );
    hides.hide({ id: "ci_1", title: "Reply to Acme" });
    expect(hides.snapshot().hidden).toEqual(["ci_1"]);
    expect(hides.snapshot().waiting?.title).toBe("Reply to Acme");
    hides.undo();
    expect(hides.snapshot()).toEqual({ waiting: null, hidden: [] });
    expect(clock.fire()).toBeUndefined();
    expect(sent).toEqual([]);

    hides.hide({ id: "ci_2", title: "Invoice 1042" });
    expect(clock.fire()).toBe(UNDO_MS);
    await settle();
    expect(sent).toEqual(["ci_2"]);
    // Kept off the list until the server's list no longer has it.
    expect(hides.snapshot().hidden).toEqual(["ci_2"]);
    hides.settled(new Set(["ci_9"]));
    expect(hides.snapshot().hidden).toEqual([]);
  });

  test("a second swipe sends the first, leaving the screen sends what waits, and a hide that fails comes back", async () => {
    const sent: string[] = [];
    const failed: unknown[] = [];
    const clock = handTimers();
    const hides = createPendingHides(
      async (id) => {
        sent.push(id);
        if (id === "ci_b") throw new Error("Couldn't hide it.");
      },
      (error) => failed.push(error),
      clock.timers,
    );
    hides.hide({ id: "ci_a", title: "A" });
    hides.hide({ id: "ci_b", title: "B" });
    expect(sent).toEqual(["ci_a"]);
    expect(hides.snapshot().waiting?.id).toBe("ci_b");
    hides.flush();
    await settle();
    expect(sent).toEqual(["ci_a", "ci_b"]);
    expect(hides.snapshot().hidden).toEqual(["ci_a"]);
    expect(failed).toHaveLength(1);
  });

  test("an item swipes right to Work on it and left to hide, and keeps Useful and Not useful", () => {
    const card = source("src", "components", "swipe-card.tsx");
    expect(card).toContain("ReanimatedSwipeable");
    // A screen reader reaches both without a swipe.
    expect(card).toContain('name: "accept"');
    expect(card).toContain('name: "dismiss"');
    const items = source("src", "check-ins.tsx");
    expect(items).toContain("export function SwipeItemRow(");
    expect(items).toContain("startItem(");
    expect(items).toContain('verdict: "useful"');
    expect(items).toContain('pathname: "/item-feedback"');
    for (const screen of ["approvals.tsx", "bot-proactivity.tsx"]) {
      const text = source("app", screen);
      expect(text).toContain("<SwipeItemRow");
      expect(text).toContain("<UndoBar");
    }
  });
});

describe("a push opens the one thing it is about", () => {
  test("a Now push opens its item, as the server builds it, and an older app still opens its list", () => {
    // What server/src/delivery/push.ts sends for an attention ping about one item.
    const data = {
      kind: "attention",
      url: "openbotmobile://needs-you",
      itemId: "ci_now",
      link: "openbotmobile://check-in-item?itemId=ci_now",
    };
    expect(notificationDestination(data)).toEqual({
      pathname: "/check-in-item",
      params: { itemId: "ci_now" },
    });
    expect(notificationDestination({ url: data.url })).toEqual({
      pathname: "/needs-you",
      params: {},
    });
  });

  test("a push can open Tasks at one item", () => {
    expect(
      notificationDestination({ link: "openbotmobile://tasks?itemId=ci_now" }),
    ).toEqual({ pathname: "/approvals", params: { itemId: "ci_now" } });
    expect(notificationDestination({ link: "openbotmobile://tasks" })).toEqual({
      pathname: "/approvals",
      params: {},
    });
    for (const link of [
      "openbotmobile://tasks?itemId=ci_now&next=https://evil.example",
      "openbotmobile://tasks?other=1",
    ])
      expect(notificationDestination({ link })).toBeNull();
  });

  test("the morning brief opens the Chief of Staff's conversation, by id or by name", () => {
    expect(
      notificationDestination({
        kind: "brief",
        url: "openbotmobile://conversation?channelId=conv_cos",
      }),
    ).toEqual({ pathname: "/conversation", params: { channelId: "conv_cos" } });
    expect(
      notificationDestination({
        kind: "brief",
        url: "openbotmobile://needs-you",
        link: "openbotmobile://chief-of-staff",
      }),
    ).toEqual({ pathname: "/chief-of-staff-chat", params: {} });
    expect(
      notificationDestination({ link: "openbotmobile://chief-of-staff?x=1" }),
    ).toBeNull();
    // The screen it opens goes on to the conversation itself.
    expect(source("app", "chief-of-staff-chat.tsx")).toContain(
      'pathname: "/conversation"',
    );
  });
});

describe("a Bot's Proactivity at a phone's size", () => {
  test("has the web tab's sections, in its order", () => {
    const screen = source("app", "bot-proactivity.tsx");
    const titles = [
      'title="Status"',
      'title="Reports to"',
      'title="What it watches"',
      'title="When it looks"',
      "title={`What it raised",
      'title="What it has learned"',
      'title="Recent looks"',
    ];
    const places = titles.map((title) => screen.indexOf(title));
    for (const place of places) expect(place).toBeGreaterThan(-1);
    expect([...places].sort((a, b) => a - b)).toEqual(places);
    // Events and looks are asked of a server only where it offers them.
    expect(screen).toContain('offers(deployment.data, "proactivityEvents")');
    expect(screen).toContain('offers(deployment.data, "proactivityActivity")');
  });

  test("says its status, what it watches, its events and its looks in plain words", () => {
    expect(proactiveLine(false, false, 60)).toBe(
      "Off. It doesn't look until you turn it on.",
    );
    expect(proactiveLine(true, true)).toBe(
      "Looks on your Chief of Staff's schedule and tells you when something needs you.",
    );
    expect(watchesLine({ subject: " ", focus: "" })).toEqual({
      title: "Everything it can read",
    });
    expect(
      wakeEventLine({
        id: "e1",
        app: "Gmail",
        event: "An email arrives",
        condition: "It's a customer complaint",
        enabled: true,
      }),
    ).toEqual({
      title: "Gmail: An email arrives",
      description: "Only if it's a customer complaint",
    });
    expect(wokeByWords({ wokeBy: "event", wokeByLabel: "Gmail" })).toBe(
      "Event: Gmail",
    );
    expect(wokeByWords({ wokeBy: "something_new" })).toBe("Woken");
    expect(
      lookLine({
        id: "l1",
        botId: "b",
        at: at(9),
        wokeBy: "schedule",
        outcome: "raised",
        raised: 2,
        cost: 1,
        reads: [
          { app: "Gmail", count: 14 },
          { app: "Slack", count: 3 },
        ],
      }),
    ).toBe("Raised 2 · Read Gmail 14, Slack 3 · 1 look");
  });
});

describe("the Chief of Staff on the phone", () => {
  test("its settings sit under Account, and the Tasks tab opens its conversation", () => {
    expect(source("app", "(tabs)", "(account)", "account.tsx")).toContain(
      'router.push("/chief-of-staff")',
    );
    expect(source("app", "(tabs)", "(notifications)", "_layout.tsx")).toContain(
      'router.push("/chief-of-staff-chat")',
    );
    const layout = source("app", "_layout.tsx");
    for (const name of ["chief-of-staff-chat", "learned-note"])
      expect(layout).toContain(`name="${name}"`);
  });

  test("the morning brief and the apps show only where the server sends them", () => {
    expect(morningBriefOf({})).toBeNull();
    expect(morningBriefOf({ morningBrief: { enabled: "yes" } })).toBeNull();
    expect(morningBriefOf({ morningBrief: { enabled: true } })).toEqual({
      enabled: true,
      time: "08:00",
    });
    expect(appsOf({})).toBeNull();
    expect(
      appsOf({
        apps: [
          { id: "gmail", name: "Gmail", enabled: true },
          { id: 3 },
          { id: "slack", enabled: false },
        ],
      }),
    ).toEqual([
      { id: "gmail", name: "Gmail", enabled: true },
      { id: "slack", name: "slack", enabled: false },
    ]);
    const screen = source("app", "chief-of-staff.tsx");
    expect(screen).toContain("<BriefAndApps");
    expect(screen).toContain('pathname: "/learned-note"');
  });
});
