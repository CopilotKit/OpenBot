/**
 * The phone's main-chat rules give the web app's answers (../src/main-chat/ against app/src/lib/main-chat/), on what a
 * Bot's main chat really holds: an ask, the Bot's acknowledgement, progress, a question replaced by a newer one, a
 * question answered, a combined result for two jobs, a message with no tag, and a tag of a kind neither app knows.
 * Then the phone's own reading of them: tags from history and the socket, the line above the box, where a conversation
 * sits, and a transcript with the hidden messages left out.
 */
import { expect, test } from "bun:test";
import * as webDriver from "../../app/src/lib/main-chat/driver";
import { withoutHidden as webWithoutHidden } from "../../app/src/lib/main-chat/hidden-messages";
import * as webScope from "../../app/src/lib/main-chat/send-scope";
import * as webShown from "../../app/src/lib/main-chat/shown-work";
import * as webDivider from "../../app/src/lib/main-chat/unread-divider";
import * as webTags from "../../app/src/lib/main-chat/work-tags";
import {
  handBackTitle as webHandBackTitle,
  handBackWork as webHandBackWork,
  plusOffersHandBack as webPlusOffersHandBack,
} from "../../shared/hand-back-words";
import type { ConversationMessage } from "../src/api";
import * as driver from "../src/main-chat/driver";
import { withoutHidden } from "../src/main-chat/hidden-messages";
import { chatPlaceOf, drivenChat } from "../src/main-chat/place";
import * as scope from "../src/main-chat/send-scope";
import * as shown from "../src/main-chat/shown-work";
import * as divider from "../src/main-chat/unread-divider";
import { heardTag, mergedTags, readTags } from "../src/main-chat/work-history";
import * as tags from "../src/main-chat/work-tags";
import { CHECKS_SAID } from "../src/shared-copy/coordinator";
import { plusOffersHandBack } from "../src/shared-copy/hand-back-words";

const at = (id: string, role: "person" | "bot", work?: object) =>
  ({
    id,
    role,
    personId: role === "person" ? "p1" : null,
    botId: role === "bot" ? "research" : null,
    text: id,
    status: "completed",
    createdAt: null,
    ...(work ? { work } : {}),
  }) as ConversationMessage;

/** A Bot's main chat as the server lists it, oldest first. */
const MAIN_CHAT: ConversationMessage[] = [
  at("ask", "person"),
  at("ack", "bot", { kind: "acknowledgement", taskId: "job-1" }),
  at("ack-2", "bot", { kind: "acknowledgement", taskId: "job-2" }),
  at("progress-1", "bot", { kind: "progress", taskId: "job-1" }),
  at("question-old", "bot", {
    kind: "request",
    taskId: "job-2",
    requestId: "req-old",
  }),
  at("progress-2", "bot", { kind: "progress", taskId: "job-1" }),
  at("question-answered", "bot", {
    kind: "request",
    taskId: "job-1",
    requestId: "req-done",
  }),
  at("plain", "bot"),
  at("question-new", "bot", {
    kind: "request",
    taskId: "job-2",
    requestId: "req-new",
  }),
  at("reply", "person", { kind: "reply", requestId: "req-new" }),
  at("unknown", "bot", { kind: "something-new", taskId: "job-9" }),
  at("result", "bot", {
    kind: "result",
    taskIds: ["job-1", "job-2"],
    failed: true,
    conversationId: "sub-1",
  }),
];

const entriesOf = (read: (message: unknown) => unknown) =>
  MAIN_CHAT.map((message) => ({
    id: message.id,
    from: message.role === "person" ? ("person" as const) : ("bot" as const),
    tag: read(message) as ReturnType<typeof tags.workTagOf>,
  }));

const isOpen = (job: string) => job !== "job-9";
const isAnswered = (request: string) => request === "req-done";

test("the work tags read the same", () => {
  for (const message of MAIN_CHAT)
    expect(tags.workTagOf(message)).toEqual(webTags.workTagOf(message));
  for (const [name, value] of [
    [
      tags.MESSAGE_WORK_EVENT,
      { messageId: "m", kind: "progress", taskId: "j" },
    ],
    [tags.MESSAGE_WORK_EVENT, { kind: "progress" }],
    ["openbot.other", { messageId: "m", kind: "result" }],
    [tags.MESSAGE_WORK_EVENT, null],
  ] as const)
    expect(tags.workFromEvent(name, value)).toEqual(
      webTags.workFromEvent(name, value),
    );
});

