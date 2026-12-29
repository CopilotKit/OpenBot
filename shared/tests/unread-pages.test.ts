import { expect, test } from "bun:test";
import { withUnreadPagesMarked } from "../research";

/*
 * A PAGE A RESEARCH APP COULD NOT READ HOLDS NOTHING A BOT COULD CITE. The three apps' answers to a
 * failed read, in the shapes each sent live on 18 Dec 2026, with made-up addresses and titles.
 */

const FIRECRAWL_NOT_FOUND = JSON.stringify({
  markdown:
    "[Quillmore raises its Series B](https://quillmore.example/blog/b)\n\n# Page not found",
  metadata: {
    ogSiteName: "Quillmore",
    title: "Quillmore | Market Data for Everyone",
    sourceURL: "https://quillmore.example/reports/q4",
    url: "https://quillmore.example/reports/q4",
    statusCode: 404,
    error: "Not Found",
  },
});

const PARALLEL_PARTLY = JSON.stringify({
  extract_id: "extract_0",
  results: [
    {
      url: "https://quillmore.example/about",
      title: "About Quillmore",
      excerpts: ["Founded in 2019."],
    },
  ],
  errors: [
    {
      url: "https://quillmore.example/reports/q4",
      error_type: "http_error",
      http_status_code: 404,
      content: null,
    },
  ],
});

const EXA_PARTLY =
  "# About Quillmore\nURL: https://quillmore.example/about\n\nFounded in 2019.\n\nError fetching https://quillmore.example/reports/q4: CRAWL_NOT_FOUND";
const EXA_NONE =
  "Error fetching https://quillmore.example/reports/q4: CRAWL_NOT_FOUND";

test("a not-found page a scrape answered keeps only its address, marked not read, and reads as nothing read", () => {
  const marked = withUnreadPagesMarked(FIRECRAWL_NOT_FOUND);
  expect(marked.readNone).toBe(true);
  expect(marked.unread.map((page) => page.url)).toEqual([
    "https://quillmore.example/reports/q4",
  ]);
  expect(JSON.parse(marked.text)).toEqual({
    url: "https://quillmore.example/reports/q4",
    not_read: "the site answered 404 Not Found",
  });
  expect(marked.text).not.toContain("Quillmore |");
  expect(marked.text).not.toContain("Series B");
});

test("pages read beside pages that failed: the failed ones marked, the read ones kept whole", () => {
  const parallel = withUnreadPagesMarked(PARALLEL_PARTLY);
  expect(parallel.readNone).toBe(false);
  expect(parallel.unread.map((page) => page.url)).toEqual([
    "https://quillmore.example/reports/q4",
  ]);
  expect(JSON.parse(parallel.text).results[0].title).toBe("About Quillmore");

  const exa = withUnreadPagesMarked(EXA_PARTLY);
  expect(exa.readNone).toBe(false);
  expect(exa.text).toBe(EXA_PARTLY);
  expect(exa.unread).toEqual([
    { url: "https://quillmore.example/reports/q4", reason: "CRAWL_NOT_FOUND" },
  ]);
  expect(withUnreadPagesMarked(EXA_NONE).readNone).toBe(true);
});

test("an answer that read every page it was asked for is left as it came", () => {
  const read = JSON.stringify({
    results: [{ url: "https://quillmore.example/about", title: "About" }],
    errors: [],
  });
  expect(withUnreadPagesMarked(read)).toEqual({
    text: read,
    unread: [],
    readNone: false,
  });
});
