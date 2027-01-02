import { describe, expect, test } from "bun:test";
import type { BotRequest } from "../../src/api/generated/model";
import { askedUnder, rowTitle, subjectLine } from "../../src/dock/dock-subject";
import { leadOf, plainMarkdown } from "../../src/plain-markdown";

/**
 * The one-line words of what a Bot wrote, on the phone: the dock's rows, a card's heading and the
 * reply band's title never show a raw `**` or a leading "- ", and say a question in the same one line
 * the web app says it (`app/tests/plain-markdown.test.ts` holds the web app to the same lines).
 *
 * Here, not in tests/, because the phone's markdown parser is a package only the phone installs, which the root's
 * `bun test` runs without (tests/phone-only-packages.test.ts).
 */
const ASKED = [
  "Which venue should I **book** for the offsite?",
  "",
  "- Lisbon: river view, 40 seats",
  "- Porto: old town, 30 seats",
  "- Madrid: near the airport, 50 seats",
].join("\n");

describe("a Bot's markdown in one line, on the phone", () => {
  test("a question with bold and a list after a blank line, as a Bot asks it", () => {
    expect(plainMarkdown(ASKED)).toBe(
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

  test("raw HTML is dropped", () => {
    expect(
      plainMarkdown(
        'I\'ll send the invite.\n<script>window.raw = 1</script>\n\nThen <b onclick="x">now</b>.',
      ),
    ).toBe("I'll send the invite. Then now.");
  });

  test("words with no markdown are left as they were", () => {
    for (const plain of [
      "Include drafts?",
      "Is 5 * 3 = 15 right?",
      "Use the well-known one - or not?",
      "Send it to sam_rivera@northwind.example",
    ])
      expect(plainMarkdown(plain)).toBe(plain);
    expect(plainMarkdown(null)).toBe("");
  });

  test("a card heads the question with its first paragraph and draws the list under it", () => {
    expect(leadOf(ASKED)).toEqual({
      lead: "Which venue should I **book** for the offsite?",
      rest: "- Lisbon: river view, 40 seats\n- Porto: old town, 30 seats\n- Madrid: near the airport, 50 seats",
    });
    expect(leadOf("Include drafts?")).toEqual({
      lead: "Include drafts?",
      rest: "",
    });
  });
});

describe("the dock's words of a request's subject", () => {
  test("a row, a title and a screen reader say the subject's plain words; the card says the rest under it", () => {
    const request = { subject: ASKED, message: " From the planning chat. " };
    expect(subjectLine(request)).toBe(plainMarkdown(ASKED));
    expect(askedUnder(request)).toBe(
      "- Lisbon: river view, 40 seats\n- Porto: old town, 30 seats\n- Madrid: near the airport, 50 seats\n\nFrom the planning chat.",
    );
  });

  test("two rows with one subject say whose work each is", () => {
    const subjects = [
      "Pipeline impact",
      "Pipeline impact",
      "Post to #marketing",
    ];
    expect(
      rowTitle(
        {
          subject: "Pipeline impact",
          job: { title: "Q4 review" },
        } as BotRequest,
        subjects,
      ),
    ).toBe("Pipeline impact · Q4 review");
    expect(
      rowTitle(
        { subject: "Post to #marketing", job: null } as BotRequest,
        subjects,
      ),
    ).toBe("Post to #marketing");
  });
});
