import { expect, test } from "bun:test";
import { firstConversationGreeting, firstName } from "../src/lib/auth/greeting";
import type { AuthenticatedUser } from "../src/lib/auth/queries";

const user: AuthenticatedUser = {
  id: "u",
  email: "user@example.test",
  name: "Sam Julien",
  role: "member",
  onboarding: null,
  needsName: false,
};
test("greets by first name: asked what to work on the first time, welcomed back after", () => {
  expect(firstConversationGreeting(user, true)).toBe(
    "Hi Sam, what would you like to work on?",
  );
  expect(firstConversationGreeting(user, false)).toBe("Welcome back, Sam");
});
test("a first name is the first word of the saved name", () => {
  expect(firstName({ ...user, name: "  Ana  María Ruiz " })).toBe("Ana");
  expect(firstName({ ...user, name: "Cher" })).toBe("Cher");
});
test("with a missing or placeholder name, a neutral line", () => {
  for (const value of [
    undefined,
    null,
    { ...user, name: "" },
    { ...user, name: "   " },
    { ...user, needsName: true },
    { ...user, name: user.email },
  ]) {
    for (const first of [true, false])
      expect(firstConversationGreeting(value, first)).toBe(
        "What would you like to work on?",
      );
    expect(firstName(value)).toBeUndefined();
  }
});
