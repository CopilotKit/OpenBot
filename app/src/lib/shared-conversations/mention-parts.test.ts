import { describe, expect, test } from "bun:test";
import {
  botsTagged,
  botTag,
  mentionParts,
  plainWords,
  tokenParts,
} from "./mention-parts";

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

// Two Bots one person can use, both called "Sales": a team's and their own.
const twins = [
  { id: "bot-sales-team", name: "Sales" },
  { id: "bot-sales-mine", name: "Sales" },
  { id: "bot-ga", name: "General Assistant" },
];

const picked = (bot: { id: string; name: string }) => botTag(bot);

describe("a Bot picked from the @ list is sent by its id", () => {
  test("two Bots with one name: the one picked is the one tagged, drawn and reached", () => {
    const text = `${picked({ id: "bot-sales-mine", name: "Sales" })} what's the forecast?`;
    expect(text).toBe(
      "[@Sales](openbot://bot/bot-sales-mine) what's the forecast?",
    );
    expect(
      tokenParts(text, twins).map((part) =>
        "target" in part ? `[${part.target.id}]` : part.text,
      ),
    ).toEqual(["[bot-sales-mine]", " what's the forecast?"]);
    expect(botsTagged(text, twins)).toEqual({
      ids: ["bot-sales-mine"],
      unclear: [],
    });
  });

  test("a typed @Name is found only when one usable Bot has it; otherwise the Bot asks", () => {
    expect(botsTagged("@Sales what's the forecast?", twins)).toEqual({
      ids: [],
      unclear: ["Sales"],
    });
    // Nor is it drawn as either one's chip.
    expect(tokenParts("@Sales what's the forecast?", twins)).toEqual([
      { text: "@Sales what's the forecast?" },
    ]);
    expect(botsTagged("@General Assistant plan it", twins)).toEqual({
      ids: ["bot-ga"],
      unclear: [],
    });
    // A Bot the person can't use is never reached, by id or by name.
    expect(
      botsTagged("[@Legal](openbot://bot/bot-legal) and @Legal", twins),
    ).toEqual({ ids: [], unclear: [] });
  });

  test("every plain-text place reads @Name, never the link", () => {
    expect(
      plainWords(
        `${botTag({ id: "bot-sales-mine", name: "Sales" })} and ${botTag({ id: "a/b c", name: "Q[3] \\ plan" })}, see [docs](https://example.com)`,
      ),
    ).toBe("@Sales and @Q[3] \\ plan, see [docs](https://example.com)");
    // A Bot renamed since keeps its chip, under its name now; one the reader doesn't know keeps the name written.
    expect(
      tokenParts("[@Old name](openbot://bot/bot-ga) hi", twins).map((part) =>
        "target" in part ? `[${part.target.name}]` : part.text,
      ),
    ).toEqual(["[General Assistant]", " hi"]);
    expect(
      tokenParts("[@Legal](openbot://bot/bot-legal) hi", twins).map(
        (part) => part.text,
      ),
    ).toEqual(["@Legal hi"]);
  });

  test("a name with brackets or an id with a slash survives the trip", () => {
    const odd = { id: "a/b c", name: "Q[3] \\ plan" };
    expect(botsTagged(`${botTag(odd)} go`, [odd])).toEqual({
      ids: ["a/b c"],
      unclear: [],
    });
  });
});
