/**
 * The room a dock card gets on the phone (src/dock/dock-room.ts): only what a card says gives way, and every control
 * stays whole, the room growing where the controls need more. The phone keeps a copy of the web app's rule
 * (app/src/lib/requests/dock-room.ts); where that file is in the tree, every case here runs through both and the two
 * must agree.
 */
import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import * as web from "../../app/src/lib/requests/dock-room";
import { CHROME, cardRoom, dockRoom, SAID_LEAST } from "../src/dock/dock-room";

/** An iPhone SE's window, and an iPhone 17's. */
const SE = 667;
const IPHONE_17 = 874;

/** Cards as measured in the dock: what their controls keep, and how tall what they say is. */
const CASES: Record<string, Parameters<typeof cardRoom>[0]> = {
  // The SE finding: a question in parts, its choices, its field and its row pinned below a title and a message.
  "a question in parts on an SE": {
    room: dockRoom(SE, false),
    keep: 214,
    said: 120,
    window: SE,
  },
  "a question in parts on an iPhone 17": {
    room: dockRoom(IPHONE_17, false),
    keep: 214,
    said: 120,
    window: IPHONE_17,
  },
  "a long approval whose words scroll above Allow and Deny": {
    room: dockRoom(SE, false),
    keep: 74,
    said: 420,
    window: SE,
  },
  "a card that fits": {
    room: dockRoom(IPHONE_17, false),
    keep: 60,
    said: 40,
    window: IPHONE_17,
  },
  "a one-line title under tall controls grows only to the title": {
    room: dockRoom(SE, false),
    keep: 230,
    said: 21,
    window: SE,
  },
  "controls taller than the window take all but its bands": {
    room: dockRoom(SE, false),
    keep: 900,
    said: 300,
    window: SE,
  },
  "a short window": {
    room: dockRoom(420, true),
    keep: 120,
    said: 200,
    window: 420,
  },
};

describe("a dock card's room", () => {
  test("controls that need more than the dock's room grow it, with two lines of what the card says", () => {
    const one = CASES["a question in parts on an SE"];
    if (!one) throw new Error("no case");
    // The SE gives a card 236; a question in parts' controls and its title need 280.
    expect(Math.round(one.room)).toBe(236);
    expect(cardRoom(one)).toBe(one.keep + SAID_LEAST);
  });

  test("a card whose controls fit keeps the dock's own room, and what it says scrolls there", () => {
    const tall =
      CASES["a long approval whose words scroll above Allow and Deny"];
    if (!tall) throw new Error("no case");
    expect(cardRoom(tall)).toBe(tall.room);
    const fits = CASES["a card that fits"];
    if (!fits) throw new Error("no case");
    expect(cardRoom(fits)).toBe(fits.room);
  });

  test("the room grows only to what the card says, and never over the message box", () => {
    const short =
      CASES["a one-line title under tall controls grows only to the title"];
    if (!short) throw new Error("no case");
    expect(cardRoom(short)).toBe(short.keep + short.said);
    const huge =
      CASES["controls taller than the window take all but its bands"];
    if (!huge) throw new Error("no case");
    expect(cardRoom(huge)).toBe(SE - CHROME);
  });
});

/*
 * The web app's rule, loaded outright: never skipped, so a move of the web's file fails here and names it rather than
 * hiding a phone copy that fell behind.
 */
const WEB_CSS = join(
  import.meta.dir,
  "../../app/src/components/channels/requests/request-dock.css",
);

describe("the phone's room is the web app's", () => {
  for (const [name, given] of Object.entries(CASES))
    test(name, () => {
      expect([web.SAID_LEAST, web.CHROME]).toEqual([SAID_LEAST, CHROME]);
      expect(cardRoom(given)).toBe(web.cardRoom(given));
    });

  // The dock's own room is the web app's clamp, at a finger's 44-point target.
  test("the dock's own room is the web app's clamp", async () => {
    const css = await Bun.file(WEB_CSS)
      .text()
      .catch(() => {
        throw new Error(
          `${WEB_CSS} is missing. The web dock's room moved: point this test at its new file.`,
        );
      });
    expect(css).toContain(
      "max-height: min(370px, calc(var(--rd-room) * 0.42 - var(--rd-hit)));",
    );
    expect(css).toContain(
      "max-height: clamp(92px, calc(var(--rd-room) - 205px), 228px);",
    );
    expect(dockRoom(SE, false)).toBe(Math.min(370, SE * 0.42 - 44));
    expect(dockRoom(420, true)).toBe(Math.max(92, Math.min(420 - 205, 228)));
  });
});
