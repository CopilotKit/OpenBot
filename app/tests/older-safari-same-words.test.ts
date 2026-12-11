import { describe, expect, spyOn, test } from "bun:test";
import { seamsOf } from "@/components/audit/audit-cells";
import { sentencesOf } from "@/lib/boundaries/rules";
import { EmailAfterBoundary } from "@/lib/markdown-email-links";
import { escapeDollars, linesOf } from "@/lib/maths";
import {
  firstClause,
  toolSummary,
  withoutFindingById,
  withoutFindingByIdIn,
} from "@/lib/plugins/tool-words";
import { CLOSING_UNDERSCORES, cellsOf } from "@/lib/tasks/line";

/**
 * THE SAME WORDS WITHOUT A LOOKBEHIND. Safari reads `(?<=` and `(?<!` only from 16.4, and the app is
 * built for 16.0, so each lookbehind the app shipped was written another way
 * (app/tests/older-safari-build.test.ts says what broke). Each is held here to the lookbehind it
 * replaces, which a current engine (Bun's, WebKit's own) still reads: real text first, then the
 * cases at the lookbehind's edge, then a few thousand strings made of the characters the rule looks
 * at, the same for every run.
 */

/** A seeded generator, so every run tries the same strings. */
function strings(
  seed: number,
  pieces: readonly string[],
  count = 3000,
  longest = 12,
): string[] {
  let state = seed;
  const next = () => {
    state = (state * 1_103_515_245 + 12_345) % 2_147_483_648;
    return state / 2_147_483_648;
  };
  const made: string[] = [];
  for (let one = 0; one < count; one++) {
    let text = "";
    const length = Math.floor(next() * longest);
    for (let at = 0; at < length; at++)
      text += pieces[Math.floor(next() * pieces.length)];
    made.push(text);
  }
  return made;
}

/** Real tool descriptions, as Composio publishes them for Gmail, GitHub, HubSpot, Slack and Notion. */
const DESCRIPTIONS = [
  "Tool to abort a repository migration that is queued or in progress.",
  "Retrieves metadata for a SINGLE specific calendar from the user's calendar list by its calendar ID.",
  "Deletes a specific deployment branch or tag policy, identified by its ID, from a given environment within a repository.",
  "Updates the title, join URL, or desktop app join URL for an existing Slack call identified by its ID.",
  "Retrieves detailed information for an existing Slack reminder specified by its ID.",
  "Retrieves a Gmail message attachment by message and attachment IDs and returns a downloadable file using the supplied filename.",
  "Lists the repositories of the authenticated user, sorted by ID, with pagination.",
  "Returns contacts filterable by ID, email or name.",
  "Fetches a message by its ID or by thread ID; use GMAIL_LIST_THREADS first.",
  "Gets a page by ID. Use the `page_id` returned by NOTION_SEARCH.",
  "Retrieves a HubSpot deal by its ID, email, name, or other unique property.",
  "Removes a label from a message by ID and removes it from messages in the thread.",
  "Returns the list of events ordered by ID, then by start time.",
  "Archives a batch of contacts by their IDs (or a specified unique property).",
  "Fetch a channel by its channel ID and timestamp! Then post a reply? Maybe; or not.",
  "Use this tool to get a user, specified by the user ID, from the workspace.",
  "Searches files using their IDs, sorted  by name.",
  "Permanently DELETES a filter.   Cannot be undone.",
  "",
];

describe("an app's tool descriptions", () => {
  const BY_ITS_ID =
    /(,?\s+(?:identified|specified))?\s+(?<!\b(?:sorted|ordered|filterable|filtered|filtering)\s+)(?:by|using)\s+(?:its\s+|their\s+|the\s+)?(?:[a-z]+\s+(?:and\s+[a-z]+\s+)?)?IDs?\b(,)?/g;
  const before = (text: string) => text.replace(BY_ITS_ID, withoutFindingById);
  const fuzz = strings(1, [
    " ",
    "  ",
    "\t",
    ",",
    ".",
    "by",
    "using",
    "its ",
    "the ",
    "message ",
    "and ",
    "ID",
    "IDs",
    "sorted",
    "unsorted",
    "ordered",
    "filtering",
    "identified",
    "specified",
    "or",
    "x",
    "(",
  ]);

  test("finding a thing by its ID is taken out exactly where the lookbehind took it out", () => {
    for (const text of [...DESCRIPTIONS, ...fuzz])
      expect(withoutFindingByIdIn(text)).toBe(before(text));
  });

  test("sorting or filtering by ID is left as it is, and finding by ID still goes", () => {
    expect(toolSummary("Lists issues sorted by ID.")).toBe(
      "Lists issues sorted by ID.",
    );
    expect(toolSummary("Returns contacts filterable by ID.")).toBe(
      "Returns contacts filterable by ID.",
    );
    expect(toolSummary("Gets an issue by its ID.")).toBe("Gets an issue.");
    expect(withoutFindingByIdIn("sorted by using ID")).toBe(
      before("sorted by using ID"),
    );
    expect(withoutFindingByIdIn("sorted by the by ID now")).toBe(
      before("sorted by the by ID now"),
    );
  });

  test("a description's first clause ends where the lookbehind ended it", () => {
    const fuzzed = strings(2, [
      " ",
      "  ",
      ".",
      "!",
      "?",
      ";",
      "; ",
      "A",
      "a",
      "B ",
      "\n",
      "x",
    ]);
    for (const text of [...DESCRIPTIONS, ...fuzzed])
      expect(firstClause(text)).toBe(
        text.split(/(?<=[.!?])\s+(?=[A-Z])|;\s/)[0] ?? "",
      );
  });
});

