import { expect, test } from "bun:test";
import { CHROME, cardRoom, SAID_LEAST } from "@/lib/requests/dock-room";

/**
 * The room a dock card gets (lib/requests/dock-room.ts): only what a card says gives way; where its controls need
 * more than the dock's room, the room grows to hold them and two lines of what it says, never over the message box.
 * The phone's copy is held to this one by its own tests (mobile/tests/dock-room.test.ts).
 */

// The iPhone SE finding, in numbers: the dock gives a card 236; a question in parts' controls need 214.
test("controls that need more than the dock's room grow it, never past the message box", () => {
  const room = Math.min(370, 667 * 0.42 - 44);
  expect(cardRoom({ room, keep: 214, said: 120, window: 667 })).toBe(
    214 + SAID_LEAST,
  );
  // Two lines of the title always show clear of the fade below them.
  expect(SAID_LEAST).toBeGreaterThanOrEqual(2 * 21.7 + 22);
  // What it says scrolls in the room when its controls fit.
  expect(cardRoom({ room, keep: 74, said: 420, window: 667 })).toBe(room);
  // A one-line title is all the room grows for, and the window's bands are never covered.
  expect(cardRoom({ room, keep: 230, said: 21, window: 667 })).toBe(251);
  expect(cardRoom({ room, keep: 900, said: 300, window: 667 })).toBe(
    667 - CHROME,
  );
});
