/**
 * Proactivity on the phone: what a Bot raised reads as on the web app, Not useful sends what the person picked,
 * the Chief of Staff's setup sends only what they changed, a notification opens the one thing it is about, and the
 * live first look draws each item it raised as a card. The screens need a phone, so where they are wired, their
 * source is read.
 */
import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type {
  CheckInItem,
  ChiefOfStaffCoveredBot,
} from "../src/api/generated/model";
import { checksWords } from "../src/checks-words";
import { notificationDestination } from "../src/links";
import { asMessages, type LiveRuns, reduce } from "../src/live-run";
import type { LiveEvent } from "../src/live-thread";
import {
  closedLine,
  coverageChanges,
  coverageDraft,
  coversLine,
  DEFAULT_SCHEDULE_MINUTES,
  feedbackLine,
  followsChiefOfStaff,
  itemOutcome,
  kindOf,
  lastRunLine,
  nextLookLine,
  notUsefulRequest,
  offersFeedback,
  offLine,
  originWords,
  SCHEDULES,
  SUGGEST_NEXT_STEP_TOOL,
  scheduleToSend,
  suggestedItemOf,
  workOnMessage,
} from "../src/proactivity";
import { checksWords as sharedChecksWords } from "../src/shared-copy/inbox-words";
import {
  CHIEF_OF_STAFF_WHAT_IT_IS,
  readLiveCheckIn,
} from "../src/shared-copy/tool-name";

const source = (...parts: string[]) =>
  readFileSync(join(import.meta.dir, "..", ...parts), "utf8");

const item = (over: Partial<CheckInItem> = {}): CheckInItem =>
  ({
    id: "ci_1",
    botId: "bot_sales",
    title: "Reply to Acme about the renewal",
    detail: "Decision: Acme asked for a 10% discount. I drafted a reply.",
    checkInId: "sample",
    sourceRef: null,
    pingId: null,
    deliveredAt: null,
    resolvedAt: null,
    sourceApp: "Gmail",
    sourceLink: null,
    status: "open",
    createdAt: "2026-12-07T08:00:00.000Z",
    ...over,
  }) as CheckInItem;

describe("an item reads as on the web app", () => {
  test("its kind comes off the front of its detail, however the Bot wrote it", () => {
    expect(kindOf("Decision: pick a vendor")).toEqual({
      kind: "Decision",
      rest: "pick a vendor",
    });
    expect(kindOf("**Action** - send the deck")).toEqual({
      kind: "Action",
      rest: "send the deck",
    });
    expect(kindOf("for information. Q3 closed")).toEqual({
      kind: "For information",
      rest: "Q3 closed",
    });
    expect(kindOf("Acme wrote back")).toEqual({
      kind: null,
      rest: "Acme wrote back",
    });
  });

  test("the Bots it came from are named", () => {
    expect(originWords([{ id: "a", name: "Sales" }])).toBe("From Sales");
    expect(
      originWords([
        { id: "a", name: "Sales" },
        { id: "b", name: "Support" },
      ]),
    ).toBe("From Sales, Support");
  });

  test("once it isn't open, what became of it is said in its buttons' place", () => {
    expect(itemOutcome(item())).toBeNull();
    expect(itemOutcome(item({ status: "started" }))?.text).toBe(
      "Started. Any change asks you first.",
    );
    expect(itemOutcome(item({ status: "dismissed" }))?.text).toBe(
      "Hidden. It won't be raised again for 30 days.",
    );
    expect(
      itemOutcome(
        item({
          status: "dismissed",
          feedback: {
            verdict: "not_useful",
            reasons: [],
            ownWords: null,
            at: "2026-12-07T09:00:00.000Z",
          },
        }),
      )?.text,
    ).toBe("Marked not useful.");
    expect(itemOutcome(item({ status: "superseded" }))?.text).toBe(
      "Cleared. This is no longer for review.",
    );
  });
});

describe("Useful and Not useful", () => {
  test("are offered only where the server says it takes them", () => {
    expect(offersFeedback(item())).toBe(false);
    expect(offersFeedback(item({ feedback: null }))).toBe(true);
  });

  test("Not useful sends the reasons picked, in their order, and the person's words trimmed", () => {
    expect(
      notUsefulRequest(["too_small", "already_knew"], "  not mine  "),
    ).toEqual({
      verdict: "not_useful",
      reasons: ["already_knew", "too_small"],
      ownWords: "not mine",
    });
    expect(notUsefulRequest([], "   ")).toEqual({ verdict: "not_useful" });
    expect(notUsefulRequest([], "x".repeat(400)).ownWords?.length).toBe(280);
  });

  test("what the person said is read back under the item", () => {
    expect(
      feedbackLine({
        verdict: "useful",
        reasons: [],
        ownWords: null,
        at: "2026-12-07T09:00:00.000Z",
      }),
    ).toBe("You said this was useful.");
    expect(feedbackLine(null)).toBe("");
  });
});

