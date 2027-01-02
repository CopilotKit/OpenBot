/**
 * A shared conversation's rules on the phone, held to the web app's: each case runs through the phone's function and
 * the web app's (or shared/'s) and the two must answer the same. The phone keeps these as hand copies, because it
 * can't import the web app (mobile/AGENTS.md); this is what stops one drifting from the other
 * (tests/web-rule-copies.test.ts).
 *
 * Where the phone differs from the web app today, the case is `test.failing`: the web app is the reference, and the
 * difference is reported to be fixed on the phone.
 */
import { describe, expect, test } from "bun:test";
import * as webCompose from "../../app/src/components/channels/compose-state";
import { answersQuestion as webAnswersQuestion } from "../../app/src/components/channels/group-chat";
import * as webInviteField from "../../app/src/components/channels/invite-field";
import * as webTurnStreams from "../../app/src/components/channels/use-shared-turn-streams";
import * as webTyping from "../../app/src/components/channels/use-typing";
import * as webLeave from "../../app/src/components/shared-conversation/leave-conversation";
import { subthreadTitle as webSubthreadTitle } from "../../app/src/lib/channels/label";
import { ClientError } from "../../app/src/lib/client";
import { deploymentKeys } from "../../app/src/lib/deployment/queries";
import * as webGroups from "../../app/src/lib/groups";
import type { GroupConversation, GroupPerson } from "../../app/src/lib/groups";
import * as webLive from "../../app/src/lib/live/shared-live";
import * as webReply from "../../app/src/lib/live/run-reply";
import * as webDriver from "../../app/src/lib/main-chat/driver";
import * as webPeopleWords from "../../app/src/lib/organizations/words";
import * as webWire from "../../app/src/lib/shared-conversations/wire";
import * as webTeams from "../../app/src/lib/teams/queries";
import * as sharedMembership from "../../shared/membership-words";
import { withoutOpenBotNotes } from "../../shared/openbot-notes";
import type {
  ConversationMember,
  ConversationMessage,
} from "../src/api/generated/model";
import * as phoneDriver from "../src/shared-conversation/driver";
import * as phoneLive from "../src/shared-conversation/live";
import * as phoneRules from "../src/shared-conversation/people-rules";
import * as phonePeopleWords from "../src/shared-conversation/people-words";
import * as phoneReply from "../src/shared-conversation/run-reply";
import * as phoneReads from "../src/shared-conversation/shared-reads";
import * as phoneWords from "../src/shared-conversation/words";

/*
 * The web app's own query cache, from the web app's packages: the root's `bun test` runs this file without the phone's
 * packages installed (mobile/tests/with-packages/run.ts runs the files that need them), so a bare import of the package
 * from here isn't found.
 */
const { QueryClient } = (await import(
  Bun.resolveSync(
    "@tanstack/react-query",
    new URL("../../app/", import.meta.url).pathname,
  )
)) as typeof import("@tanstack/react-query");

/** The web app's people, as its groups read them from the same member list. */
function webPeople(members: readonly ConversationMember[]): GroupPerson[] {
  return members
    .filter((member) => member.kind === "person")
    .map((member) => {
      const status = (member as { status?: unknown }).status;
      return {
        userId: member.id,
        email: member.email ?? "",
        name: member.name,
        creator: member.creator ?? false,
        ...(member.access !== undefined ? { access: member.access } : {}),
        ...(status === "pending" ? { status: "pending" as const } : {}),
      };
    });
}

describe("who drives a conversation", () => {
  test("the server's open string reads the same on both", () => {
    for (const value of ["bot", "person", "robot", "", undefined, null])
      expect(phoneDriver.driverOf(value)).toBe(
        webDriver.driverOf(value as Parameters<typeof webDriver.driverOf>[0]),
      );
  });
});

