/**
 * What holding a subthread's row shows above its menu, in the new design (src/subthreads/peek.ts): what it waits on
 * first, then "Working", then when it last changed; the start of its last message, "You · " first when the person said
 * it, as the web app's row preview says it (app/src/components/redesign-phone/row-preview.tsx).
 */
import { expect, test } from "bun:test";
import { PEEK_TEXT_MAX, subthreadPeek } from "../src/subthreads/peek";

/** The web app's PREVIEW_TEXT_MAX (row-preview.tsx), which draws React for the web and isn't loaded here. */
const PREVIEW_TEXT_MAX = 600;

const NOW = new Date("2026-12-31T15:00:00.000Z");
/** A subthread as listConversations sends it: a Bot answered last, an hour ago. */
const base = {
  lastMessage: "Here are the three renewal options, cheapest first.",
  lastMessageBotId: "sales",
  lastMessagePersonId: null,
  lastMessageIsNotice: false,
  lastMessageAt: "2026-12-31T14:00:00.000Z",
  createdAt: "2026-12-31T09:00:00.000Z",
  busy: false,
  work: [],
};

test("a Bot's last message reads as it is, with when it came", () => {
  const peek = subthreadPeek(base, "Renewal pricing", undefined, NOW);
  expect(peek.title).toBe("Renewal pricing");
  expect(peek.text).toBe(base.lastMessage);
  expect(peek.status).not.toBe("");
  expect(peek.status).not.toBe("Working");
});

test("the person's own last message starts with You; another person's or a notice doesn't", () => {
  const mine = { ...base, lastMessageBotId: null, lastMessage: "Go with B." };
  expect(subthreadPeek(mine, "t", undefined, NOW).text).toBe(
    "You · Go with B.",
  );
  expect(
    subthreadPeek({ ...mine, lastMessagePersonId: "ben" }, "t", undefined, NOW)
      .text,
  ).toBe("Go with B.");
  expect(
    subthreadPeek({ ...mine, lastMessageIsNotice: true }, "t", undefined, NOW)
      .text,
  ).toBe("Go with B.");
});

test("what it waits on comes before Working, and Working before the time", () => {
  const working = { ...base, busy: true };
  expect(subthreadPeek(working, "t", undefined, NOW).status).toBe("Working");
  expect(subthreadPeek(working, "t", "input", NOW).status).toBe(
    "Needs a reply",
  );
  expect(subthreadPeek(working, "t", "approval", NOW).status).toBe(
    "Needs approval",
  );
});

test("a long message is cut where the web app cuts it, and no message shows no text", () => {
  expect(PEEK_TEXT_MAX).toBe(PREVIEW_TEXT_MAX);
  const long = { ...base, lastMessage: "a".repeat(2000) };
  expect(subthreadPeek(long, "t", undefined, NOW).text).toHaveLength(
    PEEK_TEXT_MAX,
  );
  expect(
    subthreadPeek({ ...base, lastMessage: null }, "t", undefined, NOW).text,
  ).toBe("");
});
