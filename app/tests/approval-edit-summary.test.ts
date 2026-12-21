import { expect, test } from "bun:test";
import {
  actionSummary,
  approvalCardLines,
  approvalDetails,
} from "@openbot/shared/tool-name";
import {
  DOCS_LAYOUT,
  DOCS_PAGE_BREAK,
  SHEETS_RULE,
} from "./approval-edit-payloads";

/**
 * An app's edits read on its approval card by what they change, never as the raw edit.
 *
 * FOUND IN THE PARITY RUNS (PX-22, PX-28 on staging, 2026-12-04): a Google Docs "Update existing
 * document" card read "fontSize … spaceAbove … pageBreakBefore", and a Google Sheets "Mutate
 * conditional format rules" card a column of bare numbers. These are the arguments those cards were
 * given, as the server sent them.
 */

const lines = (args: unknown) =>
  approvalDetails(args)
    .map((line) => `${line.label}: ${line.value}`)
    .join("\n");

test("a Google Docs edit says what it changes, and how many times", () => {
  expect(actionSummary(DOCS_LAYOUT)).toEqual({
    where: [
      {
        label: "Document ID",
        value: "1RHt2H1aVSlEglFiCokHc1tYq9Dp65Y31uCnQ-WF7YCg",
      },
    ],
    title: [],
    message: undefined,
    rest: [
      {
        label: "Edit docs",
        value: [
          "Update text style: font size (7 times)",
          "Update paragraph style: line spacing, space above, space below",
          "Update paragraph style: space above (5 times)",
        ].join("\n"),
      },
    ],
  });
  expect(actionSummary(DOCS_PAGE_BREAK).rest).toEqual([
    {
      label: "Edit docs",
      value: "Update paragraph style: page break before, space above",
    },
  ]);
});

test("a Google Sheets rule reads by its settings' names", () => {
  expect(actionSummary(SHEETS_RULE)).toEqual({
    where: [
      { label: "Sheet ID", value: "0" },
      {
        label: "Spreadsheet ID",
        value: "15Y3Iz0JpuTImWf2HfClmsDyCUgB-h27aAxkOJQBkNJ8",
      },
    ],
    title: [],
    message: undefined,
    rest: [
      {
        label: "Rule",
        value: [
          "Ranges: sheet ID 0, end row index 24, start row index 9, end column index 16, start column index 0",
          "Boolean rule: format (text format, background color), condition (custom formula, values)",
        ].join("\n"),
      },
      { label: "Operation", value: "ADD" },
    ],
  });
});

test("nothing on those cards is the raw edit, a cut value or OpenBot's own pin", () => {
  for (const args of [DOCS_LAYOUT, DOCS_PAGE_BREAK, SHEETS_RULE]) {
    const shown = lines(args);
    expect(shown).not.toContain("…");
    // An app's own names for its settings, `pageBreakBefore`, read as words (ids aside).
    expect(shown.replace(/ ID: \S+/g, "")).not.toMatch(/[a-z][A-Z]/);
    expect(shown).not.toContain("Version");
    expect(shown).not.toMatch(/^\d+$/m);
  }
});

test("the same edits with their values read the values beside their names", () => {
  // As an app gets them, before the card cuts what is too deep: what a card shows if it is given more.
  expect(
    lines({
      requests: [
        {
          insertText: {
            location: { index: 12 },
            text: "3. Risks and mitigants",
          },
        },
        {
          updateParagraphStyle: {
            range: { startIndex: 12, endIndex: 35 },
            fields: "namedStyleType",
            paragraphStyle: { namedStyleType: "HEADING_2" },
          },
        },
        {
          repeatCell: {
            range: { sheetId: 0, startRowIndex: 0, endRowIndex: 1 },
            cell: { userEnteredFormat: { textFormat: { bold: true } } },
            fields: "userEnteredFormat(backgroundColor,textFormat.bold)",
          },
        },
      ],
      rule: {
        booleanRule: {
          condition: {
            type: "CUSTOM_FORMULA",
            values: [{ userEnteredValue: "=$P10<50000" }],
          },
          format: { backgroundColor: { red: 0.96, green: 0.8, blue: 0.8 } },
        },
      },
    }),
  ).toBe(
    [
      "Requests: Insert text: location (index 12), text “3. Risks and mitigants”",
      "Update paragraph style: named style type",
      "Repeat cell: background color, bold",
      "Rule: Boolean rule: condition (custom formula, values (user entered value =$P10<50000)), format (background color (red 0.96, green 0.8, blue 0.8))",
    ].join("\n"),
  );
});

test("a message's structure still reads as its words", () => {
  // A Slack message's blocks, a one-word one included: the words, never the block's names.
  expect(
    actionSummary({
      channel: "C0CPQKJ2HTN",
      blocks: [
        { type: "section", text: { type: "mrkdwn", text: "Thanks" } },
        {
          type: "rich_text",
          elements: [{ type: "text", text: "Pipeline update – week 49" }],
        },
      ],
    }).message,
  ).toBe("Thanks\nPipeline update – week 49");
});

test("a card shows both values when an action changes a field the item already has", () => {
  const { lines } = approvalCardLines(
    {
      subject: "Spring lookbook shoot",
      budget: "$2,000",
      to: "sam@example.test",
    },
    {
      draftId: "d1",
      subject: "Winter lookbook shoot",
      budget: "$5,000",
      to: "sam@example.test",
    },
  );
  expect(lines).toEqual([
    { label: "To", value: "sam@example.test" },
    { label: "Subject (now)", value: "Spring lookbook shoot" },
    { label: "Budget (now)", value: "$2,000" },
    { label: "Subject (new)", value: "Winter lookbook shoot" },
    { label: "Draft ID", value: "d1" },
    { label: "Budget (new)", value: "$5,000" },
  ]);
});
