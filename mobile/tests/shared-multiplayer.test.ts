/**
 * Shared conversations on the phone in the new design (M7): a removed person loses it at once, mid-reply included;
 * who drives a shared subthread and Take over between people; the People sheet's confirmations and words; files on a
 * person's message. The rules are pure (src/shared-conversation/access.ts, driver.ts, people-words.ts,
 * shared-files.ts, run-follow.ts), so they are held here without a phone.
 */
import { describe, expect, test } from "bun:test";
import type {
  ConversationJoinToken,
  ConversationMember,
  ConversationMessage,
} from "../src/api/generated/model";
import {
  accessLost,
  forgetLost,
  markLost,
  onLost,
  refusedAsGone,
  turnsToFollow,
  wasLost,
} from "../src/shared-conversation/access";
import {
  afterTakeOver,
  canType,
  DRIVER_CHANGED,
  drivenState,
  driverAction,
  driverLine,
  driverOf,
} from "../src/shared-conversation/driver";
import {
  askToMention,
  takeMention,
} from "../src/shared-conversation/mention-request";
import {
  conversationCalled,
  leaveConfirmation,
  makeOwnerConfirmation,
  memberStatus,
  ownerNowSaid,
  peopleInOrder,
  personLine,
  personRows,
  removeBotConfirmation,
  removePersonConfirmation,
  selectedCount,
} from "../src/shared-conversation/people-words";
import {
  CLOSED_AS_GONE,
  followRun,
  type RunSocket,
} from "../src/shared-conversation/run-follow";
import {
  attachmentIdsOf,
  filesOn,
  sharedAttachingOffered,
  sizeSaid,
} from "../src/shared-conversation/shared-files";
import { sharedSendBody } from "../src/shared-conversation/words";

const line = (
  id: string,
  status: string,
  more: Partial<ConversationMessage> = {},
): ConversationMessage => ({
  id,
  role: "bot",
  personId: null,
  botId: "b_plan",
  text: "",
  status,
  createdAt: "2026-12-31T10:00:00Z",
  ...more,
});

describe("a removed person loses the conversation at once", () => {
  test("the socket's word, or a read refused as not found, is enough; a read that answers again clears it", () => {
    expect(wasLost("c1")).toBe(false);
    const heard: string[] = [];
    const stop = onLost("c1", () => heard.push("c1"));
    markLost("c1");
    expect(wasLost("c1")).toBe(true);
    expect(heard).toEqual(["c1"]);
    stop();
    markLost("c1");
    expect(heard).toEqual(["c1"]);
    forgetLost("c1");
    expect(wasLost("c1")).toBe(false);

    const notFound = { status: 404, code: "CONVERSATION_NOT_FOUND" };
    const quiet = {
      linesError: null,
      conversationError: null,
      conversationPending: false,
    };
    expect(accessLost({ ...quiet, told: true })).toBe(true);
    expect(accessLost({ ...quiet, told: false, linesError: notFound })).toBe(
      true,
    );
    expect(
      accessLost({ ...quiet, told: false, conversationError: notFound }),
    ).toBe(true);
    // A refused read being read again isn't an answer yet.
    expect(
      accessLost({
        ...quiet,
        told: false,
        conversationError: notFound,
        conversationPending: true,
      }),
    ).toBe(false);
    // Other failures (the network, a 500, a 403) are not losing it.
    expect(refusedAsGone({ status: 500 })).toBe(false);
    expect(refusedAsGone({ status: 403 })).toBe(false);
    expect(refusedAsGone(new Error("offline"))).toBe(false);
    expect(refusedAsGone("Not found")).toBe(false);
  });

  test("mid-reply, every live follow of a Bot's turn is dropped", () => {
    const lines = [
      line("m3", "running", { runId: "run_3" }),
      line("m2", "completed", { runId: "run_2" }),
      line("m1", "running", { runId: "run_1" }),
    ];
    expect(turnsToFollow(lines, false, 4).map((one) => one.id)).toEqual([
      "m1",
      "m3",
    ]);
    expect(turnsToFollow(lines, false, 1).map((one) => one.id)).toEqual(["m1"]);
    expect(turnsToFollow(lines, true, 4)).toEqual([]);
  });

  test("the thread socket closed as not found (4404) ends the follow as gone, never to be joined again", async () => {
    const token: ConversationJoinToken = {
      joinToken: "jt_1",
      expiresAt: "2026-12-31T11:00:00Z",
      threadId: "t_plan",
      runId: "run_3",
      realtime: { clientUrl: "/realtime", topic: "thread:t_plan" },
    };
    const follow = async (code: number | undefined) => {
      let socket: RunSocket | undefined;
      const ends: string[] = [];
      followRun(
        {
          token,
          runId: "run_3",
          onEvent: () => {},
          onEnd: (why) => ends.push(why),
        },
        {
          open() {
            socket = {
              send() {},
              close() {},
              onopen: null,
              onmessage: null,
              onerror: null,
              onclose: null,
            };
            return socket;
          },
          accessToken: async () => null,
          clientHeaders: () => ({}),
          server: "http://127.0.0.1:1",
        },
      );
      while (!socket) await Bun.sleep(1);
      const opened: RunSocket = socket;
      opened.onopen?.();
      opened.onclose?.(code === undefined ? undefined : { code });
      return ends;
    };
    expect(await follow(CLOSED_AS_GONE)).toEqual(["gone"]);
    // Any other drop may be joined again with a new token, as before.
    expect(await follow(1006)).toEqual(["closed"]);
    expect(await follow(undefined)).toEqual(["closed"]);
  });
});

