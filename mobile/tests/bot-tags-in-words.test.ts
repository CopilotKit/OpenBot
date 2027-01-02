import { describe, expect, test } from "bun:test";
import { withBotTags } from "../src/main-chat/bot-tags";
import {
  botsTagged,
  plainWords,
  tokenParts,
} from "../src/shared-copy/mention-words";

// Two of the person's Bots are called Sales: a team's and their own.
const bots = [
  { id: "bot-sales-team", name: "Sales" },
  { id: "bot-sales-mine", name: "Sales" },
  { id: "bot-knowledge", name: "Knowledge" },
];

describe("a Bot tagged on the phone goes in the words by its id", () => {
  test("the one tagged is the one the server reads, the bubble chips and a list reads as @Name", () => {
    const sent = withBotTags(
      "what's the forecast?",
      ["bot-sales-mine", "bot-knowledge"],
      bots,
    );
    expect(sent).toBe(
      "[@Sales](openbot://bot/bot-sales-mine) [@Knowledge](openbot://bot/bot-knowledge) what's the forecast?",
    );
    // The server's read (tasks/orchestration.ts `taggedAndUnclear`) finds these two, never the other Sales.
    expect(botsTagged(sent, bots)).toEqual({
      ids: ["bot-sales-mine", "bot-knowledge"],
      unclear: [],
    });
    expect(
      tokenParts(sent, bots).flatMap((part) =>
        "target" in part ? [part.target.id] : [],
      ),
    ).toEqual(["bot-sales-mine", "bot-knowledge"]);
    expect(plainWords(sent)).toBe("@Sales @Knowledge what's the forecast?");
  });

  test("nothing tagged, or no name to hand, leaves the words as typed", () => {
    expect(withBotTags("hi", [], bots)).toBe("hi");
    expect(withBotTags("hi", ["bot-gone"], bots)).toBe("hi");
  });
});
