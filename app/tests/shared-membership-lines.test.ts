import { expect, test } from "bun:test";
import {
  membershipRuns,
  membershipSaid,
} from "@openbot/shared/membership-words";
import type { GroupMessage } from "@/lib/groups";
import { membershipEventOf } from "@/lib/shared-conversations/wire";

/**
 * A shared conversation's membership lines, as the server writes them (a system line with an
 * event), read into the web app's own lines and said in the words the web app and OpenBot Mobile
 * share (shared/membership-words.ts): back-to-back lines by the same person merged, as Slack merges
 * joins, the reader named "you", and an action this app doesn't know said in the server's own
 * sentence.
 */

const who = {
  me: "priya",
  people: new Map([
    ["priya", "Priya"],
    ["marcus", "Marcus"],
    ["sam", "Sam"],
  ]),
  bots: new Map([["planner", "Planner"]]),
};

const line = (
  id: string,
  event: Record<string, string>,
  text = "Something changed.",
): GroupMessage => {
  const read = membershipEventOf({
    id,
    role: "system",
    personId: event.actorId ?? null,
    botId: event.botId ?? null,
    text,
    status: "completed",
    event: event as never,
  } as never);
  if (!read) throw new Error("not a membership line");
  return {
    id,
    channelId: "c",
    ownerUserId: "",
    agentId: null,
    text,
    status: "completed",
    createdAt: "",
    event: read,
  };
};

test("back-to-back adds by one person are one line, naming each person added", () => {
  const messages = [
    line("1", { action: "added", actorId: "priya", personId: "marcus" }),
    line("2", { action: "added", actorId: "priya", personId: "sam" }),
    line("3", { action: "bot_added", actorId: "marcus", botId: "planner" }),
  ];
  const heads = membershipRuns(messages);
  expect([...heads.keys()]).toEqual(["1", "3"]);
  expect(membershipSaid(heads.get("1") ?? [], who)).toBe(
    "You added Marcus and Sam",
  );
  expect(membershipSaid(heads.get("3") ?? [], who)).toBe(
    "Marcus added Planner",
  );
});

test("leaving and taking out read as Slack's lines do", () => {
  const left = membershipRuns([line("1", { action: "left", actorId: "sam" })]);
  expect(membershipSaid(left.get("1") ?? [], who)).toBe("Sam left");
  const removed = membershipRuns([
    line("2", { action: "removed", actorId: "marcus", personId: "priya" }),
  ]);
  expect(membershipSaid(removed.get("2") ?? [], who)).toBe(
    "Marcus removed you",
  );
});

/*
 * As it really is: whoever was taken out, left or was a Bot taken out is no longer in the
 * conversation, so not among the names the app has. Read from those alone the lines said "You
 * removed someone", "Someone left" and "a Bot no longer here" (end-to-end run, 16 Dec 2026).
 */
test("someone or a Bot no longer in the conversation is still named in its line", () => {
  const removed = membershipRuns([
    line(
      "1",
      { action: "removed", actorId: "priya", personId: "ines" },
      "Priya Shah removed Ines Duarte.",
    ),
  ]);
  expect(membershipSaid(removed.get("1") ?? [], who)).toBe(
    "Priya Shah removed Ines Duarte.",
  );
  const left = membershipRuns([
    line("2", { action: "left", actorId: "lin" }, "Lin Wu left."),
  ]);
  expect(membershipSaid(left.get("2") ?? [], who)).toBe("Lin Wu left.");
  const botRemoved = membershipRuns([
    line(
      "3",
      { action: "bot_removed", actorId: "marcus", botId: "courier" },
      "Marcus Lee removed Courier.",
    ),
  ]);
  expect(membershipSaid(botRemoved.get("3") ?? [], who)).toBe(
    "Marcus Lee removed Courier.",
  );
  for (const run of [removed, left, botRemoved])
    for (const events of run.values())
      expect(membershipSaid(events, who)).not.toMatch(
        /someone|no longer here/i,
      );
});

test("an action this app doesn't know is said in the server's own words", () => {
  const heads = membershipRuns([
    line(
      "1",
      { action: "renamed", actorId: "marcus" },
      "Marcus renamed the conversation.",
    ),
  ]);
  expect(membershipSaid(heads.get("1") ?? [], who)).toBe(
    "Marcus renamed the conversation.",
  );
});

test("a hand-over says who made whom the owner, naming the reader you, and stands alone", () => {
  const messages = [
    line("1", {
      action: "owner_changed",
      actorId: "priya",
      personId: "marcus",
    }),
    line("2", {
      action: "owner_changed",
      actorId: "marcus",
      personId: "priya",
    }),
    line(
      "3",
      { action: "owner_changed", actorId: "marcus", personId: "gone" },
      "Marcus made Lin the owner.",
    ),
  ];
  const heads = membershipRuns(messages);
  expect([...heads.keys()]).toEqual(["1", "2", "3"]);
  expect(membershipSaid(heads.get("1") ?? [], who)).toBe(
    "You made Marcus the owner",
  );
  expect(membershipSaid(heads.get("2") ?? [], who)).toBe(
    "Marcus made you the owner",
  );
  // Somebody the app can't name now is said as the server says it.
  expect(membershipSaid(heads.get("3") ?? [], who)).toBe(
    "Marcus made Lin the owner.",
  );
});

test("taking it over says who took it over, naming the reader you, each its own line", () => {
  const heads = membershipRuns([
    line("1", { action: "took_over", actorId: "marcus" }),
    line("2", { action: "took_over", actorId: "priya" }),
    line("3", { action: "took_over", actorId: "priya" }),
    line(
      "4",
      { action: "took_over", actorId: "lin" },
      "Lin Wu took over this conversation.",
    ),
  ]);
  expect([...heads.keys()]).toEqual(["1", "2", "3", "4"]);
  expect(membershipSaid(heads.get("1") ?? [], who)).toBe(
    "Marcus took over this conversation",
  );
  expect(membershipSaid(heads.get("2") ?? [], who)).toBe(
    "You took over this conversation",
  );
  // Somebody the app can't name now is said as the server says it.
  expect(membershipSaid(heads.get("4") ?? [], who)).toBe(
    "Lin Wu took over this conversation.",
  );
});

test("an ordinary line is not a membership line", () => {
  expect(
    membershipEventOf({
      id: "m",
      role: "user",
      personId: "priya",
      botId: null,
      text: "hello",
      status: "completed",
    } as never),
  ).toBeNull();
});