describe("who drives a shared subthread, and Take over between people", () => {
  test("reads the server's driver as the web app does: only an exact bot locks the box", () => {
    // The web app's app/src/lib/main-chat/driver.ts (A3): driverOf, and composerLocked = driver is bot.
    expect(driverOf("bot")).toBe("bot");
    expect(driverOf("person")).toBe("person");
    expect(driverOf(undefined)).toBe("person");
    expect(driverOf(null)).toBe("person");
    expect(driverOf("robot")).toBe("person");
    expect(canType(drivenState({ driver: "bot" }))).toBe(false);
    expect(canType(drivenState({ driver: "person" }))).toBe(true);
    expect(canType(drivenState({}))).toBe(true);
  });

  test("another person driving (S6 driverPersonId) reads as them driving, with Take over; the driver types", () => {
    expect(
      drivenState(
        { driver: "person" },
        { me: "p_ada", driverPersonId: "p_grace" },
      ),
    ).toBe("person");
    expect(
      drivenState(
        { driver: "person" },
        { me: "p_ada", driverPersonId: "p_ada" },
      ),
    ).toBe("free");
    expect(
      drivenState({ driver: "person" }, { me: "p_ada", driverPersonId: null }),
    ).toBe("free");
    expect(driverLine("person", "Grace")).toEqual({
      lead: "Grace",
      rest: " is driving",
    });
    expect(driverAction("person")).toEqual({ label: "Take over", busy: false });
  });

  test("two people press Take over at once: one wins, the other reads someone else is driving until Refresh", () => {
    expect(afterTakeOver({ kind: "taken", driver: "person" })).toBe("free");
    expect(afterTakeOver({ kind: "refused", code: DRIVER_CHANGED })).toBe(
      "someoneElse",
    );
    expect(driverLine("someoneElse", "Research")).toEqual({
      lead: null,
      rest: "Someone else is driving",
    });
    expect(driverAction("someoneElse")).toEqual({
      label: "Refresh",
      busy: false,
    });
    expect(canType("someoneElse")).toBe(false);
    // No clear answer: locked, checking, until read again.
    expect(afterTakeOver({ kind: "lost" })).toBe("checking");
    expect(afterTakeOver({ kind: "refused", code: "NOT_A_SUBTHREAD" })).toBe(
      "checking",
    );
    expect(driverLine("checking", "Research")?.rest).toBe(
      "Checking who can act",
    );
    // While asking, Take over is busy and nothing can be typed.
    expect(driverAction("taking")).toEqual({ label: "Take over", busy: true });
    expect(canType("taking")).toBe(false);
    expect(driverLine("free", "Research")).toBeNull();
    expect(driverAction("free")).toBeNull();
  });
});

