/**
 * Shared conversations on the phone, the rules that hold without one: what the events socket reads of them, the
 * membership lines and the words the web app says them in, what a message sends for the people and Bots it names, who
 * may stop or answer a Bot's turn, and a followed run's words.
 */
import { describe, expect, test } from "bun:test";
import type {
  ConversationMessage,
  SendConversationMessageRequest,
} from "../src/api/generated/model";
import { CAPABILITIES, readMessage } from "../src/conversation-events";
import { readSharedFrame } from "../src/shared-conversation/live";
import {
  applyRunEvent,
  EMPTY_REPLY,
  shownText,
} from "../src/shared-conversation/run-reply";
import {
  askedBySaid,
  botLineControl,
  botLineNote,
  emptyLine,
  membershipRuns,
  mentionQuery,
  namedIn,
  sharedFailureSaid,
  sharedSendBody,
  typingLine,
  waitingOnSaid,
  withMention,
} from "../src/shared-conversation/words";
import { membershipSaid } from "../src/shared-copy/membership-words";

const system = (
  id: string,
  event: NonNullable<ConversationMessage["event"]>,
  text: string,
): ConversationMessage => ({
  id,
  role: "system",
  personId: event.actorId ?? null,
  botId: event.botId ?? null,
  text,
  status: "completed",
  createdAt: "2026-12-16T09:00:00Z",
  event,
});
const said = (id: string, personId: string): ConversationMessage => ({
  id,
  role: "person",
  personId,
  botId: null,
  text: "hi",
  status: "completed",
  createdAt: "2026-12-16T09:00:00Z",
});

const names = {
  me: "p_ada",
  people: new Map([
    ["p_ada", "Ada"],
    ["p_grace", "Grace"],
    ["p_lin", "Lin"],
  ]),
  bots: new Map([["b_plan", "Planner"]]),
};

describe("the events socket", () => {
  test("asks for shared conversations as well as dataChanged", () => {
    expect(CAPABILITIES.split(" ")).toEqual([
      "data-changed",
      "shared-conversations",
    ]);
  });

  test("reads a turn, who is here and who is typing, and never as a conversation's activity", () => {
    const turn = readMessage(
      JSON.stringify({
        conversationId: "c1",
        organizationId: "o1",
        turn: { messageId: "m1", botId: "b1", status: "running", runId: "r1" },
      }),
    );
    expect(turn).toEqual({
      kind: "shared",
      organizationId: "o1",
      frame: {
        kind: "turn",
        conversationId: "c1",
        messageId: "m1",
        botId: "b1",
        status: "running",
        runId: "r1",
      },
    });
    expect(
      readMessage(
        JSON.stringify({
          conversationId: "c1",
          organizationId: "o1",
          present: [{ personId: "p1", name: "Ada" }],
        }),
      ),
    ).toMatchObject({
      kind: "shared",
      frame: { kind: "presence", present: [{ personId: "p1", name: "Ada" }] },
    });
    expect(
      readMessage(
        JSON.stringify({
          conversationId: "c1",
          organizationId: "o1",
          typing: { personId: "p2", name: "Grace" },
        }),
      ),
    ).toMatchObject({
      kind: "shared",
      frame: { kind: "typing", personId: "p2", name: "Grace" },
    });
  });

  test("a frame with a broken part, or without its organization, is nothing", () => {
    expect(
      readSharedFrame({ conversationId: "c1", turn: { messageId: "m1" } }),
    ).toBeNull();
    expect(
      readSharedFrame({
        conversationId: "c1",
        organizationId: "o1",
        present: [{ personId: "p1" }],
      }),
    ).toBeNull();
    // A conversation's activity carries a channelId: it is activity, not a shared frame.
    expect(
      readMessage(
        JSON.stringify({
          channelId: "c1",
          conversationId: "c1",
          organizationId: "o1",
          deleted: true,
          shared: true,
        }),
      ),
    ).toEqual({
      kind: "activity",
      activity: {
        channelId: "c1",
        organizationId: "o1",
        deleted: true,
        shared: true,
      },
    });
  });
});

