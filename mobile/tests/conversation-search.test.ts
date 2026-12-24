import { expect, test } from "bun:test";
import {
  SEARCH_PAGE,
  searchable,
  searchText,
} from "../src/conversation-search";

test("what is typed is searched as the server compares it: trimmed, composed, no control characters", () => {
  expect(searchText("  budget  ")).toBe("budget");
  // An accent typed as e and a combining acute is the same search as é.
  expect(searchText("résumé")).toBe("résumé");
  // Pasted text with a tab and a line break in it: the server refuses control characters.
  expect(searchText("Q3\tplan\nreview")).toBe("Q3 plan review");
  // At most 200 characters, counted as the server counts them: an emoji is one.
  expect(Array.from(searchText("👋".repeat(250)))).toHaveLength(200);
});

test("one character isn't searched, two are, as on the web app; a page holds 20", () => {
  expect(searchable("b")).toBe(false);
  expect(searchable("  b  ")).toBe(false);
  expect(searchable("é")).toBe(false);
  expect(searchable("bu")).toBe(true);
  expect(searchable("👋👋")).toBe(true);
  expect(SEARCH_PAGE).toBe(20);
});
