/**
 * What three approval cards were given to show in the parity runs on staging (build
 * staging-20261205-79, 2026-12-04), copied from the approvals the server sent the browser. Values
 * deeper than the server shows on a card arrive cut, as "…" (`approvalPreview`), exactly as here.
 *
 *  - PX-22: Google Docs "Update existing document", twice, on the memo the Bot had just made.
 *  - PX-28: Google Sheets "Mutate conditional format rules" on the forecast it had just made.
 *
 * The cards showed "pageBreakBefore,spaceAbove …" and a column of bare numbers.
 */

const cut = "…";
const textSize = {
  updateTextStyle: {
    range: { endIndex: cut, startIndex: cut },
    fields: "fontSize",
    textStyle: { fontSize: cut },
  },
};
const spaceAbove = {
  updateParagraphStyle: {
    range: { endIndex: cut, startIndex: cut },
    fields: "spaceAbove",
    paragraphStyle: { spaceAbove: cut },
  },
};

/** PX-22's first card: the memo's type sizes and spacing. */
export const DOCS_LAYOUT = {
  __version: "20261125_00",
  edit_docs: [
    textSize,
    {
      updateParagraphStyle: {
        range: { endIndex: cut, startIndex: cut },
        fields: "lineSpacing,spaceAbove,spaceBelow",
        paragraphStyle: { spaceAbove: cut, spaceBelow: cut, lineSpacing: cut },
      },
    },
    textSize,
    textSize,
    textSize,
    textSize,
    textSize,
    textSize,
    spaceAbove,
    spaceAbove,
    spaceAbove,
    spaceAbove,
    spaceAbove,
  ],
  document_id: "1RHt2H1aVSlEglFiCokHc1tYq9Dp65Y31uCnQ-WF7YCg",
};

/** PX-22's second card: a heading stranded at the bottom of page 1 starts page 2. */
export const DOCS_PAGE_BREAK = {
  __version: "20261125_00",
  edit_docs: [
    {
      updateParagraphStyle: {
        range: { endIndex: cut, startIndex: cut },
        fields: "pageBreakBefore,spaceAbove",
        paragraphStyle: { spaceAbove: cut, pageBreakBefore: cut },
      },
    },
  ],
  document_id: "1RHt2H1aVSlEglFiCokHc1tYq9Dp65Y31uCnQ-WF7YCg",
};

/** PX-28's card: weeks that end below the floor turn red. */
export const SHEETS_RULE = {
  rule: {
    ranges: [
      {
        sheetId: 0,
        endRowIndex: 24,
        startRowIndex: 9,
        endColumnIndex: 16,
        startColumnIndex: 0,
      },
    ],
    booleanRule: {
      format: {
        textFormat: { bold: cut, foregroundColor: cut },
        backgroundColor: { red: cut, blue: cut, green: cut },
      },
      condition: { type: "CUSTOM_FORMULA", values: [cut] },
    },
  },
  sheet_id: 0,
  __version: "20261203_00",
  operation: "ADD",
  spreadsheet_id: "15Y3Iz0JpuTImWf2HfClmsDyCUgB-h27aAxkOJQBkNJ8",
};