describe("a shared conversation's live frames", () => {
  const ORG = "org_work";
  const frames: Record<string, unknown>[] = [
    {
      organizationId: ORG,
      conversationId: "c1",
      turn: {
        messageId: "m1",
        botId: "research",
        status: "running",
        runId: "run_1",
      },
    },
    {
      organizationId: ORG,
      conversationId: "c1",
      turn: { messageId: "m1", botId: "research", status: "completed" },
    },
    {
      organizationId: ORG,
      conversationId: "c1",
      turn: { messageId: "m1", botId: "research", status: "queued", runId: "" },
    },
    {
      organizationId: ORG,
      conversationId: "c1",
      present: [
        { personId: "ada", name: "Ada" },
        { personId: "grace", name: "" },
      ],
    },
    { organizationId: ORG, conversationId: "c1", present: [] },
    {
      organizationId: ORG,
      conversationId: "c1",
      present: [{ personId: "ada" }],
    },
    {
      organizationId: ORG,
      conversationId: "c1",
      typing: { personId: "grace", name: "Grace" },
    },
    { organizationId: ORG, conversationId: "c1", typing: null },
    // A conversation's activity carries a channelId and is never one of these.
    {
      organizationId: ORG,
      conversationId: "c1",
      channelId: "c1",
      turn: { messageId: "m1", botId: "research", status: "running" },
    },
    {
      organizationId: ORG,
      conversationId: "",
      typing: { personId: "a", name: "A" },
    },
    { conversationId: "c1", typing: { personId: "a", name: "A" } },
    {
      organizationId: ORG,
      conversationId: "c1",
      turn: { messageId: "m1", botId: "", status: "running" },
    },
    { organizationId: ORG, conversationId: "c1" },
    // Another organization's frame: the web drops it, the phone hands its organization on for the socket to drop.
    {
      organizationId: "org_other",
      conversationId: "c1",
      typing: { personId: "grace", name: "Grace" },
    },
  ];

  test("every frame reads the same on both", () => {
    for (const frame of frames) {
      const phone = phoneLive.readSharedFrame(frame);
      const web = webLive.parseSharedLive(JSON.stringify(frame), ORG);
      expect(
        phone && phone.organizationId === ORG ? phone.frame : null,
      ).toEqual(web);
    }
  });

  test("listeners hear their own conversation's frames, one that throws keeps none from the others, and stop", () => {
    const heard = (live: typeof phoneLive | typeof webLive, id: string) => {
      const got: string[] = [];
      const quiet = console.error;
      console.error = () => {};
      try {
        const stopThrowing = live.onSharedLive(id, () => {
          throw new Error("a listener that fails");
        });
        const stop = live.onSharedLive(id, (frame) => got.push(frame.kind));
        const other = live.onSharedLive(`${id}-other`, () => got.push("wrong"));
        live.deliverSharedLive({
          kind: "typing",
          conversationId: id,
          personId: "ada",
          name: "Ada",
        });
        stop();
        live.deliverSharedLive({
          kind: "presence",
          conversationId: id,
          present: [],
        });
        stopThrowing();
        other();
      } finally {
        console.error = quiet;
      }
      return got;
    };
    expect(heard(phoneLive, "phone-c")).toEqual(heard(webLive, "web-c"));
  });
});