describe("the Chief of Staff's setup", () => {
  const covered = (over: Partial<ChiefOfStaffCoveredBot>) =>
    ({
      botId: "bot_sales",
      name: "Sales",
      owned: true,
      lastUsedAt: null,
      enabled: true,
      route: "reports",
      proactive: false,
      ...over,
    }) as ChiefOfStaffCoveredBot;

  test("sends only what the person changed, and never a route this app doesn't know", () => {
    const saved = [
      covered({}),
      covered({ botId: "bot_support", name: "Support" }),
      covered({ botId: "bot_new", name: "New", route: "digest" }),
    ];
    const draft = coverageDraft(saved);
    expect(coverageChanges(saved, draft)).toEqual([]);
    draft.bot_sales = { enabled: false, route: "reports" };
    draft.bot_support = { enabled: true, route: "direct" };
    expect(coverageChanges(saved, draft)).toEqual([
      { botId: "bot_sales", enabled: false },
      { botId: "bot_support", route: "direct" },
    ]);
  });

  test("its last look and what it closed read as on the web app", () => {
    const now = new Date("2026-12-07T12:00:00.000Z");
    expect(lastRunLine(null)).toBeNull();
    expect(
      lastRunLine(
        {
          outcome: "raised",
          itemsRaised: 3,
          startedAt: "2026-12-07T08:00:00.000Z",
          finishedAt: "2026-12-07T08:01:00.000Z",
          why: null,
        } as never,
        now,
      ),
    ).toMatch(/^Checked .+\. Found 3 things for you\.$/);
    expect(
      closedLine(
        { outcome: "held", closedAt: "2026-12-07T08:00:00.000Z" },
        now,
      ),
    ).toMatch(/^Held back · /);
  });
});

/*
 * The Chief of Staff looks every 4 hours unless the person picks another schedule, and the Bots that report
 * to it look on that schedule, not their own (David, 2026-12-09). The phone talks to OpenBots of many
 * versions: one from before schedules sends no `intervalMinutes` and no `followsChiefOfStaff`, and one
 * from before Proactivity 2 makes it every hour when none is sent.
 */