describe("membership lines", () => {
  test("back-to-back lines with the same action by the same person are said as one", () => {
    const lines = [
      system(
        "s1",
        { action: "added", actorId: "p_ada", personId: "p_grace" },
        "Ada added Grace.",
      ),
      system(
        "s2",
        { action: "added", actorId: "p_ada", personId: "p_lin" },
        "Ada added Lin.",
      ),
      said("m1", "p_grace"),
      system(
        "s3",
        { action: "bot_added", actorId: "p_grace", botId: "b_plan" },
        "Grace added Planner.",
      ),
      system("s4", { action: "left", actorId: "p_lin" }, "Lin left."),
    ];
    const runs = membershipRuns(lines);
    expect([...runs.keys()]).toEqual(["s1", "s3", "s4"]);
    expect(membershipSaid(runs.get("s1") ?? [], names)).toBe(
      "You added Grace and Lin",
    );
    expect(membershipSaid(runs.get("s3") ?? [], names)).toBe(
      "Grace added Planner",
    );
    expect(membershipSaid(runs.get("s4") ?? [], names)).toBe("Lin left");
  });

  test("someone the phone can't name, or an action it doesn't know, is the server's sentence", () => {
    const gone = membershipRuns([
      system(
        "s1",
        { action: "removed", actorId: "p_ada", personId: "p_ines" },
        "Ada removed Ines.",
      ),
    ]);
    expect(membershipSaid(gone.get("s1") ?? [], names)).toBe(
      "Ada removed Ines.",
    );
    const unknown = membershipRuns([
      system(
        "s1",
        { action: "renamed", actorId: "p_ada" },
        "Ada renamed it Launch.",
      ),
    ]);
    expect(membershipSaid(unknown.get("s1") ?? [], names)).toBe(
      "Ada renamed it Launch.",
    );
    const from = membershipRuns([
      system(
        "s1",
        { action: "started_from", actorId: "p_grace", startedFrom: "c0" },
        "Grace started this conversation.",
      ),
    ]);
    expect(membershipSaid(from.get("s1") ?? [], names)).toBe(
      "Grace started this conversation from another one. Nothing said there is copied here.",
    );
  });

  // The same cases, and the same words, as shared/membership-words.test.ts, read from the phone's own messages.
  test("a hand-over says who made whom the owner, naming the reader you, and stands alone", () => {
    const runs = membershipRuns([
      system(
        "s1",
        { action: "owner_changed", actorId: "p_ada", personId: "p_grace" },
        "Ada made Grace the owner.",
      ),
      system(
        "s2",
        { action: "owner_changed", actorId: "p_grace", personId: "p_ada" },
        "Grace made Ada the owner.",
      ),
      system(
        "s3",
        { action: "owner_changed", actorId: "p_grace", personId: "p_ines" },
        "Grace made Ines the owner.",
      ),
    ]);
    expect([...runs.keys()]).toEqual(["s1", "s2", "s3"]);
    expect(membershipSaid(runs.get("s1") ?? [], names)).toBe(
      "You made Grace the owner",
    );
    expect(membershipSaid(runs.get("s2") ?? [], names)).toBe(
      "Grace made you the owner",
    );
    // Somebody the phone can't name now is said as the server says it.
    expect(membershipSaid(runs.get("s3") ?? [], names)).toBe(
      "Grace made Ines the owner.",
    );
  });
});

describe("what a message sends", () => {
  const picked = [
    { kind: "bot" as const, id: "b_plan", name: "Planner" },
    { kind: "person" as const, id: "p_grace", name: "Grace" },
    { kind: "bot" as const, id: "b_other", name: "Writer" },
  ];

  test("only the people and Bots picked from the @ list, and still in the words, in the order written", () => {
    expect(namedIn("@Grace can you ask @Planner", picked)).toEqual({
      botIds: ["b_plan"],
      personIds: ["p_grace"],
    });
    // Typed by hand, never picked: names nobody.
    expect(namedIn("@Lin hello", picked)).toEqual({
      botIds: [],
      personIds: [],
    });
  });

  test("a message naming Bots asks those; one naming none asks none, and names the people it mentions", () => {
    const asking: SendConversationMessageRequest = sharedSendBody(
      "m1",
      "@Planner @Writer go",
      { botIds: ["b_plan", "b_other", "b_plan"], personIds: [] },
    );
    expect(asking).toEqual({
      id: "m1",
      text: "@Planner @Writer go",
      botIds: ["b_plan", "b_other"],
    });
    expect(
      sharedSendBody("m2", "hi @Grace", { botIds: [], personIds: ["p_grace"] }),
    ).toEqual({
      id: "m2",
      text: "hi @Grace",
      botId: null,
      mentions: ["p_grace"],
    });
    const many = Array.from({ length: 30 }, (_, at) => `p${at}`);
    expect(
      sharedSendBody("m3", "all", { botIds: [], personIds: many }).mentions,
    ).toHaveLength(20);
  });

  test("the @ list opens on an @ that starts a word, and a pick finishes the name", () => {
    expect(mentionQuery("hey @Pla")).toBe("Pla");
    expect(mentionQuery("@")).toBe("");
    expect(mentionQuery("mail me at ada@example.com")).toBeNull();
    expect(mentionQuery("no at sign")).toBeNull();
    expect(withMention("hey @Pla", "Planner")).toBe("hey @Planner ");
  });
});

