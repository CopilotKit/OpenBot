import { describe, expect, test } from "bun:test";
import { plainMarkdown } from "@/lib/plain-markdown";

/**
 * The one-line words of what a Bot wrote, read by the chat's own parser: the rows, titles and
 * "Asked you" line that show a question in one line never show a raw `**` or a leading "- ", and
 * words with no markdown in them come back exactly as they were.
 */
describe("a Bot's markdown in one line", () => {
  test("a question with bold and a list after a blank line, as a Bot asks it", () => {
    expect(
      plainMarkdown(
        [
          "Which venue should I **book** for the offsite?",
          "",
          "- Lisbon: river view, 40 seats",
          "- Porto: old town, 30 seats",
          "- Madrid: near the airport, 50 seats",
        ].join("\n"),
      ),
    ).toBe(
      "Which venue should I book for the offsite? Lisbon: river view, 40 seats; Porto: old town, 30 seats; Madrid: near the airport, 50 seats",
    );
  });

  test("a list straight under its line, then a question after it", () => {
    expect(
      plainMarkdown(
        [
          "These jobs are running now:",
          "- **Board report**: drafting the Q4 summary",
          "- **Invoices**: checking last month's totals",
          "",
          "Which one should stop?",
        ].join("\n"),
      ),
    ).toBe(
      "These jobs are running now: Board report: drafting the Q4 summary; Invoices: checking last month's totals. Which one should stop?",
    );
  });

  test("numbered steps, a heading, a link, code and a picture read as their words", () => {
    expect(
      plainMarkdown(
        "## Before I send it\n\n1. Check [the draft](https://example.com/d)\n2. Run `make check`\n\n![The chart](https://example.com/c.png)",
      ),
    ).toBe("Before I send it. Check the draft; Run make check. The chart");
  });

  test("raw HTML is dropped, as the chat drops it", () => {
    expect(
      plainMarkdown(
        "I'll send the invite.\n<script>window.raw = 1</script>\n\nThen <b onclick=\"x\">now</b>.",
      ),
    ).toBe("I'll send the invite. Then now.");
  });

  test("words with no markdown are left as they were, stars and dashes that are only characters too", () => {
    for (const plain of [
      "Post the summary to",
      "Include drafts?",
      "Is 5 * 3 = 15 right?",
      "Use the well-known one - or not?",
      "Send it to sam_rivera@northwind.example",
    ])
      expect(plainMarkdown(plain)).toBe(plain);
  });

  test("nothing in, nothing out", () => {
    expect(plainMarkdown("")).toBe("");
    expect(plainMarkdown(null)).toBe("");
    expect(plainMarkdown(undefined)).toBe("");
  });
});