describe("the Chief of Staff's schedule", () => {
  const web = (...parts: string[]) =>
    readFileSync(join(import.meta.dir, "..", "..", "app", ...parts), "utf8");

  test("offers the web app's four schedules, and says them in the web app's words", () => {
    expect(SCHEDULES.map((schedule) => schedule.label)).toEqual([
      "Every hour",
      "Every 4 hours",
      "Twice a day",
      "Once a day",
    ]);
    const merged = web("src", "lib", "routines", "merged.ts");
    for (const schedule of SCHEDULES)
      expect(merged).toContain(
        `{ minutes: ${schedule.minutes}, label: "${schedule.label}" }`,
      );
    // What it is, with its default timing, is the shared module's, and the web app's Schedule screen
    // says the same default from it. How it works is the web page's own sentence. These are today's
    // design's words (the switch off); the new design's are Checks across Bots' (src/checks-words.ts).
    const today = checksWords(false);
    expect(today.whatItIs).toBe(CHIEF_OF_STAFF_WHAT_IT_IS);
    expect(
      web("src", "components", "chief-of-staff", "schedule-screen.tsx"),
    ).toContain("CHIEF_OF_STAFF_DEFAULT_WORDS");
    const page = web("src", "components", "chief-of-staff", "page-frame.tsx");
    expect(page).toContain(`"${today.whatItDoes}"`);
    // Whose schedule a Bot looks on, and where it reports, is the one source both apps read
    // (shared/inbox-words.ts and shared/old-design-words.ts), in either design.
    for (const on of [true, false]) {
      const shared = sharedChecksWords(on);
      expect(checksWords(on).onSchedule).toBe(shared.onSchedule);
      expect(checksWords(on).onScheduleInLine).toBe(shared.onScheduleInLine);
      expect(checksWords(on).looksOnSchedule).toBe(shared.looksOnSchedule);
      expect(checksWords(on).reportsTo).toBe(shared.reportsTo);
    }
    expect(web("src", "lib", "inbox", "design-words.ts")).toContain(
      "@openbot/shared/inbox-words",
    );
    expect(web("src", "lib", "inbox", "old-design-words.ts")).toContain(
      "@openbot/shared/old-design-words",
    );
  });

  test("set-up sends a schedule only when the person picked one other than what the server made", () => {
    // Left alone: the server's own default stays, whichever version it is, and stays a default.
    expect(scheduleToSend(null, DEFAULT_SCHEDULE_MINUTES)).toBeUndefined();
    expect(scheduleToSend(null, 60)).toBeUndefined();
    // Hourly stays a choice: picked on a server whose default is every 4 hours, it is sent.
    expect(scheduleToSend(60, DEFAULT_SCHEDULE_MINUTES)).toBe(60);
    expect(scheduleToSend(DEFAULT_SCHEDULE_MINUTES, 60)).toBe(
      DEFAULT_SCHEDULE_MINUTES,
    );
    // Picked what the server made already, or a server from before schedules: nothing to send.
    expect(
      scheduleToSend(DEFAULT_SCHEDULE_MINUTES, DEFAULT_SCHEDULE_MINUTES),
    ).toBeUndefined();
    expect(scheduleToSend(720, undefined)).toBeUndefined();
    // The screen starts on nothing picked, showing the default, rather than on a schedule of its own.
    const screen = readFileSync(
      join(import.meta.dir, "..", "app", "chief-of-staff.tsx"),
      "utf8",
    );
    expect(screen).toContain("useState<number | null>(null)");
    expect(screen).toContain("minutes={picked ?? DEFAULT_SCHEDULE_MINUTES}");
  });

  test("the Notifications row says how often it looks, and nothing of it to a server from before", () => {
    expect(coversLine(2, 60)).toBe("Covers 2 Bots. Looks every hour.");
    expect(coversLine(1, 240)).toBe("Covers 1 Bot. Looks every 4 hours.");
    expect(coversLine(3, 720)).toBe("Covers 3 Bots. Looks twice a day.");
    expect(coversLine(3, 1440)).toBe("Covers 3 Bots. Looks once a day.");
    expect(coversLine(2)).toBe("Covers 2 Bots.");
  });

  test("its next look is said at any time of day, and a time already past is due", () => {
    const now = new Date(2026, 11, 9, 14, 0);
    expect(
      nextLookLine(new Date(2026, 11, 9, 15, 0).toISOString(), now),
    ).toMatch(/^Today, /);
    expect(
      nextLookLine(new Date(2026, 11, 10, 9, 0).toISOString(), now),
    ).toMatch(/^Tomorrow, /);
    expect(nextLookLine(new Date(2026, 11, 9, 13, 0).toISOString(), now)).toBe(
      "Due now",
    );
  });

  test("a Bot looks on its schedule only while one of its checks says it follows it", () => {
    const checks = [
      { botId: "bot_sales", followsChiefOfStaff: true },
      { botId: "bot_support", followsChiefOfStaff: false },
      // A server from before: nothing said, its own schedule.
      { botId: "bot_old" },
    ];
    expect(followsChiefOfStaff(checks, "bot_sales")).toBe(true);
    expect(followsChiefOfStaff(checks, "bot_support")).toBe(false);
    expect(followsChiefOfStaff(checks, "bot_old")).toBe(false);
    expect(followsChiefOfStaff([], "bot_sales")).toBe(false);
  });

  test("the picker shows only where the server has a schedule, and set-up never names one to a server from before", () => {
    const screen = source("app", "chief-of-staff.tsx");
    expect(screen).toContain("schedule === undefined ? null");
    // Set-up is sent as every server takes it; the schedule follows on its own once the answer has one
    // (`scheduleToSend` sends nothing when the answer has none).
    expect(screen).toContain("scheduleToSend(picked, made?.intervalMinutes)");
    expect(screen).toContain("updateChiefOfStaffSchedule(");
    expect(screen).not.toMatch(/setUpChiefOfStaff\([^)]*intervalMinutes/);
    // A covered Bot's Proactivity says whose schedule it looks on, with the way to change it.
    const proactivity = source("app", "bot-proactivity.tsx");
    expect(proactivity).toContain("title={words.onSchedule}");
    expect(proactivity).toContain('router.push("/chief-of-staff")');
  });
});