describe("who is in it, and what each row offers", () => {
  test("what somebody is called, and the words beside them", () => {
    expect(phoneRules.DEACTIVATED).toBe(webPeopleWords.DEACTIVATED);
    expect(phoneRules.UNNAMED_PERSON).toBe(webPeopleWords.UNNAMED_PERSON);
    for (const person of [
      { name: "Ada Lovelace", email: "ada@example.com" },
      { name: "  Ada  ", email: "ada@example.com" },
      { name: null, email: "grace@example.com" },
      { name: "", email: " grace@example.com " },
      { name: "   ", email: "" },
      { name: null, email: "" },
    ])
      expect(phoneRules.personName(person)).toBe(
        webPeopleWords.personName(person),
      );
  });

  test("a people search sends what the web app's sends, offers as many, and waits as long for typing to rest", () => {
    expect(phoneRules.PEOPLE_OFFERED).toBe(webTeams.PEOPLE_OFFERED);
    // The web app's people search in a conversation (its add field), not its sidebar's conversation search.
    expect(phoneRules.SEARCH_DEBOUNCE_MS).toBe(webInviteField.DEBOUNCE_MS);
    for (const typed of [
      "Ada",
      "  Ada Lovelace ",
      "GRACE@Example.com",
      "",
      "  ",
    ])
      expect(phoneRules.peopleSearchText(typed)).toBe(
        webTeams.peopleSearchText(typed),
      );
  });

  test("New chat's To: takes a Bot as the web app's does", () => {
    const bot = (id: string) => ({
      id,
      name: id,
      seed: null,
      finish: undefined,
    });
    const cases = [
      { held: [], next: "a" },
      { held: ["a", "b"], next: "a" },
      { held: ["a", "b"], next: "c" },
      {
        held: Array.from({ length: 20 }, (_, index) => `bot-${index}`),
        next: "one-more",
      },
    ];
    for (const { held, next } of cases)
      expect(
        phoneRules.withBot(held.map(bot), bot(next)).map((one) => one.id),
      ).toEqual(
        webCompose
          .addRecipient(
            held.map((id) => ({ id, name: id })),
            { id: next, name: next },
          )
          .map((one) => one.id),
      );
  });

  const member = (
    id: string,
    extra: Partial<ConversationMember> & { status?: "pending" } = {},
  ): ConversationMember => ({
    kind: "person",
    id,
    name: id[0]?.toUpperCase() + id.slice(1),
    email: `${id}@example.com`,
    creator: false,
    ...extra,
  });
  const lists: Record<string, ConversationMember[]> = {
    "the owner and two others": [
      member("ada", { creator: true }),
      member("grace"),
      member("lin"),
      { kind: "bot", id: "research", name: "Research" },
    ],
    "the owner alone": [member("ada", { creator: true })],
    "somebody pending": [
      member("ada", { creator: true }),
      member("new", { status: "pending", name: null }),
    ],
    "somebody who may only read": [
      member("ada", { creator: true }),
      member("grace", { access: "read" }),
      member("lin", { access: "read_reply" }),
    ],
    "no owner in the list": [member("grace"), member("lin")],
  };

  test("every row offers the reader what the web app's offers", () => {
    for (const [, members] of Object.entries(lists)) {
      const people = webPeople(members);
      for (const me of [...people.map((one) => one.userId), undefined]) {
        const rows = phonePeopleWords.personRows(members, {
          me,
          busy: new Set(),
          offered: true,
        });
        for (const row of rows) {
          const web = webGroups.sharedRowOffers(
            people.find(
              (one) => one.userId === row.person.userId,
            ) as GroupPerson,
            people,
            me,
          );
          expect({
            action: row.action,
            makeOwner: row.makeOwner,
          }).toEqual({
            action: web.leave ? "Leave" : web.remove ? "Remove" : null,
            makeOwner: web.makeOwner,
          });
        }
      }
    }
  });

  test("the People sheet says what the web app's People panel says", async () => {
    const panel = await Bun.file(
      new URL(
        "../../app/src/components/shared-conversation/people-panel.tsx",
        import.meta.url,
      ),
    ).text();
    const said = [
      phonePeopleWords.removePersonConfirmation("Grace").body,
      phonePeopleWords.removeBotConfirmation("Research").body,
      phonePeopleWords.makeOwnerConfirmation("Grace").body,
    ];
    for (const line of said) expect(panel).toContain(line);
    expect(panel).toContain("is the owner now.");
    expect(phonePeopleWords.ownerNowSaid("Grace")).toBe(
      "Grace is the owner now.",
    );
    expect(panel).toContain("the owner?`");
    expect(phonePeopleWords.makeOwnerConfirmation("Grace").title).toBe(
      "Make Grace the owner?",
    );
  });

  test("leaving a conversation with no name says what the web app says", () => {
    expect(
      phonePeopleWords.leaveConfirmation(
        phonePeopleWords.conversationCalled(undefined),
      ).body,
    ).toBe(webLeave.leaveConversationOutcome(undefined));
  });

  test("leaving a named conversation quotes its name, as the web app does", () => {
    expect(
      phonePeopleWords.leaveConfirmation(
        phonePeopleWords.conversationCalled({
          summary: "Q4 planning",
          others: { names: ["Grace"], more: 0 },
        }),
      ).body,
    ).toBe(webLeave.leaveConversationOutcome("Q4 planning"));
  });

  test("leaving names the conversation by the title the web app's Leave names it by", () => {
    // The web app's Leave dialog names it by subthreadTitle (app/src/lib/channels/label.ts), never by its Bots.
    for (const conversation of [
      { summary: "  Q4 planning ", others: { names: ["Grace"], more: 0 } },
      { summary: null, opening: "Plan the offsite", others: undefined },
      { summary: "", others: { names: ["Grace", "Research"], more: 0 } },
      { summary: null, others: { names: ["A", "B", "C", "D", "E"], more: 3 } },
      { summary: null, opening: null },
    ])
      expect(
        phonePeopleWords.leaveConfirmation(
          phonePeopleWords.conversationCalled(conversation),
        ).body,
      ).toBe(
        webLeave.leaveConversationOutcome(webSubthreadTitle(conversation)),
      );
  });
});