describe("a Bot's line", () => {
  test("only the person who asked can cancel or stop it", () => {
    expect(botLineControl("queued", true)).toBe("Cancel");
    expect(botLineControl("running", true)).toBe("Stop");
    expect(botLineControl("waiting", true)).toBe("Stop");
    expect(botLineControl("completed", true)).toBeNull();
    for (const status of ["queued", "running", "waiting"])
      expect(botLineControl(status, false)).toBeNull();
  });

  test("a waiting turn tells its asker what it waits for, and everyone else whom", () => {
    const line = {
      status: "waiting",
      text: "",
      reason: "Waiting for approval.",
    };
    expect(
      botLineNote(line, { mine: true, askedBy: "you", hasWords: false })?.text,
    ).toBe("Waiting for approval.");
    expect(
      botLineNote(line, { mine: false, askedBy: "Grace", hasWords: false })
        ?.text,
    ).toBe("Waiting on Grace.");
    expect(askedBySaid("p_grace", names)).toBe("Grace");
    expect(askedBySaid("p_ada", names)).toBe("you");
    expect(askedBySaid("p_gone", names)).toBe("someone who left");
    expect(waitingOnSaid("Planner", "Grace", "approval")).toBe(
      "Planner is waiting on Grace to approve something.",
    );
  });

  test("a followed run's words grow from its events, each once, and take over once they catch up", () => {
    let reply = EMPTY_REPLY;
    const events = [
      {
        type: "TEXT_MESSAGE_CONTENT",
        delta: "Hel",
        metadata: { cpki_event_id: "e1" },
      },
      {
        type: "TEXT_MESSAGE_CONTENT",
        delta: "Hel",
        metadata: { cpki_event_id: "e1" },
      },
      {
        type: "TOOL_CALL_START",
        toolCallId: "t1",
        toolCallName: "web_search",
        metadata: { cpki_event_id: "e2" },
      },
      {
        type: "TOOL_CALL_END",
        toolCallId: "t1",
        metadata: { cpki_event_id: "e3" },
      },
      {
        type: "TEXT_MESSAGE_CONTENT",
        delta: "lo",
        metadata: { cpki_event_id: "e4" },
      },
      { type: "RUN_FINISHED", metadata: { cpki_event_id: "e5" } },
    ];
    for (const event of events) reply = applyRunEvent(reply, event);
    expect(reply.text).toBe("Hello");
    expect(reply.steps).toEqual([
      { id: "t1", name: "web_search", done: true, arguments: "" },
    ]);
    expect(reply.ended).toBe("finished");
    expect(shownText("Hel", reply)).toBe("Hello");
    expect(shownText("Hello there", reply)).toBe("Hello there");
  });
});

test("the words the web app says", () => {
  expect(typingLine([])).toBeNull();
  expect(typingLine(["Ada"])).toBe("Ada is typing…");
  expect(typingLine(["Ada", "Grace"])).toBe("Ada and Grace are typing…");
  expect(typingLine(["Ada", "Grace", "Lin"])).toBe(
    "Several people are typing…",
  );
  expect(emptyLine(true, "Planner")).toBe(
    "Say something to Planner. Once someone else is here, start with @ and its name to ask it.",
  );
  expect(emptyLine(false, "Planner")).toBe(
    "Say something to everyone here. To ask a Bot, start with @ and its name.",
  );
  expect(sharedFailureSaid("CONVERSATION_ONLY_ASKER", "Refused.")).toBe(
    "Only the person who asked that Bot can do this.",
  );
  expect(sharedFailureSaid("SHARED_CONVERSATIONS_OFF", "Refused.")).toBe(
    "Shared conversations aren't available to you right now.",
  );
  expect(sharedFailureSaid(undefined, "Network down.")).toBe("Network down.");
});
