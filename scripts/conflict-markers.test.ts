import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { conflictMarkerLines, conflictMarkersIn } from "./conflict-markers";

// Reads every tracked file (scripts/test-timeouts.ts): the 15-second floor for a busy runner.
setDefaultTimeout(15_000);

describe("a merge's conflict markers", () => {
  test("are found at git's widths, a rename conflict's eight among them, and nothing else is", () => {
    // A rename conflict in a recorded model answer, as git writes it: eight characters wide.
    const merged = [
      '      "match": {',
      "<<<<<<<< HEAD:e2e/fixtures/lane-a/anthropic-2026-12-17T05-53-19-212Z-022083eb.json",
      '        "userMessage": "Which seed variety would you like to know the stock level for?",',
      "========",
      '        "userMessage": "Which seed variety do you want to know the stock for?",',
      ">>>>>>>> e23f89e874d9e6f895ff923c9f713982a3cad78e:e2e/fixtures/lane-b/anthropic-2026-12-17T06-12-14-246Z-a920b520.json",
      '        "model": "claude-haiku-4-5",',
    ].join("\n");
    expect(conflictMarkerLines(merged)).toEqual([2, 6]);
    // An ordinary text conflict, seven wide.
    expect(
      conflictMarkerLines("a\n<<<<<<< HEAD\nb\n=======\nc\n>>>>>>> main\n"),
    ).toEqual([2, 6]);
    // A Markdown underline, a shell heredoc, a quoted marker and an arrow are not markers.
    expect(
      conflictMarkerLines(
        [
          "Heading",
          "=======",
          "cat <<EOF",
          '  "<<<<<<< HEAD" in a string',
          ">>>>>>>>no space",
          "a >>>>>>> b",
        ].join("\n"),
      ),
    ).toEqual([]);
  });

  test("are in no tracked file", async () => {
    expect(await conflictMarkersIn()).toEqual([]);
  });
});