describe("a Bot's run as it streams", () => {
  const NOTE =
    "\n\nNo card is shown to the person for this. Say what it found in your reply.";
  const runs: Record<string, phoneReply.RunEvent[]> = {
    "words in pieces": [
      { type: "RUN_STARTED" },
      { type: "TEXT_MESSAGE_START", messageId: "m" },
      { type: "TEXT_MESSAGE_CONTENT", delta: "Here is " },
      { type: "TEXT_MESSAGE_CONTENT", delta: "the plan." },
      { type: "TEXT_MESSAGE_CONTENT" },
      { type: "RUN_FINISHED" },
    ],
    "a tool call, its arguments and its answer": [
      { type: "TOOL_CALL_START", toolCallId: "t1", toolCallName: "search" },
      { type: "TOOL_CALL_ARGS", toolCallId: "t1", delta: '{"q":' },
      { type: "TOOL_CALL_ARGS", toolCallId: "t1", delta: '"flights"}' },
      { type: "TOOL_CALL_ARGS", toolCallId: "t1", delta: "" },
      { type: "TOOL_CALL_END", toolCallId: "t1" },
      {
        type: "TOOL_CALL_RESULT",
        toolCallId: "t1",
        content: `Found 3 flights.${NOTE}`,
      },
      { type: "TOOL_CALL_START", toolCallId: "t1", toolCallName: "again" },
      { type: "TOOL_CALL_START", toolCallId: "t2", toolCallName: "chart" },
      { type: "TOOL_CALL_RESULT", toolCallId: "t2", content: [{ a: 1 }] },
      { type: "TOOL_CALL_RESULT", toolCallId: "t9", content: "nobody's" },
      { type: "TOOL_CALL_ARGS", toolCallId: "t9", delta: "x" },
      { type: "RUN_ERROR", message: "It stopped." },
    ],
    "an event that arrives twice": [
      {
        type: "TEXT_MESSAGE_CONTENT",
        delta: "Once",
        metadata: { cpki_event_id: "e1" },
      },
      {
        type: "TEXT_MESSAGE_CONTENT",
        delta: "Once",
        metadata: { cpki_event_id: "e1" },
      },
      {
        type: "TEXT_MESSAGE_CONTENT",
        delta: ", then more.",
        metadata: { cpki_event_id: "e2" },
      },
      { type: "TOOL_CALL_START", toolCallId: "t1", toolCallName: "search" },
      { type: "TOOL_CALL_RESULT", toolCallId: "t1", content: null },
    ],
  };

  test("the phone folds each run into what the web app's fold draws", () => {
    expect(phoneReply.EMPTY_REPLY.text).toBe(webReply.EMPTY_REPLY.text);
    for (const events of Object.values(runs)) {
      const phone = events.reduce(
        phoneReply.applyRunEvent,
        phoneReply.EMPTY_REPLY,
      );
      const web = events.reduce(webReply.applyRunEvent, webReply.EMPTY_REPLY);
      expect({
        text: phone.text,
        steps: phone.steps,
        ended: phone.ended,
        seen: [...phone.seen],
      }).toEqual({
        text: web.text,
        // The phone reads a step's answer without OpenBot's notes to the model, where it enters (shared/openbot-notes).
        steps: web.steps.map((step) =>
          step.result === undefined
            ? step
            : { ...step, result: withoutOpenBotNotes(step.result) },
        ),
        ended: web.ended,
        seen: [...web.seen],
      });
    }
  });
});

