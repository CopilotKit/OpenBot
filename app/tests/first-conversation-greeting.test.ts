import { expect, test } from "bun:test";
import {
  firstConversationGreeting,
  wroteInAny,
} from "../src/lib/auth/greeting";
import type { AuthenticatedUser } from "../src/lib/auth/queries";

const user: AuthenticatedUser = {
  id: "u",
  email: "user@example.test",
  name: "Sam Julien",
  role: "member",
  onboarding: null,
  needsName: false,
};
test("greets by the saved name only with a confirmed empty conversation list", () => {
  expect(firstConversationGreeting(user, true)).toBe(
    "Hi Sam Julien, what would you like to work on?",
  );
  expect(firstConversationGreeting(user, false)).toBe("Start a conversation");
});
/*
 * REGRESSION: in Proactivity 2 a new organization's list holds the Chief of Staff's conversation
 * before the person has written anywhere (made on the first read of their Chief of Staff), and Home
 * said "Start a conversation" to everybody new. Rows as the server lists them.
 */
test("only conversations the person wrote in end the first conversation's greeting", () => {
  const chiefOfStaff = {
    id: "c1",
    name: "Chief of Staff",
    opening: null,
    lastMessageAt: null,
  };
  const checkIn = {
    id: "c2",
    name: "Morning check-in",
    opening: null,
    lastMessageAt: "2026-12-10T09:00:00.000Z",
  };
  const theirs = {
    id: "c3",
    name: "Plan the launch",
    opening: "Plan the launch",
    lastMessageAt: "2026-12-10T10:00:00.000Z",
  };
  expect(wroteInAny([])).toBe(false);
  expect(wroteInAny([chiefOfStaff])).toBe(false);
  expect(wroteInAny([chiefOfStaff, checkIn])).toBe(false);
  expect(wroteInAny([chiefOfStaff, theirs])).toBe(true);
  expect(firstConversationGreeting(user, !wroteInAny([chiefOfStaff]))).toBe(
    "Hi Sam Julien, what would you like to work on?",
  );
  // A server that predates `opening` sends none: every conversation counts, as before.
  const oldServersRow: { opening?: string | null } = {};
  expect(wroteInAny([oldServersRow])).toBe(true);
});
test("does not greet with a missing or placeholder name", () => {
  for (const value of [
    undefined,
    null,
    { ...user, name: "" },
    { ...user, needsName: true },
    { ...user, name: user.email },
  ]) {
    expect(firstConversationGreeting(value, true)).toBe("Start a conversation");
  }
});
