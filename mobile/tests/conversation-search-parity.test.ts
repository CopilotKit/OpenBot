/**
 * The phone's search of the person's chats (src/conversation-search.ts) asks the server what the web app's sidebar
 * search asks (app/src/lib/channels/queries.ts): the same page of matches, the same fewest characters, and the same
 * words for what the person typed.
 */
import { expect, test } from "bun:test";
import {
  CHANNEL_SEARCH_MIN_CODE_POINTS,
  CHANNEL_SEARCH_PAGE,
  isChannelSearchable,
  normalizeChannelSearch,
} from "../../app/src/lib/channels/queries";
import {
  SEARCH_MIN_CODE_POINTS,
  SEARCH_PAGE,
  searchable,
  searchText,
} from "../src/conversation-search";

/** What people type into a search: names, accents typed either way, emoji, stray spaces, one letter. */
const TYPED = [
  "budget",
  "  budget  ",
  "Q3 pipeline review",
  "résumé",
  // e and a combining acute accent: the same search as é.
  "résumé",
  "Müller",
  "東京",
  "👋👋",
  "👋",
  "b",
  "  b  ",
  "é",
  "é",
  "",
  "   ",
  "a b",
  "ab",
];

test("a page of matches, and the fewest characters searched, are the web app's", () => {
  expect(SEARCH_PAGE).toBe(CHANNEL_SEARCH_PAGE);
  expect(SEARCH_MIN_CODE_POINTS).toBe(CHANNEL_SEARCH_MIN_CODE_POINTS);
});

test("what is typed is searched with the web app's words, and searched only where the web app searches it", () => {
  for (const typed of TYPED) {
    expect({ typed, said: searchText(typed) }).toEqual({
      typed,
      said: normalizeChannelSearch(typed),
    });
    expect({ typed, searched: searchable(typed) }).toEqual({
      typed,
      searched: isChannelSearchable(typed),
    });
  }
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("pasted text with a tab or a line break in it is sent as the web app sends it", () => {
  for (const typed of ["Q3\tplan\nreview", "a\u0000", "x\u007f"])
    expect({ typed, said: searchText(typed) }).toEqual({
      typed,
      said: normalizeChannelSearch(typed),
    });
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("one letter with a control character after it is searched where the web app searches it", () => {
  expect(searchable("a\u0000")).toBe(isChannelSearchable("a\u0000"));
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a search longer than 200 characters is sent as the web app sends it", () => {
  const typed = "👋".repeat(250);
  expect(searchText(typed)).toBe(normalizeChannelSearch(typed));
});