describe("what a shared conversation says and sends", () => {
  const line = (
    id: string,
    extra: Partial<ConversationMessage>,
  ): ConversationMessage =>
    ({
      id,
      role: "system",
      text: "",
      createdAt: "2026-12-01T09:00:00.000Z",
      ...extra,
    }) as ConversationMessage;
  const transcript: ConversationMessage[] = [
    line("1", {
      text: "Ada added Grace",
      event: { action: "added", actorId: "ada", personId: "grace" },
    }),
    line("2", {
      text: "Ada added Lin",
      event: { action: "added", actorId: "ada", personId: "lin" },
    }),
    line("3", {
      text: "Ada added Research",
      event: { action: "bot_added", actorId: "ada", botId: "research" },
    }),
    line("4", { role: "user", text: "Hello" }),
    line("5", {
      text: "Grace left",
      event: { action: "left", actorId: "grace", personId: "grace" },
    }),
    line("6", { text: "An old server's line" }),
    line("7", {
      text: "Started from a group",
      event: {
        action: "started",
        actorId: "ada",
        startedFrom: { conversationId: "g1", name: "Q4" },
      } as ConversationMessage["event"],
    }),
  ];

  test("a membership line reads into the same event, and lines group into the same runs", () => {
    expect(phoneWords.MAX_MENTIONS).toBe(webWire.MAX_MENTIONS);
    for (const message of transcript)
      expect(phoneWords.membershipEventOf(message)).toEqual(
        webWire.membershipEventOf(message as never),
      );
    expect(phoneWords.membershipRuns(transcript)).toEqual(
      sharedMembership.membershipRuns(
        transcript.map((message) => ({
          id: message.id,
          event: webWire.membershipEventOf(message as never),
        })),
      ),
    );
  });

  test("the line over the box while others type", () => {
    for (const names of [
      [],
      ["Ada"],
      ["Ada", "Grace"],
      ["Ada", "Grace", "Lin"],
    ])
      expect(phoneWords.typingLine(names)).toBe(webTyping.typingLine(names));
  });

  test("what answers the person's own open question", () => {
    const question = { asker: "research" };
    for (const named of [
      { botIds: [], personIds: [] },
      { botIds: ["research"], personIds: [] },
      { botIds: [], personIds: ["grace"] },
      { botIds: ["writer"], personIds: ["grace"] },
    ])
      expect(phoneWords.answersQuestion(named)).toBe(
        webAnswersQuestion(true, question, {
          agentId: null,
          agentIds: named.botIds,
          personIds: named.personIds,
        }),
      );
  });

  test("the refusals' codes are the web app's", () => {
    expect(phoneWords.SHARED_CONVERSATIONS_OFF).toBe(
      webGroups.SHARED_CONVERSATIONS_OFF,
    );
    expect(phoneWords.SHARED_CONVERSATION_PERSON_UNAVAILABLE).toBe(
      webGroups.SHARED_CONVERSATION_PERSON_UNAVAILABLE,
    );
    expect(phoneWords.CONVERSATION_ONLY_ASKER).toBe(
      webGroups.CONVERSATION_ONLY_ASKER,
    );
  });

  const refused = (code: string | undefined, said: string) =>
    new ClientError(said, code === undefined ? 500 : 403, code);
  const saidOnBoth = (code: string | undefined) => {
    const message = "The server's own words.";
    return {
      phone: phoneWords.sharedFailureSaid(code, message),
      web: webGroups.sharedRefusalSaid(refused(code, message)) ?? message,
    };
  };

  test("a refusal in the person's words", () => {
    for (const code of [
      webGroups.SHARED_CONVERSATION_PERSON_UNAVAILABLE,
      webGroups.SHARED_CONVERSATIONS_OFF,
      webGroups.CONVERSATION_ONLY_ASKER,
      "SOMETHING_ELSE",
      undefined,
    ]) {
      const { phone, web } = saidOnBoth(code);
      expect(phone).toBe(web);
    }
  });

  /** What the web app reads again after a refusal, watched on a real query cache. */
  const webRereads = (code: string | undefined) => {
    const cache = new QueryClient();
    const offerKey = [...deploymentKeys.all, "shared-conversations"];
    const peopleKey = webGroups.groupKeys.detail("c1");
    cache.setQueryData(offerKey, true);
    cache.setQueryData(peopleKey, { membersReadAt: 1 });
    webGroups.noteSharedRefusal(cache, refused(code, "Refused."));
    return {
      offer: cache.getQueryState(offerKey)?.isInvalidated ?? false,
      people: cache.getQueryState(peopleKey)?.isInvalidated ?? false,
    };
  };

  test("a refusal reads again what it says has changed", () => {
    for (const code of [
      webGroups.SHARED_CONVERSATIONS_OFF,
      webGroups.CONVERSATION_ONLY_ASKER,
      webGroups.SHARED_CONVERSATION_PERSON_UNAVAILABLE,
      "SOMETHING_ELSE",
      undefined,
    ])
      expect(phoneWords.sharedRefusalRereads(code)).toEqual(webRereads(code));
  });

  test("a read-only member's refusal reads the conversation's people again", () => {
    expect(
      phoneWords.sharedRefusalRereads(webGroups.CONVERSATION_READ_ONLY),
    ).toEqual(webRereads(webGroups.CONVERSATION_READ_ONLY));
  });

  test("a read-only member's refusal in the person's words", () => {
    const { phone, web } = saidOnBoth(webGroups.CONVERSATION_READ_ONLY);
    expect(phone).toBe(web);
  });

  test("a full conversation's refusal in the person's words", () => {
    const { phone, web } = saidOnBoth(webGroups.CONVERSATION_PEOPLE_LIMIT);
    expect(phone).toBe(web);
  });
});