test("what a main chat shows, and leaves out, is the same", () => {
  const phone = shown.shownWork(entriesOf(tags.workTagOf), isOpen, isAnswered);
  const web = webShown.shownWork(
    entriesOf(webTags.workTagOf),
    isOpen,
    isAnswered,
  );
  expect([...phone]).toEqual([...web]);
  // The superseded progress and the superseded question nobody answered go; the answered one, the untagged one and
  // the one of a kind neither app knows stay.
  expect([...shown.hiddenIds(phone)].sort()).toEqual([
    "progress-1",
    "progress-2",
    "question-old",
  ]);
  expect(shown.hiddenIds(phone)).toEqual(webShown.hiddenIds(web));
});

test("the unread line goes in the same place", () => {
  const entries = entriesOf(tags.workTagOf);
  for (const readThrough of [null, "ask", "ack", "plain", "result", "gone"]) {
    const event = { type: "opened" as const, entries, readThrough };
    expect(divider.nextDivider(null, event)).toEqual(
      webDivider.nextDivider(null, event),
    );
  }
  // Coming back after the ask: acknowledgements and progress don't count; the first question does.
  expect(
    divider.nextDivider(null, { type: "opened", entries, readThrough: "ask" }),
  ).toEqual({ at: "question-old", label: "since-you-left" });
  const arrived = {
    type: "arrived" as const,
    entries,
    arrived: ["progress-2", "question-answered"],
    atEnd: false,
  };
  expect(divider.nextDivider(null, arrived)).toEqual(
    webDivider.nextDivider(null, arrived),
  );
  expect(divider.nextDivider(null, { ...arrived, atEnd: true })).toBeNull();
  const order = entries.map((entry) => entry.id);
  const hidden = new Set(["progress-1", "progress-2", "question-old"]);
  const line = { at: "progress-1", label: "new-messages" as const };
  expect(divider.dividerRow(line, order, (id) => !hidden.has(id))).toBe(
    webDivider.dividerRow(line, order, (id) => !hidden.has(id)),
  );
  expect(divider.DIVIDER_WORDS).toEqual(webDivider.DIVIDER_WORDS);
});

test("what Send does with the tagged Bots, and its words, are the same", () => {
  const places = [
    { kind: "main", lead: "research" },
    { kind: "subthread", lead: "research", partners: [] },
    { kind: "subthread", lead: "research", partners: ["sales"] },
  ] as const;
  const names: Record<string, string> = {
    research: "Research",
    sales: "Sales",
    finance: "Finance",
    ops: "Ops",
  };
  for (const place of places)
    for (const tagged of [
      [],
      ["research"],
      ["sales"],
      ["finance"],
      ["sales", "finance"],
      ["sales", "finance", "ops", "sales"],
    ]) {
      const phone = scope.sendScope(place, tagged);
      expect(phone).toEqual(webScope.sendScope(place, tagged));
      expect(scope.sendScope(place, tagged, { replying: true })).toBeNull();
      if (phone)
        expect(scope.sendScopeWords(phone, (id) => names[id] ?? id)).toBe(
          webScope.sendScopeWords(phone, (id) => names[id] ?? id),
        );
    }
  expect(
    scope.sendScopeWords(
      { action: "hand-off", botIds: ["sales", "finance"] },
      (id) => names[id] ?? id,
    ),
  ).toBe("Work with Sales and Finance");
  expect(
    scope.sendScopeWords(
      { action: "new-subthread", botIds: ["sales", "finance"] },
      (id) => names[id] ?? id,
    ),
  ).toBe("New Subthread with Sales and Finance");
});

test("names join the same without the engine's list format, as on a phone without it", () => {
  const ListFormat = Intl.ListFormat;
  const lists = [
    [],
    ["Sales"],
    ["Sales", "Finance"],
    ["Sales", "Finance", "Ops"],
  ];
  const withIt = lists.map(scope.joinNames);
  try {
    (Intl as { ListFormat?: unknown }).ListFormat = undefined;
    expect(lists.map(scope.joinNames)).toEqual(withIt);
  } finally {
    (Intl as { ListFormat?: unknown }).ListFormat = ListFormat;
  }
});

