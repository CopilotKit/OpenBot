/**
 * Proactivity 2 on the phone: the Tasks tab lists what the web app's Tasks tab lists, in the same three parts with Now
 * first; a swiped-away item can be brought back until Undo goes and comes back if the hide fails; a Now push opens its
 * item and the morning brief's push opens the Chief of Staff's conversation; and every screen is reachable. The
 * screens need a phone, so where they are wired, their source is read.
 */
import { describe, expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";
import type {
  EventWakeUpList,
  MorningBriefSettings,
  ProactivityActivityPage,
  ProactivityLook,
  TaskListPage,
} from "../src/api/generated/model";
import { checksWords } from "../src/checks-words";
import { notificationDestination } from "../src/links";
import { createPendingHides, UNDO_MS } from "../src/pending-hide";
import {
  briefLine,
  briefPause,
  briefSummary,
  checksPause,
  itemConversationToOpen,
  lookLine,
  proactiveLine,
  wakeUpLine,
  wakeWords,
  watchesLine,
} from "../src/proactivity";
import { formatTime, zoneName } from "../src/shared-copy/tool-name";
import {
  buildTaskList,
  needsYouCount,
  type ServerEntry,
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
    // In the Inbox's words: the value stays `needs_you`.
    expect(sectionHeading("needs_you", 6)).toBe("For review · 6");
  });

  /** An entry as listTaskListEntries answers it, with only what a test changes said. */
  const entry = (
    kind: string,
    sourceId: string,
    rank: number,
    over: Partial<ServerEntry> = {},
  ): ServerEntry => ({
    kind,
    sourceId,
    state: "needs_you",
    speed: "today",
    rank,
    title: `${kind} ${sourceId}`,
    detail: null,
    ...over,
  });

  test("where the server ranks the list, its parts, speeds and order win, and a value it adds later reads safely", () => {
    const list = buildTaskList(
      records,
      {
        entries: [
          entry("task", "t_working", 1, { speed: "now" }),
          entry("question", "q_1", 2),
          entry("approval", "ap_1", 3),
          // A part and a speed from a newer server: read as Needs you and Today, so nothing that may wait is hidden.
          entry("item", "ci_today", 4, { state: "snoozed", speed: "soon" }),
          entry("task", "t_reply", 5, { state: "being_handled" }),
        ],
      },
      NOW,
    );
    expect(keys(list.needs_you)).toEqual([
      // The server's Now goes first, then the server's own rank, then what its list didn't name yet.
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

  test("the spec's own Tasks list reads as the server ranks it, and what the phone holds no record of is still listed", () => {
    const spec = parse(
      readFileSync(
        join(import.meta.dir, "..", "..", "api", "openapi", "tasks.yaml"),
        "utf8",
      ),
    );
    const page: TaskListPage =
      spec.components.examples.TaskListPageExample.value;
    // The page's approval is one the phone holds; its item, and a stalled hand-off, it doesn't.
    const handoff = entry("handoff", "ho_1", 4, {
      title: "Research Bot's hand-off to Sales Bot stalled",
      bots: [
        {
          id: "bot_research",
          name: "Research",
          avatarSeed: null,
          role: "holder",
        },
      ],
      conversationId: "conv_1",
    });
    const list = buildTaskList(
      {
        approvals: [
          {
            id: "appr_5d1c2b3a",
            status: "pending",
            createdAt: at(9),
            action: { botId: "agent_9b1c6f0e-7f0e-4c1e-9d55-2f4a8c1b6e21" },
          },
        ],
        questions: [],
        items: [],
        tasks: [],
      },
      { entries: [...page.entries, handoff], counts: page.counts },
      NOW,
    );
    expect(list.needs_you.map((one) => [one.kind, one.key, one.speed])).toEqual(
      [
        ["listed", "item:c1f0e7a2-3d4b-4c5e-9f60-1a2b3c4d5e6f", "now"],
        ["approval", "approval:appr_5d1c2b3a", "now"],
        // A scheduled check paused at its limit, with no conversation: listed with its run, to answer there.
        ["listed", "card:thread_7d2e:call_5b1f", "now"],
        ["listed", "handoff:ho_1", "today"],
      ],
    );
    const first = list.needs_you[0];
    expect(first?.kind === "listed" && first.record.title).toBe(
      "Approve the revised Acme contract before their 11:00 deadline",
    );
    const paused = list.needs_you[2];
    expect(paused?.kind === "listed" && paused.record.pausedRun?.id).toBe(
      "3f0c9a7e2b5d41c8a6e91d04b7f2c853",
    );
    // The badge says the server's count of the whole list, past the page the phone read.
    expect(needsYouCount(list)).toBe(page.counts.needsYou);
    expect(needsYouCount({ ...list, counts: undefined })).toBe(4);
    /*
     * What the person put off for Later waits and counts for nothing, as on the web's For review.
     * Red before: the tab counted it as one more thing waiting.
     */
    expect(
      needsYouCount({
        ...list,
        counts: { ...page.counts, needsYou: 5, later: 2 },
      }),
    ).toBe(3);
  });

  test("Proactivity 2 is read through the generated client, and an OpenBot from before each part is not an error", async () => {
    const queries = source("src", "queries.ts");
    expect(queries).toContain("listTaskListEntries(ORGANIZATION_ID, ME");
    expect(queries).toContain("listEventWakeUps(ORGANIZATION_ID, checkInId)");
    expect(queries).toContain("listProactivityActivity(ORGANIZATION_ID, ME");
    expect(queries).toContain("listChiefOfStaffApps(ORGANIZATION_ID, ME");
    expect(queries).toContain("getMorningBriefSettings(ORGANIZATION_ID, ME)");
    for (const read of [
      "serverTaskList: ()",
      "looks: (botId",
      "chiefOfStaffApps: ()",
      "morningBrief: ()",
    ]) {
      const from = queries.indexOf(read);
      expect(from).toBeGreaterThan(-1);
      expect(queries.slice(from, from + 900)).toMatch(
        /notOffered\(error, \[\s*"ORGANIZATION_NOT_FOUND"/,
      );
    }
    // Nothing of it is made by hand any more: the drafts are gone, and so is their place on the API's allow list.
    const screen = source("app", "chief-of-staff.tsx");
    expect(screen).toContain("updateMorningBriefSettings(ORGANIZATION_ID, ME");
    expect(screen).toContain("updateChiefOfStaffApps(ORGANIZATION_ID, ME");
    for (const draft of ["proactivity-contracts.ts", "proactivity-reads.ts"])
      expect(existsSync(join(import.meta.dir, "..", "src", draft))).toBe(false);
    expect(source("src", "waiting-count.ts")).toContain("needsYouCount(");
    // Today's counting tab is Tasks, its name hidden under its icon, at the Notifications route (src/tabs-model.ts).
    const { tabOf } = await import("../src/tabs-model");
    const tasks = tabOf(false, "(notifications)");
    expect(tasks.label).toBe("Tasks");
    expect(tasks.labelShown).toBe(false);
    expect(tasks.counts).toBe(true);
    expect(source("app", "(tabs)", "_layout.tsx")).toContain("tabsOf(on).map(");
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

  test("an item swipes left to hide, never right to work, and keeps Useful and Not useful", () => {
    const card = source("src", "components", "swipe-card.tsx");
    expect(card).toContain("ReanimatedSwipeable");
    // Only the left swipe: no swipe starts work (tests/with-packages/check-in-swipe.check.ts drives it).
    expect(card).not.toContain("renderLeftActions");
    // A screen reader reaches Hide and the card's buttons without a swipe.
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

/*
 * EACH ITEM ITS OWN CONVERSATION. Found in dogfooding, 18 Dec 2026, on this app: a person pressed one of their Chief of
 * Staff's items and landed on another's work, because every item went to the one conversation with that Bot. A started
 * item names the conversation made for it, and Open goes there and nowhere else.
 */
describe("a started item opens its own conversation", () => {
  const example = parse(source("..", "api", "openapi", "schedules.yaml"))
    .components.examples.CheckInItemWorkInConversationExample.value as {
    checkInItem: { status: string; conversationId?: string | null };
    conversation: { id: string };
  };

  test("Open goes to the conversation the server made for that item, as the spec's own example answers", () => {
    const item = example.checkInItem;
    expect(itemConversationToOpen(item)).toBe(example.conversation.id);
    // Already in it: nothing to open.
    expect(itemConversationToOpen(item, example.conversation.id)).toBeNull();
    // Another item's conversation is never where this one opens.
    expect(itemConversationToOpen(item, "another-items-conversation")).toBe(
      example.conversation.id,
    );
  });

  test("an item not started, or from a server that names no conversation, has nothing to open", () => {
    const { conversationId: _named, ...before } = example.checkInItem;
    expect(itemConversationToOpen(before)).toBeNull();
    expect(
      itemConversationToOpen({ ...example.checkInItem, conversationId: null }),
    ).toBeNull();
    for (const status of ["open", "dismissed", "superseded"])
      expect(
        itemConversationToOpen({ ...example.checkInItem, status }),
      ).toBeNull();
  });

  test("every card an item is drawn on offers Open", () => {
    const items = source("src", "check-ins.tsx");
    expect(items).toContain("itemConversationToOpen(item, here)");
    expect(items).toContain("accessibilityLabel={`Open: ");
  });
});

describe("a push opens the one thing it is about", () => {
  test("a Now push opens its item, as the server builds it, and an older app still opens its list", () => {
    // What the server sends for an attention ping about one item.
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
    // Event wake-ups are asked of a server only where it offers them; looks are left off where it has none.
    expect(screen).toContain("deployment.data?.eventWakeUps === true");
    expect(screen).toContain("if (looks.data === null");
  });

  /*
   * Found on staging, 1 Jan 2027: what the checks across Bots held back of a Bot's showed with no
   * reason and no Raise anyway. A held row says why and offers Raise anyway, as the web app's tab does,
   * through the spec's own operation, and opens what it raised.
   */
  test("a held row says why and offers Raise anyway, which raises it through the API and opens it", () => {
    const screen = source("app", "bot-proactivity.tsx");
    expect(screen).toContain("raiseHeldBackItem(ORGANIZATION_ID, ME, itemId)");
    expect(screen).toContain('"Raise anyway"');
    expect(screen).toContain("closedItem.why");
    expect(screen).toContain("params: { itemId: raised.itemId }");
  });

  /** One spec file's named example, as the server answers it. */
  const example = <T>(file: string, name: string): T =>
    parse(
      readFileSync(
        join(import.meta.dir, "..", "..", "api", "openapi", file),
        "utf8",
      ),
    ).components.examples[name].value;

  test("says the spec's own event wake-ups and looks in plain words", () => {
    const wakeUps = example<EventWakeUpList>(
      "proactivity-events.yaml",
      "EventWakeUpListExample",
    ).eventWakeUps.map(wakeUpLine);
    expect(wakeUps).toEqual([
      {
        title:
          "A new email arrives in Gmail · only if it's a customer complaint",
        description: "Wakes it when this happens",
      },
      {
        title: "A pull request is opened on GitHub",
        description: "Wakes it when this happens",
      },
    ]);

    const looks = example<ProactivityActivityPage>(
      "proactivity-activity.yaml",
      "ProactivityActivityPageExample",
    ).looks;
    expect(looks.map((look) => wakeWords(look.wake))).toEqual([
      "Looked on its schedule.",
      "Looked on its schedule.",
      "Looked for an event: A new email arrives in Gmail.",
    ]);
    expect(looks.map((look) => lookLine(look).description)).toEqual([
      // Whole sentences, the web app's own (shared/proactivity-look-words.ts).
      "Looked on its schedule. Counted as 1 look. Raised 1 thing.",
      // A Bot's look in the Chief of Staff's round costs nothing more.
      "Looked on its schedule. Read 5 items from Gmail and 2 from Google Calendar. Cost no look. It was part of its Chief of Staff's round. Raised 3 things.",
      // An event checked and not woken says what it was and why, and cost nothing.
      `Checked an event: A new email arrives in Gmail. Cost no look. It was "From Acme: Our holiday hours". It didn't match "Only if it's a customer complaint".`,
    ]);
  });

  test("a wake-up or look from a newer server still reads", () => {
    const look: ProactivityLook = {
      id: "l1",
      kind: "something_new",
      bot: { id: "b", name: "Inbox", avatarSeed: "b" },
      chiefOfStaff: false,
      startedAt: at(9),
      finishedAt: at(9),
      wake: { source: "a_new_source" },
      round: null,
      reads: { total: 4, apps: [] },
      outcome: {
        state: "a_new_state",
        raised: 0,
        heldBack: 0,
        skipReason: null,
        why: null,
      },
      looks: 0,
      heldBack: [],
    };
    expect(wakeWords(look.wake)).toBe("Looked.");
    expect(lookLine(look).description).toBe(
      "Looked. Read 4 items. Cost no look.",
    );
    expect(
      wakeUpLine({
        eventName: " ",
        condition: null,
        enabled: false,
        waitingForSecret: true,
      }),
    ).toEqual({
      title: "A connector event",
      description: "Off · Waiting for its signing secret",
    });
  });

  /*
   * FOUND BY THE PAUSE-AND-ASK JOURNEY (12 Dec 2026): a look paused at its limit, waiting on the person,
   * read "Looking now.". Its state reads running; `pausedRunId` says it waits, and the phone asks the web
   * app's one rule (shared/paused-look.ts, copied to ./shared-copy).
   */
  test("a look paused at its limit reads as waiting for the person, never as looking", () => {
    const running = (pausedRunId?: string | null): ProactivityLook => ({
      id: "l1",
      kind: "look",
      bot: { id: "b", name: "Inbox", avatarSeed: "b" },
      chiefOfStaff: false,
      startedAt: at(9),
      finishedAt: null,
      wake: { source: "schedule" },
      round: null,
      reads: { total: 0, apps: [] },
      outcome: {
        state: "running",
        raised: 0,
        heldBack: 0,
        skipReason: null,
        why: null,
        ...(pausedRunId === undefined ? {} : { pausedRunId }),
      },
      looks: 1,
      heldBack: [],
    });
    const said = (look: ProactivityLook) =>
      lookLine(look).description.split(". ").at(-1);
    expect(said(running("paused-1"))).toBe(
      "Paused at its limit, waiting for you in Tasks.",
    );
    // Under way, and from a server that predates `pausedRunId`: looking.
    expect(said(running(null))).toBe("Looking now.");
    expect(said(running())).toBe("Looking now.");
  });

  test("says its status and what it watches in plain words", () => {
    expect(proactiveLine(false, false, checksWords(true), 60)).toBe(
      "Off. It doesn't look until you turn it on.",
    );
    // On the shared schedule, the web app's own sentence in either design (shared/inbox-words.ts).
    expect(proactiveLine(true, true, checksWords(true))).toBe(
      "Looks on your checks across Bots' schedule and tells you when something needs your attention.",
    );
    expect(proactiveLine(true, true, checksWords(false))).toBe(
      "Looks on your Chief of Staff's schedule and tells you when something needs you.",
    );
    expect(proactiveLine(true, false, checksWords(true), 60)).toBe(
      "Looks every hour and tells you when something needs your input.",
    );
    expect(watchesLine({ subject: " ", focus: "" })).toEqual({
      title: "Everything it can read",
    });
  });

  /*
   * FOUND ON STAGING (Jan 2027): a Bot paused by its 14 days unanswered still read "Looks every
   * hour". Its checks carry the pause (`pause`), and its Status line says Paused, never how often.
   */
  test("a Bot whose checks carry its pause says it is paused, never how often it looks", () => {
    const why =
      "Nothing this Bot raised got an answer in 14 days, so it stopped checking.";
    const checks = [
      { botId: "other", pause: null },
      {
        botId: "scout",
        pause: { botId: "scout", pausedAt: "2026-12-25T09:00:00Z", why },
      },
    ];
    const paused = checksPause(checks, "scout");
    expect(paused?.why).toBe(why);
    expect(checksPause(checks, "other")).toBeNull();
    // A server from before `pause` sends none.
    expect(checksPause([{ botId: "scout" }], "scout")).toBeNull();
    expect(
      proactiveLine(true, false, checksWords(true), 60, paused !== null),
    ).toBe("Paused. It doesn't look until you turn it back on.");
  });

  /*
   * DECIDED (Jan 2027): a Chief of Staff paused by its 14 days unanswered sends no morning brief, so
   * no place that shows the brief says when it comes. Its own check-in carries the pause.
   */
  test("the morning brief of a paused Chief of Staff is paused, with its Bot to turn back on", () => {
    const why =
      "Nothing this Bot raised got an answer in 14 days, so it stopped checking.";
    const state = { chiefOfStaff: { botId: "cos", checkInId: "check-cos" } };
    const checks = [
      { id: "check-scout", pause: null },
      {
        id: "check-cos",
        pause: { botId: "cos", pausedAt: "2026-12-25T09:00:00Z", why },
      },
    ];
    const paused = briefPause(state, checks);
    expect(paused?.botId).toBe("cos");
    expect(paused?.pause.why).toBe(why);
    // Another Bot's pause is not the brief's; nor is anything before both reads are in.
    expect(
      briefPause(state, [
        { id: "check-cos", pause: null },
        {
          id: "check-scout",
          pause: { botId: "scout", pausedAt: "2026-12-25T09:00:00Z", why },
        },
      ]),
    ).toBeNull();
    expect(briefPause({ chiefOfStaff: null }, checks)).toBeNull();
    expect(briefPause(state, undefined)).toBeNull();
    const brief = { enabled: true, time: "08:00", weekdays: [1, 2, 3, 4, 5] };
    expect(briefSummary(brief, true)).toBe("Paused");
    expect(briefSummary(brief, false)).not.toBe("Paused");
    expect(briefSummary({ ...brief, enabled: false }, true)).toBe("Off");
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

  test("the morning brief says the spec's own time and days, and each part shows only where the server has it", () => {
    const brief = parse(
      readFileSync(
        join(import.meta.dir, "..", "..", "api", "openapi", "tasks.yaml"),
        "utf8",
      ),
    ).components.examples.MorningBriefSettingsExample
      .value as MorningBriefSettings;
    const eight = formatTime(new Date(2026, 0, 5, 8, 0), {
      hour: "numeric",
      minute: "2-digit",
    });
    // The zone it is kept in, named as the web app's Morning brief row names it.
    expect(briefLine(brief)).toBe(
      `${eight} ${zoneName(brief.timeZone)} on weekdays`,
    );
    expect(briefLine({ time: "08:00", weekdays: [7, 1, 2, 3, 4, 5, 6] })).toBe(
      `${eight} every day`,
    );
    expect(briefLine({ time: "08:00", weekdays: [6, 1] })).toMatch(
      new RegExp(`^${eight} on \\S+, \\S+$`),
    );
    const screen = source("app", "chief-of-staff.tsx");
    expect(screen).toContain("<BriefAndApps");
    // An OpenBot from before either answers null for it, and its section is left off.
    expect(screen).toContain("{brief ? (");
    expect(screen).toContain("if (!apps) return");
    expect(screen).toContain('pathname: "/learned-note"');
  });
});
