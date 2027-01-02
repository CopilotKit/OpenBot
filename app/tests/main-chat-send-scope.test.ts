import { describe, expect, test } from "bun:test";
import {
  canHandBack,
  composerLocked,
  driverOf,
  handBackBlocked,
  handBackDetail,
  offersTakeOver,
  reviewLabel,
} from "@/lib/main-chat/driver";
import {
  type ChatPlace,
  canTag,
  sendScope,
  sendScopeWords,
} from "@/lib/main-chat/send-scope";

/**
 * What Send will do with the Bots a person tagged, and who may type in a subthread. The words on the
 * line are what the person reads before sending, so they are part of what's under test here.
 */

const NAMES: Record<string, string> = {
  growth: "Growth",
  sales: "Sales",
  finance: "Finance",
};
const name = (id: string) => NAMES[id] ?? id;

const main: ChatPlace = { kind: "main", lead: "growth" };
const alone: ChatPlace = { kind: "subthread", lead: "growth", partners: [] };
const withSales: ChatPlace = {
  kind: "subthread",
  lead: "growth",
  partners: ["sales"],
};

describe("the line above the message box", () => {
  test("in the main chat, a tag is a Bot the main chat's own Bot works with, never a new subthread", () => {
    const scope = sendScope(main, ["sales", "finance"]);
    expect(scope).toEqual({
      action: "hand-off",
      botIds: ["sales", "finance"],
    });
    expect(scope && sendScopeWords(scope, name)).toBe(
      "Work with Sales and Finance",
    );
  });

  test("the main chat's own Bot is never a tag, and a repeated tag counts once", () => {
    expect(sendScope(main, ["growth"])).toBeNull();
    expect(sendScope(main, ["sales", "growth", "sales"])?.botIds).toEqual([
      "sales",
    ]);
  });

  test("inside a subthread, a tag adds a Bot that isn't in it; one already in it is messaged", () => {
    const added = sendScope(alone, ["sales"]);
    expect(added && sendScopeWords(added, name)).toBe(
      "Add to this subthread · Sales",
    );
    const messaged = sendScope(withSales, ["sales"]);
    expect(messaged && sendScopeWords(messaged, name)).toBe("Message Sales");
    const both = sendScope(withSales, ["sales", "finance"]);
    expect(both?.action).toBe("add");
  });

  test("the lead can be tagged in a subthread only once it has partners", () => {
    expect(canTag(alone, "growth")).toBe(false);
    expect(canTag(withSales, "growth")).toBe(true);
    expect(sendScope(withSales, ["growth"])?.action).toBe("message");
  });

  test("hidden with nothing tagged, and while replying to a request", () => {
    expect(sendScope(main, [])).toBeNull();
    expect(sendScope(main, ["sales"], { replying: true })).toBeNull();
  });
});

describe("who drives a subthread", () => {
  const subthread = { main: false, run: 3 };

  test("a driver the app doesn't know, or none, is read as the person: nothing locks by mistake", () => {
    expect(driverOf("bot")).toBe("bot");
    expect(driverOf("person")).toBe("person");
    expect(driverOf("team")).toBe("person");
    expect(driverOf(undefined)).toBe("person");
  });

  test("a subthread its Bot drives is locked; the main chat never is", () => {
    expect(
      composerLocked({ ...subthread, driver: "bot", tookOver: false }),
    ).toBe(true);
    expect(
      composerLocked({ ...subthread, driver: "person", tookOver: true }),
    ).toBe(false);
    expect(
      composerLocked({ main: true, run: 0, driver: "bot", tookOver: false }),
    ).toBe(false);
  });

  test("Hand back is offered only on a subthread the person took over", () => {
    expect(
      canHandBack({ ...subthread, driver: "person", tookOver: true }),
    ).toBe(true);
    expect(
      canHandBack({ ...subthread, driver: "person", tookOver: false }),
    ).toBe(false);
    expect(canHandBack({ ...subthread, driver: "bot", tookOver: false })).toBe(
      false,
    );
  });

  test("Hand back waits for a call, the queue, a message still sending and files still uploading", () => {
    const free = { inCall: false, queued: 0, sending: false, uploading: 0 };
    expect(handBackBlocked(free)).toBeNull();
    for (const held of [
      { inCall: true },
      { queued: 2 },
      { sending: true },
      { uploading: 1 },
    ])
      expect(handBackBlocked({ ...free, ...held })).not.toBeNull();
  });

  test("the bar's review button and the dialog name what still waits", () => {
    expect(reviewLabel({ kind: "approval" })).toBe("Review approval");
    expect(reviewLabel({ kind: "question" })).toBeNull();
    expect(
      handBackDetail({
        waiting: { kind: "approval" },
        computerStep: false,
        unsent: true,
      }),
    ).toBe("Your decision is still required. Your draft stays here.");
    expect(
      handBackDetail({
        waiting: { kind: "question" },
        computerStep: true,
        unsent: false,
      }),
    ).toBe(
      "This hands back the subthread only. Computer control stays the same.",
    );
  });

  test("the dock offers Take over only beside work in a subthread its Bot drives", () => {
    const mainChat = { id: "main", originConversationId: null };
    const driven = { id: "s1", originConversationId: "main", driver: "bot" };
    const takenOver = {
      id: "s2",
      originConversationId: "main",
      driver: "person",
    };
    const listed = [driven, takenOver];
    // From the main chat: its subthreads' requests, as read.
    expect(offersTakeOver("s1", mainChat, listed)).toBe(true);
    expect(offersTakeOver("s2", mainChat, listed)).toBe(false);
    // The main chat's own request, a run with no conversation, and one this screen hasn't read.
    expect(offersTakeOver("main", mainChat, listed)).toBe(false);
    expect(offersTakeOver(null, mainChat, listed)).toBe(false);
    expect(offersTakeOver("elsewhere", mainChat, listed)).toBe(false);
    // From inside a subthread: its own requests, while its Bot drives.
    expect(offersTakeOver("s1", driven, [])).toBe(true);
    expect(offersTakeOver("s2", takenOver, [])).toBe(false);
  });
});