test("who drives, and what the box does about it, are the same", () => {
  for (const value of ["bot", "person", "something-new", undefined] as const)
    expect(driver.driverOf(value)).toBe(webDriver.driverOf(value));
  for (const main of [true, false])
    for (const driven of ["bot", "person"] as const)
      for (const tookOver of [true, false]) {
        const chat = { main, driver: driven, tookOver, run: 3 };
        expect(driver.composerLocked(chat)).toBe(
          webDriver.composerLocked(chat),
        );
        expect(driver.canHandBack(chat)).toBe(webDriver.canHandBack(chat));
      }
  for (const kind of [
    "none",
    "question",
    "approval",
    "pause",
    "request",
  ] as const)
    for (const computerStep of [true, false])
      for (const unsent of [true, false]) {
        const said = { waiting: { kind }, computerStep, unsent };
        expect(driver.handBackDetail(said)).toBe(
          webDriver.handBackDetail(said),
        );
        expect(driver.reviewLabel({ kind })).toBe(
          webDriver.reviewLabel({ kind }),
        );
      }
  expect(driver.HAND_BACK_NOTE_MAX).toBe(webDriver.HAND_BACK_NOTE_MAX);
});

test("the dock offers Take over where the web app does: only in a subthread its Bot drives", () => {
  // A Bot's main chat, a subthread it drives, one the person took over, one it hands over with a driver neither app
  // knows, as listConversations sends them (subthreadsOf the main chat).
  const main = { id: "main", originConversationId: null, driver: "person" };
  const botDriven = {
    id: "pipeline",
    originConversationId: "main",
    driver: "bot",
  };
  const taken = {
    id: "review",
    originConversationId: "main",
    driver: "person",
  };
  const unknown = {
    id: "odd",
    originConversationId: "main",
    driver: "someone-new",
  };
  const subthreads = [botDriven, taken, unknown];
  const cases: [string | null, typeof main, typeof subthreads, boolean][] = [
    // From the main chat: the Bot's subthread yes, the rest no.
    ["pipeline", main, subthreads, true],
    ["review", main, subthreads, false],
    ["odd", main, subthreads, false],
    ["main", main, subthreads, false],
    // A run with no conversation, or one this screen doesn't know.
    [null, main, subthreads, false],
    ["elsewhere", main, subthreads, false],
    // Inside the subthread itself, while its Bot drives it, and once the person did.
    ["pipeline", botDriven, [], true],
    ["review", taken, [], false],
  ];
  for (const [at, here, rows, expected] of cases) {
    expect(driver.offersTakeOver(at, here, rows)).toBe(expected);
    expect(webDriver.offersTakeOver(at, here, rows)).toBe(expected);
  }
});

test("hidden messages leave the transcript, and the same array stays when none are", () => {
  expect(withoutHidden(MAIN_CHAT, undefined)).toBe(MAIN_CHAT);
  expect(withoutHidden(MAIN_CHAT, new Set())).toBe(MAIN_CHAT);
  const hidden = new Set(["progress-1", "question-old"]);
  expect(withoutHidden(MAIN_CHAT, hidden).map((one) => one.id)).not.toContain(
    "progress-1",
  );
  // The web app's messages: a hidden assistant message takes its steps' results with it.
  const web = [
    {
      id: "a",
      role: "assistant" as const,
      toolCalls: [
        {
          id: "call-1",
          type: "function" as const,
          function: { name: "x", arguments: "{}" },
        },
      ],
    },
    { id: "t", role: "tool" as const, toolCallId: "call-1", content: "done" },
    { id: "u", role: "user" as const, content: "hi" },
  ];
  expect(withoutHidden(web, new Set(["a"]))).toEqual(
    webWithoutHidden(web, new Set(["a"])),
  );
});

test("the phone reads tags from history and the socket, the live one winning", () => {
  const read = readTags(MAIN_CHAT);
  expect(read.get("ack")).toEqual({ kind: "ack", jobIds: ["job-1"] });
  expect(read.has("plain")).toBe(false);
  const none = heardTag(new Map(), {
    type: "TEXT_MESSAGE_CONTENT",
    delta: "x",
  });
  expect(none.size).toBe(0);
  const live = heardTag(none, {
    type: "CUSTOM",
    name: tags.MESSAGE_WORK_EVENT,
    value: { messageId: "plain", kind: "progress", taskId: "job-3" },
  });
  expect(mergedTags(read, live).get("plain")).toEqual({
    kind: "progress",
    jobIds: ["job-3"],
  });
  expect(mergedTags(read, new Map())).toBe(read);
});

/*
 * FOUND ON STAGING (1.5, build 353): after Take over of a job's thread, Hand back was on the box's + and
 * nothing said so. On the phone as on the web: every thread the person took over offers it, read from the
 * server's own fields, and the + says "Attach a file or hand back to {Bot}" in the web app's words.
 */
