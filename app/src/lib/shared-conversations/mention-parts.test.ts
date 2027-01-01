import { describe, expect, test } from "bun:test";
import { mentionParts } from "./mention-parts";

const people = [
  { id: "bot-ga", name: "General Assistant" },
  { id: "bot-sales", name: "Sales" },
  { id: "bot-sales-ops", name: "Sales Ops" },
  { id: "person-ines", name: "Ines Test" },
];

const ids = (text: string) =>
  mentionParts(text, people).map((part) =>
    "target" in part ? `[${part.target.id}]` : part.text,
  );

describe("the names a sent message mentions", () => {
  // The words of messages sent on staging, 31 Dec, as the composer flattened them.
  test("finds each mention by its whole name, the longest first", () => {
    expect(
      ids("@General Assistant plan the whole offsite in detail, day by day"),
    ).toEqual(["[bot-ga]", " plan the whole offsite in detail, day by day"]);
    expect(ids("@Ines Test can you check the train times?")).toEqual([
      "[person-ines]",
      " can you check the train times?",
    ]);
    expect(ids("Ask @Sales Ops and @Sales, then me")).toEqual([
      "Ask ",
      "[bot-sales-ops]",
      " and ",
      "[bot-sales]",
      ", then me",
    ]);
  });

  test("an address, a longer word or a name nobody here has stays words", () => {
    expect(ids("mail ines@Sales.example, or @Salesforce, or @Riley")).toEqual([
      "mail ines@Sales.example, or @Salesforce, or @Riley",
    ]);
    expect(ids("(@Sales)")).toEqual(["(", "[bot-sales]", ")"]);
  });
});
