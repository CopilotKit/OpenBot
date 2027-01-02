/**
 * The phone's words for the checks across Bots (src/checks-words.ts, and src/old-design-words.ts with the switch off)
 * say where a Bot reports and whose schedule it looks on in the web app's words, in either design: every line both
 * keep is the one shared/inbox-words.ts and shared/old-design-words.ts give the web app. The phone's own lines (its
 * page's title and sentences) have no counterpart there.
 */
import { expect, test } from "bun:test";
import { checksWords as webChecksWords } from "../../shared/inbox-words";
import { OLD_CHECKS_WORDS as WEB_OLD_CHECKS_WORDS } from "../../shared/old-design-words";
import { checksWords } from "../src/checks-words";
import { OLD_CHECKS_WORDS } from "../src/old-design-words";

/** The lines both apps keep, by name, with what each says. */
function sharedLines(
  phone: Readonly<Record<string, string>>,
  web: Readonly<Record<string, string>>,
) {
  const names = Object.keys(phone).filter((name) => name in web);
  return {
    names: names.sort(),
    phone: Object.fromEntries(names.map((name) => [name, phone[name]])),
    web: Object.fromEntries(names.map((name) => [name, web[name]])),
  };
}

const SHARED_NAMES = [
  "looksOnSchedule",
  "onSchedule",
  "onScheduleInLine",
  "reportsTo",
].sort();

test("in either design, every line the phone keeps that the web app says is the web app's", () => {
  for (const on of [true, false]) {
    const lines = sharedLines(checksWords(on), webChecksWords(on));
    expect({ on, names: lines.names }).toEqual({ on, names: SHARED_NAMES });
    expect({ on, said: lines.phone }).toEqual({ on, said: lines.web });
  }
});

test("the old design's lines are the web app's old ones, never the new design's", () => {
  const lines = sharedLines(OLD_CHECKS_WORDS, WEB_OLD_CHECKS_WORDS);
  expect(lines.names).toEqual(SHARED_NAMES);
  expect(lines.phone).toEqual(lines.web);
  expect(checksWords(false)).toBe(OLD_CHECKS_WORDS);
});
