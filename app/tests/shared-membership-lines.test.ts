import { expect, test } from "bun:test";
import {
  membershipRuns,
  membershipSaid,
} from "@/components/channels/group-chat";
import type { GroupMessage } from "@/lib/groups";
import { membershipEventOf } from "@/lib/shared-conversations/wire";

/**
 * A shared conversation's membership lines, as the server writes them (a system line with an
 * event) and as the transcript says them: back-to-back lines by the same person merged, as Slack
 * merges joins, the reader named "you", and an action this app doesn't know said in the server's
 * own sentence.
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
  const { heads } = membershipRuns(messages);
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
  expect(membershipSaid(left.heads.get("1") ?? [], who)).toBe("Sam left");
  const removed = membershipRuns([
    line("2", { action: "removed", actorId: "marcus", personId: "priya" }),
  ]);
  expect(membershipSaid(removed.heads.get("2") ?? [], who)).toBe(
    "Marcus removed you",
  );
});

test("an action this app doesn't know is said in the server's own words", () => {
  const { heads } = membershipRuns([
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