describe("a notification opens the one thing it is about", () => {
  test("one item opens that item, and an app without the screen still opens its list", () => {
    const data = {
      kind: "attention",
      url: "openbotmobile://needs-you",
      link: "openbotmobile://check-in-item?itemId=ci_1",
    };
    expect(notificationDestination(data)).toEqual({
      pathname: "/check-in-item",
      params: { itemId: "ci_1" },
    });
    // What an app from before the item's screen reads: `url` alone.
    expect(notificationDestination({ url: data.url })).toEqual({
      pathname: "/needs-you",
      params: {},
    });
  });

  test("a paused Bot opens its Proactivity", () => {
    expect(
      notificationDestination({
        url: "openbotmobile://needs-you",
        link: "openbotmobile://bot-proactivity?botId=bot_sales",
      }),
    ).toEqual({ pathname: "/bot-proactivity", params: { botId: "bot_sales" } });
  });

  test("a link that could point anywhere else falls back to `url`, or nowhere", () => {
    for (const link of [
      "https://evil.example/check-in-item?itemId=ci_1",
      "openbotmobile://check-in-item?itemId=ci_1&next=https://evil.example",
      "openbotmobile://check-in-item",
      "openbotmobile://user:pw@check-in-item?itemId=ci_1",
      "openbotmobile://check-in-item/extra?itemId=ci_1",
      `openbotmobile://check-in-item?itemId=${"x".repeat(201)}`,
    ])
      expect(
        notificationDestination({ url: "openbotmobile://needs-you", link }),
      ).toEqual({ pathname: "/needs-you", params: {} });
    expect(
      notificationDestination({ link: "openbotmobile://check-in-item" }),
    ).toBeNull();
  });

  test("the app opens a tapped notification on a cold start and while it runs, by the same reading", () => {
    const layout = source("app", "_layout.tsx");
    expect(layout).toContain("getLastNotificationResponse");
    expect(layout).toContain("addNotificationResponseReceivedListener");
    // Both handed to the one reading (../src/notification-taps.ts).
    expect(layout).toContain("listenForTaps(");
    expect(source("src", "notification-taps.ts")).toContain(
      "notificationDestination(tap.data)",
    );
  });
});

describe("the first look, live", () => {
  const play = (events: LiveEvent[], from: LiveRuns = []) =>
    events.reduce(reduce, from);

  test("each item it raises is drawn as the item's card while the run goes on", () => {
    const runs = play([
      { type: "RUN_STARTED", runId: "r1" },
      {
        type: "TOOL_CALL_START",
        toolCallId: "s1",
        toolCallName: SUGGEST_NEXT_STEP_TOOL,
        parentMessageId: "m1",
      },
      { type: "TOOL_CALL_END", toolCallId: "s1" },
      {
        type: "TOOL_CALL_RESULT",
        toolCallId: "s1",
        content: JSON.stringify({ suggested: "ci_1" }),
      },
      {
        type: "TOOL_CALL_START",
        toolCallId: "s2",
        toolCallName: SUGGEST_NEXT_STEP_TOOL,
        parentMessageId: "m1",
      },
      {
        type: "TOOL_CALL_RESULT",
        toolCallId: "s2",
        content: "Refused. That one is already raised.",
      },
    ]);
    const steps = asMessages(runs, []).filter(
      (message) => message.role === "tool",
    );
    expect(suggestedItemOf(steps.find((m) => m.id === "step:s1")?.text)).toBe(
      "ci_1",
    );
    // Refused, nothing was raised: the step is a line like any other.
    expect(
      suggestedItemOf(steps.find((m) => m.id === "step:s2")?.text),
    ).toBeUndefined();
  });

  test("an answer encoded more than once still names its item", () => {
    expect(
      suggestedItemOf(JSON.stringify(JSON.stringify({ suggested: "ci_9" }))),
    ).toBe("ci_9");
    expect(suggestedItemOf("Refused. Nothing to raise.")).toBeUndefined();
  });

  test("the turn that starts it is drawn as the check-in, not as the person's message", () => {
    const framed = [
      "This is a check-in your person just asked for, and they are watching this conversation now.",
      "Do the check-in in this turn. What you raise with suggest_next_step appears here as cards they can start with one press.",
      "",
      "Look across the Bots.",
    ].join("\n");
    expect(readLiveCheckIn(framed)).toBe("Look across the Bots.");
    expect(readLiveCheckIn("Look across the Bots.")).toBeNull();
    const conversation = source("app", "conversation.tsx");
    expect(conversation).toContain("readLiveCheckIn(message.text) !== null");
    expect(conversation).toContain(
      "Looking across your connectors and Bots for what needs your input.",
    );
    // A step's answer that raised an item is drawn as its card, here and in a shared conversation alike.
    expect(conversation).toContain("<StepCard text={message.text}");
    expect(source("src", "step-card.tsx")).toContain(
      "<NextStepCard itemId={raised}",
    );
  });

  /*
   * NOTHING IN A PERSON'S NAME THEY DIDN'T TYPE (David, 2026-12-08). The first look, Work on it and a routine send
   * the Bot its instruction hidden; the conversation holds the Bot's words and the app's own line for what started a
   * turn (`origin`), drawn as on the web app.
   */
  test("Work on it asks the server to start the Bot, and sends nothing as the person's when it did", () => {
    const conversation = { id: "c1", message: "Reply to Acme." };
    expect(
      workOnMessage({
        checkInItem: item(),
        task: null,
        conversation: { ...conversation, started: true },
      }),
    ).toBeNull();
    // A server from before starts nothing: the item is still sent there, as the app always sent it.
    expect(
      workOnMessage({ checkInItem: item(), task: null, conversation }),
    ).toBe("Reply to Acme.");
    expect(
      workOnMessage({
        checkInItem: item(),
        task: { id: "t1", conversationId: "c2" },
        conversation: null,
      } as never),
    ).toBeNull();
    const items = source("src", "check-ins.tsx");
    expect(items).toContain("startInConversation: true");
    expect(items).toContain("workOnMessage(work)");
  });

  test("what started a turn nobody typed is the app's own line: the item as a chip, or the routine that ran", () => {
    // Each kind's words are pinned in turn-origin-line.test.ts; here, that the screen draws them.
    const conversation = source("app", "conversation.tsx");
    expect(conversation).toContain("originLine(message.origin)");
    expect(conversation).toContain("<MessageItemOrigin");
    // Each event line carries its icon: the clock for what ran on one.
    expect(conversation).toContain(
      "<MessageEvent icon={EVENT_ICONS[origin.icon]}",
    );
    expect(conversation).toContain("clock: IconClock,");
    expect(source("src", "components", "message.tsx")).toContain(
      "You asked it to work on",
    );
  });
});