describe("the People sheet asks first, in the design's words", () => {
  test("Leave and Remove each confirm, saying what is lost and what stays", () => {
    expect(leaveConfirmation("Q4 planning")).toEqual({
      title: "Leave this conversation?",
      body: "You'll lose access to “Q4 planning”. Everyone else keeps the conversation.",
      action: "Leave",
    });
    expect(leaveConfirmation(undefined).body).toBe(
      "You'll lose access to this conversation. Everyone else keeps the conversation.",
    );
    expect(removePersonConfirmation("Grace Hopper")).toEqual({
      title: "Remove Grace Hopper?",
      body: "They'll lose access to this conversation. Previous messages will stay here.",
      action: "Remove",
    });
    expect(removeBotConfirmation("Research")).toEqual({
      title: "Remove Research?",
      body: "Everyone here will lose access to this Bot in this conversation. Previous messages will stay here.",
      action: "Remove",
    });
    expect(selectedCount(0)).toBe("0 selected");
    expect(selectedCount(3)).toBe("3 selected");
  });

  test("a conversation is named by its title, else by who else is in it, never by its Bots", () => {
    const others = (names: string[]) => ({ names, more: 0 });
    expect(
      conversationCalled({
        summary: "  Q4 planning ",
        others: others(["Grace"]),
      }),
    ).toBe("Q4 planning");
    expect(conversationCalled(undefined)).toBeUndefined();
    expect(conversationCalled({ summary: "", others: others(["Grace"]) })).toBe(
      "Grace and you",
    );
    expect(
      conversationCalled({
        summary: null,
        others: others(["Grace", "Linus", "Ada"]),
      }),
    ).toBe("Grace, Linus, Ada, and you");
    expect(
      conversationCalled({ summary: null, opening: "Plan the offsite" }),
    ).toBe("Plan the offsite");
  });

  test("the reader is You and first; a pending person says they haven't signed in; an unknown status reads as in it", () => {
    const people = [
      {
        userId: "p_grace",
        name: "Grace Hopper",
        email: "grace@example.com",
        creator: true,
      },
      {
        userId: "p_ada",
        name: "Ada Lovelace",
        email: "ada@example.com",
        creator: false,
      },
    ];
    const rows = peopleInOrder(people, "p_ada");
    expect(rows.map((row) => [row.title, row.self])).toEqual([
      ["You", true],
      ["Grace Hopper", false],
    ]);
    const member = (status?: string) =>
      ({
        kind: "person",
        id: "p_linus",
        name: null,
        email: "linus@example.com",
        status,
      }) as unknown as ConversationMember;
    expect(memberStatus(member("pending"))).toBe("pending");
    expect(memberStatus(member("member"))).toBe("member");
    expect(memberStatus(member("suspended"))).toBe("member");
    expect(memberStatus(member())).toBe("member");
    expect(personLine(people[1] as never, "pending")).toBe(
      "Hasn't signed in yet",
    );
    // The owner, as the web app's new People panel says it: still true once it is handed over, as "started it" isn't.
    expect(personLine(people[0] as never, "member")).toBe("Owner");
    expect(personLine(people[1] as never, "member")).toBeUndefined();
  });

  test("Make owner is offered by the owner only, on somebody else who has signed in and can post, and asks first in the web app's words", () => {
    // The sheet's rows decide by the rule both apps share (shared/people-actions.ts `rowOffers`).
    const person = (
      id: string,
      more: { creator?: boolean; access?: string; status?: string } = {},
    ) =>
      ({
        kind: "person",
        id,
        name: id,
        email: `${id}@example.com`,
        creator: more.creator ?? false,
        ...(more.access ? { access: more.access } : {}),
        ...(more.status ? { status: more.status } : {}),
      }) as unknown as ConversationMember;
    const offersOn = (
      grace: ConversationMember,
      me: string,
      busy: readonly string[] = [],
    ) =>
      personRows([person("p_ada", { creator: true }), grace], {
        me,
        busy: new Set(busy),
        offered: true,
      }).find((row) => row.person.userId === "p_grace")?.makeOwner;
    expect(offersOn(person("p_grace"), "p_ada")).toBe(true);
    expect(offersOn(person("p_grace", { access: "read_reply" }), "p_ada")).toBe(
      true,
    );
    // Not the owner; pending; read only, or an access the app doesn't know; a write out on the row.
    expect(offersOn(person("p_grace"), "p_grace")).toBe(false);
    expect(offersOn(person("p_grace", { status: "pending" }), "p_ada")).toBe(
      false,
    );
    expect(offersOn(person("p_grace", { access: "read" }), "p_ada")).toBe(
      false,
    );
    expect(offersOn(person("p_grace", { access: "comment" }), "p_ada")).toBe(
      false,
    );
    expect(offersOn(person("p_grace"), "p_ada", ["p_grace"])).toBe(false);
    // Never on the owner's own row, and the owner can't leave while Grace is in it.
    const own = personRows(
      [person("p_ada", { creator: true }), person("p_grace")],
      {
        me: "p_ada",
        busy: new Set(),
        offered: true,
      },
    ).find((row) => row.self);
    expect(own?.makeOwner).toBe(false);
    expect(own?.action).toBeNull();
    expect(makeOwnerConfirmation("Grace Hopper")).toEqual({
      title: "Make Grace Hopper the owner?",
      body: "They'll decide who is in this conversation, and you'll be able to leave it.",
      action: "Make owner",
    });
    expect(ownerNowSaid("Grace Hopper")).toBe("Grace Hopper is the owner now.");
  });

  test("tapping a Bot on the sheet starts a message to it, once", () => {
    expect(takeMention("c1")).toBeNull();
    askToMention("c1", { kind: "bot", id: "b_plan", name: "Planner" });
    expect(takeMention("c2")).toBeNull();
    expect(takeMention("c1")).toEqual({
      kind: "bot",
      id: "b_plan",
      name: "Planner",
    });
    expect(takeMention("c1")).toBeNull();
  });
});