describe("how often it is read and heard", () => {
  test("the timings are the web app's", () => {
    expect(phoneReads.MAX_LIVE_TURNS).toBe(webTurnStreams.MAX_LIVE_TURNS);
    expect(phoneReads.TYPING_EVERY_MS).toBe(webTyping.TYPING_EVERY_MS);
    expect(phoneReads.TYPING_SHOWN_MS).toBe(webTyping.TYPING_SHOWN_MS);
    expect(phoneReads.SHARED_STREAM_MS).toBe(webGroups.GROUP_STREAM_MS);
    expect(phoneReads.SHARED_PAGE).toBe(webGroups.GROUP_PAGE);
  });

  test("a turn still owed an answer is read again as the web app reads it", () => {
    const now = Date.parse("2026-12-01T10:00:00.000Z");
    const at = (minutesAgo: number) =>
      new Date(now - minutesAgo * 60_000).toISOString();
    const line = (
      id: string,
      status: string,
      minutesAgo: number,
      agentId: string | null = "research",
    ) => ({ id, status, createdAt: at(minutesAgo), agentId });
    const cases = [
      { lines: [], streamed: [] },
      { lines: [line("a", "queued", 1)], streamed: [] },
      { lines: [line("a", "running", 1)], streamed: [] },
      { lines: [line("a", "running", 1)], streamed: ["a"] },
      { lines: [line("a", "running", 11)], streamed: [] },
      { lines: [line("a", "completed", 1)], streamed: [] },
      { lines: [line("a", "waiting", 1)], streamed: [] },
      // A person's last line owes nothing in a shared conversation: a Bot answers only when named.
      { lines: [line("p", "completed", 1, null)], streamed: [] },
      {
        lines: [line("a", "completed", 3), line("b", "queued", 2)],
        streamed: [],
      },
    ];
    for (const { lines, streamed } of cases) {
      const set = new Set(streamed);
      expect(
        phoneReads.streamingReply(
          lines as unknown as ConversationMessage[],
          set,
          now,
        ),
      ).toBe(
        webGroups.streamingReply(
          { messages: lines } as unknown as GroupConversation,
          now,
          true,
          set,
        ),
      );
    }
  });
});
