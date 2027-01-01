/**
 * The phone's copy of the words that only agree (src/shared-copy/affirmation-words.ts, written by
 * scripts/generate-mobile-shared.ts from shared/affirmation-words.ts) is the original, word for word,
 * and decides every message as the original does.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import * as original from "../../shared/affirmation-words";
import * as copy from "../src/shared-copy/affirmation-words";

const root = join(import.meta.dir, "..", "..");

test("the copy is the original, word for word, under its header", () => {
  const shared = readFileSync(
    join(root, "shared/affirmation-words.ts"),
    "utf8",
  );
  const copied = readFileSync(
    join(root, "mobile/src/shared-copy/affirmation-words.ts"),
    "utf8",
  );
  expect(copied.endsWith(shared)).toBe(true);
});

test("the copy holds and sends every message as the original does", () => {
  for (const words of [
    "yes",
    "Yes!",
    "ok",
    "yep",
    "yes please",
    "yes, but use EMEA",
    "no",
    "yesterday",
  ])
    expect(copy.isBareAffirmation(words)).toBe(
      original.isBareAffirmation(words),
    );
  expect(copy.AFFIRMATION_WORDS).toEqual(original.AFFIRMATION_WORDS);
});
