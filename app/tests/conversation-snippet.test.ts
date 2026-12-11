import { expect, test } from "bun:test";
import { conversationSnippet, SNIPPET_LENGTH } from "@/lib/channels/snippet";

/*
 * The words a Bots search shows under a conversation it found: where the search was found in its
 * opening or its last message, cut around the first match; the last message from its start when
 * only the title matched; nothing when there is no last message. The server's get_my_bots writes
 * the same line by the same rule.
 */

const LONG_REPLY =
  "I went through the three supplier quotes you forwarded on Monday. Northwind is cheapest on paper, " +
  "but their quote leaves out freight and the 4% card surcharge, so once those are added the Acme " +
  "invoice for the Q3 hardware refresh comes in lower overall. I'd go with Acme unless delivery dates " +
  "matter more than the price, in which case Northwind can ship two weeks earlier.";

/** Characters a person reads, the "…" at the ends left out. */
const shown = (snippet: string | null) =>
  Array.from((snippet ?? "").replace(/^…|…$/g, "")).length;

test("a match deep in a long message is shown with the words around it, cut at both ends", () => {
  const snippet = conversationSnippet("acme invoice", {
    opening: "Can you compare these supplier quotes for me?",
    lastMessage: LONG_REPLY,
  });
  expect(snippet).toContain("Acme invoice");
  // A few words before it, so a narrow panel's first line or two has the match on it.
  expect(snippet?.indexOf("Acme invoice")).toBeLessThanOrEqual(32);
  expect(snippet?.indexOf("Acme invoice")).toBeGreaterThan(10);
  expect(snippet?.startsWith("…")).toBe(true);
  expect(snippet?.endsWith("…")).toBe(true);
  expect(shown(snippet)).toBeLessThanOrEqual(SNIPPET_LENGTH);
  expect(shown(snippet)).toBeGreaterThan(SNIPPET_LENGTH - 2 * 16 - 2);
  // Cut between words, never through one.
  const inner = (snippet ?? "").replace(/^…|…$/g, "");
  expect(LONG_REPLY.includes(inner)).toBe(true);
  const at = LONG_REPLY.indexOf(inner);
  expect(LONG_REPLY[at - 1]).toBe(" ");
  expect([" ", undefined]).toContain(LONG_REPLY[at + inner.length]);
});

test("the opening is looked in first, and a short one is shown whole", () => {
  expect(
    conversationSnippet("quotes", {
      opening: "Can you compare these supplier quotes for me?",
      lastMessage: LONG_REPLY,
    }),
  ).toBe("Can you compare these supplier quotes for me?");
});

test("a message that fits is shown whole, wherever the match is in it", () => {
  const fits =
    "Thanks, that covers the freight and the surcharge. One more thing before I sign off: the Acme invoice.";
  expect(Array.from(fits).length).toBeLessThanOrEqual(SNIPPET_LENGTH);
  expect(
    conversationSnippet("acme invoice", { opening: null, lastMessage: fits }),
  ).toBe(fits);
});

test("a match at the start of a long message is cut only at its end", () => {
  const snippet = conversationSnippet("I went", {
    opening: null,
    lastMessage: LONG_REPLY,
  });
  expect(snippet?.startsWith("I went through")).toBe(true);
  expect(snippet?.endsWith("…")).toBe(true);
});

test("case, accents typed apart, and line breaks don't hide a match", () => {
  const snippet = conversationSnippet("CAFE\u0301 receipts", {
    opening: "Expense report",
    lastMessage: "Here are the totals.\n\nCafé receipts from Lisbon:\n- 12 €",
  });
  expect(snippet).toBe(
    "Here are the totals. Café receipts from Lisbon: - 12 €",
  );
});

test("only the title matched: the last message from its start", () => {
  expect(
    conversationSnippet("pricing", {
      opening: "Hi",
      lastMessage: LONG_REPLY,
    }),
  ).toBe(
    `${LONG_REPLY.slice(0, LONG_REPLY.lastIndexOf(" ", SNIPPET_LENGTH))}…`,
  );
});

test("nothing to show when there is no last message and the opening doesn't match", () => {
  expect(
    conversationSnippet("pricing", { opening: "Hi", lastMessage: null }),
  ).toBeNull();
  expect(conversationSnippet("pricing", {})).toBeNull();
});

test("an emoji is never cut in half", () => {
  const rockets = `${"🚀 ".repeat(80)}launch plan ${"🚀 ".repeat(80)}`;
  const snippet = conversationSnippet("launch plan", {
    lastMessage: rockets,
  });
  expect(snippet).toContain("launch plan");
  expect(snippet).not.toContain("�");
  // Every half of an emoji has its other half beside it.
  expect(
    /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(
      snippet ?? "",
    ),
  ).toBe(false);
});
