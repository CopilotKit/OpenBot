import { describe, expect, test } from "bun:test";
import { PARTS_NOT_LOADED, readPartsNotLoaded } from "./parts-not-loaded";

/**
 * The note that a part of a Bot didn't load is read by every app from what any Bot sends, so the
 * reading is pinned: what a server sends today reads as it is, and what a later server or a
 * connected Bot may send (a new part, a new reason, junk) never breaks it or says something false.
 */
describe("readPartsNotLoaded", () => {
  test("the event's name is the one the API describes", () => {
    expect(PARTS_NOT_LOADED).toBe("openbot.parts-not-loaded");
  });

  test("what a server sends reads as it came, in order", () => {
    expect(
      readPartsNotLoaded({
        parts: [
          { part: "apps", reason: "failed" },
          { part: "skills", reason: "slow" },
        ],
      }),
    ).toEqual([
      { part: "apps", reason: "failed" },
      { part: "skills", reason: "slow" },
    ]);
  });

  test("a part or a reason a later server adds reads as another part, and as failed", () => {
    expect(
      readPartsNotLoaded({
        parts: [
          { part: "voice", reason: "refused" },
          { part: "memory", reason: "slow" },
        ],
      }),
    ).toEqual([
      { part: "other", reason: "failed" },
      { part: "memory", reason: "slow" },
    ]);
  });

  test("each part is said once, and what isn't a part is left out", () => {
    expect(
      readPartsNotLoaded({
        parts: [
          { part: "apps", reason: "failed" },
          { part: "apps", reason: "slow" },
          { part: "<script>", reason: "failed" },
          { part: 3 },
          null,
          "apps",
        ],
      }),
    ).toEqual([{ part: "apps", reason: "failed" }]);
  });

  test("a value that says nothing reads as nothing", () => {
    for (const value of [undefined, null, "apps", {}, { parts: "apps" }])
      expect(readPartsNotLoaded(value)).toEqual([]);
  });
});
