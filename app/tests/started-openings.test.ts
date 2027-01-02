import { expect, test } from "bun:test";
import { conversationTitle, untitledLine } from "@/lib/channels/label";
import { noteStartedOpening } from "@/lib/channels/started-openings";
import { signedInForEachTest } from "./signed-in";

// Somebody signed in: what the page keeps of theirs is kept as theirs (tests/signed-in.ts).
signedInForEachTest();

/*
 * A conversation this page started is called by the words it was started with until the server's own
 * line for it arrives: for a moment after Send it was "New conversation", right under the Bots panel's
 * New conversation row (lib/channels/started-openings.ts).
 */

test("a conversation this page started is called by its first words until the server says otherwise", () => {
  noteStartedOpening("c-started", "  hello again  ");
  expect(untitledLine({ id: "c-started" })).toBe("hello again");
  expect(conversationTitle({ id: "c-started" })).toBe("hello again");
  // The server's line wins once it is here, and a summary wins over both.
  expect(untitledLine({ id: "c-started", opening: "hello again!" })).toBe(
    "hello again!",
  );
  expect(conversationTitle({ id: "c-started", summary: "Greeting" })).toBe(
    "Greeting",
  );
});

test("one it didn't start, or started with no words, has no line of this page's", () => {
  noteStartedOpening("c-files", "   ");
  expect(untitledLine({ id: "c-files" })).toBeUndefined();
  expect(untitledLine({ id: "c-elsewhere" })).toBeUndefined();
  expect(untitledLine({})).toBeUndefined();
});
