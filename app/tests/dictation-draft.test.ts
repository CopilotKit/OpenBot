import { expect, test } from "bun:test";
import type { Segment } from "prompt-area/helpers";
import {
  dictationPointIn,
  insertDictation,
} from "@/components/channels/composer/dictation-draft";

const append = (segments: Segment[], transcript: string) =>
  insertDictation(segments, transcript, null);

test("appends to text without replacing earlier edits, and the caret ends after the words", () => {
  expect(
    append([{ type: "text", text: "My existing draft" }], "  dictated words  "),
  ).toEqual({
    segments: [{ type: "text", text: "My existing draft dictated words" }],
    caret: "My existing draft dictated words".length,
  });
  expect(append([{ type: "text", text: "A new line\n" }], "hello")).toEqual({
    segments: [{ type: "text", text: "A new line\nhello" }],
    caret: "A new line\nhello".length,
  });
  expect(append([], "hello")).toEqual({
    segments: [{ type: "text", text: "hello" }],
    caret: 5,
  });
});

test("preserves agent and skill chips", () => {
  const chips: Segment[] = [
    { type: "chip", trigger: "@", value: "agent-1", displayText: "Agent" },
    { type: "chip", trigger: "/", value: "skill-1", displayText: "Skill" },
  ];
  const result = append(chips, "hello");
  expect(result.segments.slice(0, 2)).toEqual(chips);
  expect(result.segments.at(-1)).toEqual({ type: "text", text: " hello" });
  expect(result.caret).toBe("@Agent/Skill hello".length);
});

test("words go at a caret mid-draft, spaced from both sides, and the caret ends after them", () => {
  const draft: Segment[] = [{ type: "text", text: "Existing draft" }];
  // Right after "Existing": a space before the words, and the one already there after them.
  expect(insertDictation(draft, "book a table", 8)).toEqual({
    segments: [{ type: "text", text: "Existing book a table draft" }],
    caret: "Existing book a table".length,
  });
  // Right before "draft": a space after the words, and the one already there before them.
  expect(insertDictation(draft, "book a table", 9)).toEqual({
    segments: [{ type: "text", text: "Existing book a table draft" }],
    caret: "Existing book a table".length,
  });
  // At the very start.
  expect(insertDictation(draft, "Hello", 0)).toEqual({
    segments: [{ type: "text", text: "Hello Existing draft" }],
    caret: 5,
  });
});

test("a caret beside a chip keeps the chip whole", () => {
  const chip: Segment = {
    type: "chip",
    trigger: "@",
    value: "agent-1",
    displayText: "Agent",
  };
  const draft: Segment[] = [chip, { type: "text", text: " please" }];
  expect(insertDictation(draft, "hello", 6)).toEqual({
    segments: [chip, { type: "text", text: " hello please" }],
    caret: "@Agent hello".length,
  });
  // Inside the chip: after it.
  expect(insertDictation(draft, "hello", 3).segments).toEqual([
    chip,
    { type: "text", text: " hello please" },
  ]);
});

test("nothing heard changes nothing", () => {
  const draft: Segment[] = [{ type: "text", text: "Existing draft" }];
  expect(insertDictation(draft, "   ", 8)).toEqual({
    segments: draft,
    caret: 8,
  });
});

test("a caret measured in a box that has changed since falls back to the end", () => {
  const draft: Segment[] = [{ type: "text", text: "Existing draft" }];
  expect(dictationPointIn({ at: 8, text: "Existing draft" }, draft)).toBe(8);
  expect(dictationPointIn({ at: 8, text: "Something else" }, draft)).toBeNull();
  expect(dictationPointIn(null, draft)).toBeNull();
});