describe("a rule's sentences", () => {
  test("are cut where the lookbehind cut them", () => {
    const real = [
      "Stops the Bot from sending email outside the company. It can still draft one.",
      "Never deletes a file! Asks first? Yes.",
      "Blocks payments over $500.Except refunds. And credits.",
      "One sentence only",
      "",
    ];
    const fuzzed = strings(3, [" ", "  ", ".", "!", "?", "A", "a", "\n", "x"]);
    for (const text of [...real, ...fuzzed])
      expect(sentencesOf(text)).toEqual(text.split(/(?<=[.!?])\s+(?=[A-Z])/));
  });
});

describe("maths in a reply", () => {
  test("a dollar sign is escaped where the lookbehind escaped it", () => {
    const real = [
      "P=$25,000",
      "\\$5 + $5",
      "$$x$$",
      "a\\\\$b",
      "$",
      "",
      "r = 0.12",
    ];
    const fuzzed = strings(4, ["$", "\\", "x", "$$", " "]);
    for (const formula of [...real, ...fuzzed])
      expect(escapeDollars(formula)).toBe(
        formula.replace(/(?<!\\)\$/g, "\\$$"),
      );
  });

  test("a reply is cut into the lines the lookbehind cut it into", () => {
    const real = [
      "The rate is \\(r\\).\nAfter a year:\n\\[1.12^{12}\\]\n",
      "```\ncode\n```\n\nText \\(x\\)",
      "\n\n",
      "no newline",
      "",
    ];
    const fuzzed = strings(5, ["\n", "\r\n", "a", "\\(", " "]);
    for (const markdown of [...real, ...fuzzed])
      expect(linesOf(markdown)).toEqual(markdown.split(/(?<=\n)/));
  });
});

describe("a task's line", () => {
  test("a table row is cut at the pipes the lookbehind cut it at", () => {
    const real = [
      "| Begins | Columbia Lake |",
      "| a \\| b | c |",
      "| --- | :--: |",
      "||",
      "\\||x",
      "",
    ];
    const fuzzed = strings(6, ["|", "\\", "a", " ", "\\|"]);
    for (const row of [...real, ...fuzzed])
      expect(cellsOf(row)).toEqual(row.split(/(?<!\\)\|/));
  });

  test("closing underscores go where the lookbehind took them off", () => {
    const real = [
      "_Done_ for today",
      "the snake_case name_",
      "___",
      "a__b",
      "a___b",
      "x_._ y",
      "emphasis_ end",
      "é_ then 日本_",
    ];
    const fuzzed = strings(7, ["_", "__", " ", "a", "1", ".", "é", "😀"]);
    for (const line of [...real, ...fuzzed])
      expect(line.replace(CLOSING_UNDERSCORES, "$1")).toBe(
        line.replace(/(?<=\S)_+(?=$|[^\p{L}\p{N}])/gu, ""),
      );
  });
});

describe("an audit row's identifiers", () => {
  test("are cut after the seams the lookbehind cut them after", () => {
    const real = [
      "mcp.tools_discovered",
      "/home/sam/report-2026.pdf",
      "plain",
      "a..b",
      "-",
      "",
    ];
    const fuzzed = strings(8, [".", "/", "_", "-", "a", " "]);
    for (const text of [...real, ...fuzzed])
      expect(seamsOf(text)).toEqual(text.split(/(?<=[./_-])/));
  });
});

describe("email addresses in a reply", () => {
  const LOOKBEHIND = /(?<=^|\s|\p{P}|\p{S})([-.\w+]+)@([-\w]+(?:\.[-\w]+)+)/gu;

  /** Every match from every `lastIndex`, as mdast-util-find-and-replace may ask for them. */
  function matches(finder: RegExp, text: string) {
    const found: unknown[] = [];
    for (let from = 0; from <= text.length + 1; from++) {
      finder.lastIndex = from;
      const match = finder.exec(text);
      found.push(
        match && {
          index: match.index,
          groups: [...match],
          input: match.input,
          lastIndex: finder.lastIndex,
        },
      );
      if (!match) found.push(finder.lastIndex);
    }
    return found;
  }

  test("are found where the lookbehind found them, from wherever the search starts", () => {
    const real = [
      "Questions go to dana@northwind.test, and the numbers are below.",
      "Write to sam.rivera+launch@example.co.uk (or ops@example.com).",
      "mailto:ana@example.com and /sam@example.com and x:y@example.com",
      "Not an address: user@localhost, or café@example.com, or 😀ana@example.com",
      "a-b.c@d-e.f.g@h.i",
      "@example.com",
    ];
    const fuzzed = strings(
      9,
      ["a", "1", ".", "-", "+", "_", "@", "b.c", " ", ":", "/", "é", "😀"],
      2000,
      14,
    );
    for (const text of [...real, ...fuzzed])
      expect(matches(new EmailAfterBoundary(), text)).toEqual(
        matches(new RegExp(LOOKBEHIND.source, "gu"), text),
      );
  });

  test("a long word with no address in it takes as long as with the lookbehind", () => {
    const word = "a".repeat(100_000);
    const finder = new EmailAfterBoundary();
    // Without the lookbehind's start, the address is tried from every character to the word's end
    // (about four seconds for this word). Counted rather than timed, so a slow machine cannot fail
    // it (tests/real-clock-bounds.test.ts): the sticky address expression is the only one tried
    // from a given start, so each call of it is one try.
    const exec = spyOn(RegExp.prototype, "exec");
    let tries = 0;
    try {
      expect(finder.exec(word)).toBeNull();
      tries = exec.mock.contexts.filter(
        (self) => self instanceof RegExp && self.sticky,
      ).length;
    } finally {
      exec.mockRestore();
    }
    // Tried only where the lookbehind would: the word's start.
    expect(tries).toBe(1);
  });
});
