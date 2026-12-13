import { describe, expect, test } from "bun:test";
import { frameLiveCheckIn, readLiveCheckIn } from "./live-check-in";

const INSTRUCTION =
  "This is your first sweep. Ask each of these Bots to look now: Sales, Support.";

describe("readLiveCheckIn", () => {
  test("gives back exactly the instruction that was framed, over several lines", () => {
    const multi = `${INSTRUCTION}\n\nThen raise what needs them.`;
    expect(readLiveCheckIn(frameLiveCheckIn(multi))).toBe(multi);
  });

  test("is null for a person's own message, even one quoting the frame's first line", () => {
    expect(readLiveCheckIn("What needs me today?")).toBeNull();
    expect(
      readLiveCheckIn(
        "This is a check-in your person just asked for, and they are watching this conversation now.",
      ),
    ).toBeNull();
  });
});