describe("files on a person's message in a shared conversation", () => {
  test("offered only where the server takes them, and sent by id once up", () => {
    expect(
      sharedAttachingOffered({ sharedConversationAttachments: true }),
    ).toBe(true);
    expect(sharedAttachingOffered({})).toBe(false);
    expect(
      sharedAttachingOffered({ sharedConversationAttachments: false }),
    ).toBe(false);
    expect(sharedAttachingOffered(undefined)).toBe(false);
    expect(
      attachmentIdsOf([
        { id: "a1", uploading: false },
        { uploading: true },
        { id: "a2", uploading: false },
      ]),
    ).toEqual(["a1", "a2"]);
    const named = { botIds: ["b_plan"], personIds: [] };
    expect(sharedSendBody("m1", "Look", named, ["a1", "a1", "a2"])).toEqual({
      id: "m1",
      text: "Look",
      botIds: ["b_plan"],
      attachmentIds: ["a1", "a2"],
    });
    // Without files, nothing about them is sent: an older server never sees the field.
    expect(sharedSendBody("m1", "Look", named)).not.toHaveProperty(
      "attachmentIds",
    );
    const many = Array.from({ length: 12 }, (_, index) => `a${index}`);
    expect(
      sharedSendBody("m1", "Look", named, many).attachmentIds,
    ).toHaveLength(8);
  });

  test("everyone sees them on the message, with their sizes as the design says them", () => {
    expect(sizeSaid(512)).toBe("512 B");
    expect(sizeSaid(4000)).toBe("4 KB");
    expect(sizeSaid(2_516_582)).toBe("2.4 MB");
    expect(filesOn({})).toEqual([]);
    expect(
      filesOn({
        files: [
          { id: "a1", name: "Q4.csv", mimeType: "text/csv", sizeBytes: 49_152 },
        ],
      }),
    ).toEqual([{ id: "a1", name: "Q4.csv", size: "48 KB" }]);
  });
});