describe("every way in", () => {
  const layout = source("app", "_layout.tsx");

  test("each new screen is registered", () => {
    for (const name of [
      "bot-proactivity",
      "chief-of-staff",
      "chief-of-staff-instructions",
      "check-in-item",
      "item-feedback",
    ])
      expect(layout).toContain(`name="${name}"`);
  });

  test("Notifications opens the Chief of Staff, and a Bot's page opens its Proactivity", () => {
    expect(source("app", "notification-settings.tsx")).toContain(
      "<ChiefOfStaffSection />",
    );
    expect(source("src", "chief-of-staff.tsx")).toContain(
      'router.push("/chief-of-staff")',
    );
    const bot = source("app", "bot.tsx");
    expect(bot).toContain('pathname: "/bot-proactivity"');
    expect(bot).toContain('router.push("/chief-of-staff")');
  });

  test("setting it up opens its conversation, where the first look runs live", () => {
    const screen = source("app", "chief-of-staff.tsx");
    expect(screen).toContain("setUpChiefOfStaff(");
    expect(screen).toContain("channelId: made.conversationId");
  });

  test("every item offers Useful and Not useful, with Not useful's reasons on a sheet of its own", () => {
    const items = source("src", "check-ins.tsx");
    expect(items).toContain('verdict: "useful"');
    expect(items).toContain('pathname: "/item-feedback"');
    expect(source("app", "item-feedback.tsx")).toContain(
      "notUsefulRequest(reasons, ownWords)",
    );
  });
});

/*
 * The admin switched proactivity off for everybody: the Chief of Staff's notice said "Proactivity"
 * mid-sentence while a Bot's own page said "proactivity", and the Bots it covers still said
 * Proactivity on. Every off line reads as the web app's does, and no Bot says it is on.
 */
describe("while proactivity is off for the person", () => {
  test("the notice and the sweep line say proactivity in lower case mid-sentence, as the web app does", () => {
    for (const on of [false, true]) {
      expect(offLine("admin", checksWords(on)).title).toBe(
        "Your admin turned off proactivity for you.",
      );
      expect(offLine("person", checksWords(on)).title).toBe(
        "You turned off proactivity.",
      );
    }
    // What can't run is named in the design's own words: Checks across Bots in the new one.
    expect(offLine("admin", checksWords(true)).detail).toBe(
      "Checks across Bots can't run until they turn it back on.",
    );
    expect(nextLookLine(null)).toBe("None while proactivity is off.");
  });

  /*
   * ONE ROW, ONE SETTING (dogfooding, 16 Dec 2026). A covered Bot's row showed the Bot's own "Proactivity off" beside
   * the switch for whether the Chief of Staff covers it. A person read the badge as what the switch did: switched on,
   * the row still said off. The row now says nothing of whether the Bot looks on its own; its Proactivity screen does.
   */
  test("a covered Bot's row shows only its own switch, never the Bot's proactivity beside it", () => {
    expect(source("src", "chief-of-staff.tsx")).not.toMatch(
      /botLookingBadge|botLookingState|coveredBotLooking/,
    );
  });
});
