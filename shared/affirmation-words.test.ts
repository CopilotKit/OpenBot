import { describe, expect, test } from "bun:test";
import {
  heldAnnouncement,
  heldHint,
  isBareAffirmation,
} from "./affirmation-words";

/*
 * The rule the server holds a send by while a request waits on the person: only a message that
 * agrees and says nothing more is held. Real inputs, as people type them in a chat.
 */
describe("a bare agreement", () => {
  test.each([
    "yes",
    "Yes!",
    "YES",
    "yep",
    "yeah.",
    "ok",
    "OK!!",
    "okay",
    "sure",
    "  yes  ",
    "yes please",
    "Yes, please.",
    "yes thanks",
    "go ahead",
    "Go ahead!",
    "do it",
    "approve",
    "allow",
    "yes?",
    "yes…",
    "ok, do it",
  ])("%p is held", (text) => {
    expect(isBareAffirmation(text)).toBe(true);
  });

  test.each([
    "yes, but use EMEA",
    "yes but only the renewals",
    "ok so what's next",
    "no",
    "nope",
    "stop",
    "",
    "   ",
    "yesterday",
    "okay let me think about it",
    "sure, and also email Dana",
    "approve the refund for the second order",
    "yes yes yes yes yes yes yes yes yes yes yes yes yes",
  ])("%p is an ordinary message", (text) => {
    expect(isBareAffirmation(text)).toBe(false);
  });
});

test("what a held message announces names the request, and never reads as empty", () => {
  expect(heldAnnouncement("Send the invite to Sam", "approval")).toContain(
    "Send the invite to Sam",
  );
  expect(heldAnnouncement("Include drafts?", "question")).toContain(
    "Include drafts?",
  );
  expect(heldAnnouncement("  ", "question").trim().length).toBeGreaterThan(0);
  expect(heldAnnouncement("x", "approval")).not.toBe(
    heldAnnouncement("x", "question"),
  );
});

test("what a held message shows by the box is a sentence for every kind, and an approval's differs", () => {
  for (const kind of ["approval", "question", "run_limit", "something_new"])
    expect(heldHint(kind)).toMatch(/^[A-Z].*\.$/);
  expect(heldHint("approval")).not.toBe(heldHint("question"));
  expect(heldHint("run_limit")).toBe(heldHint("question"));
});