test("Hand back after a take over, in every kind of thread, read from the server, and the + says so", () => {
  const base = { botIds: ["research"] };
  const threads = {
    main: { ...base, main: true, driver: "person" as const },
    subthread: {
      ...base,
      originConversationId: "main-1",
      driver: "bot" as const,
      tookOver: false,
      run: 3,
    },
    job: {
      ...base,
      originConversationId: "main-1",
      driver: "bot" as const,
      run: 0,
    },
  };
  for (const [kind, thread] of Object.entries(threads)) {
    // Before a take over, nowhere.
    expect(driver.canHandBack(drivenChat(thread))).toBe(false);
    if (kind === "main") continue;
    // After it, as the server answers the thread (a reload, or the app brought back).
    const taken = {
      ...thread,
      driver: "person" as const,
      tookOver: true,
      run: (thread.run ?? 0) + 1,
    };
    expect(driver.canHandBack(drivenChat(taken))).toBe(true);
    expect(driver.canHandBack(drivenChat(taken))).toBe(
      webDriver.canHandBack(drivenChat(taken)),
    );
  }
  for (const attachments of [true, false])
    for (const row of ["Hand back to Research", CHECKS_SAID.handBack])
      expect(plusOffersHandBack(row, attachments)).toBe(
        webPlusOffersHandBack(row, attachments),
      );
  expect(plusOffersHandBack("Hand back to Research", true)).toBe(
    "Attach a file or hand back to Research",
  );
});

/*
 * FOUND ON STAGING (1.5, build 358): a job's thread named after its Bot gave "Hand back General Assistant to General
 * Assistant?". The sheet names the job's own work, else the thread's, never the Bot's own name, the same as the web
 * app's dialog, whether the job's Bot is the chat's Bot or another one.
 */
test("the Hand back sheet names the work, then the Bot, once, as the web app's dialog does", () => {
  const cases: [
    bot: string,
    job: string | undefined,
    thread: string,
    title: string,
  ][] = [
    // The chat's own Bot, its job's thread named after it.
    [
      "General Assistant",
      "Today's museum hours",
      "General Assistant",
      "Hand back Today's museum hours to General Assistant?",
    ],
    // Another Bot's job, its thread named after that Bot, or after the chat's Bot.
    [
      "Research",
      "Today's museum hours",
      "Research",
      "Hand back Today's museum hours to Research?",
    ],
    [
      "Research",
      "Today's museum hours",
      "General Assistant",
      "Hand back Today's museum hours to Research?",
    ],
    // No job to name: the thread's own name, unless it is the Bot's; then the Bot alone.
    [
      "Research",
      undefined,
      "Pricing page draft",
      "Hand back Pricing page draft to Research?",
    ],
    [
      "General Assistant",
      undefined,
      "general assistant",
      "Hand back to General Assistant?",
    ],
  ];
  for (const [bot, job, thread, title] of cases) {
    // As the + passes it to the sheet, then as the sheet reads it with the thread's name from the server.
    const passed = driver.handBackWork(bot, job, thread) ?? "";
    const said = driver.handBackTitle(
      bot,
      driver.handBackWork(bot, passed, thread),
    );
    expect(said).toBe(title);
    expect(said).toBe(webHandBackTitle(bot, webHandBackWork(bot, job, thread)));
  }
  // Never the Bot's own name as the work, however it was passed.
  expect(driver.handBackTitle("Ledger", "Ledger")).toBe("Hand back to Ledger?");
});

test("where a conversation sits, and who drives it, from the server's own fields", () => {
  const base = { botIds: ["research", "sales"] };
  expect(chatPlaceOf({ ...base, main: true })).toEqual({
    kind: "main",
    lead: "research",
  });
  expect(chatPlaceOf({ ...base, originConversationId: "main-1" })).toEqual({
    kind: "subthread",
    lead: "research",
    partners: ["sales"],
  });
  // A server from before main chats sends none of it: today's conversation.
  expect(chatPlaceOf(base)).toBeNull();
  expect(chatPlaceOf({ botIds: [] })).toBeNull();
  expect(
    drivenChat({ ...base, originConversationId: "m", driver: "bot", run: 4 }),
  ).toEqual({ main: false, driver: "bot", tookOver: false, run: 4 });
  expect(drivenChat({ ...base, driver: "a-new-one" as never })).toEqual({
    main: false,
    driver: "person",
    tookOver: false,
    run: 0,
  });
});
