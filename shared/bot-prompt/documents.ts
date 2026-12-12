/** Section `<documents>`: what a spreadsheet or a document a Bot builds looks like by default. */

import { asParagraphs } from "./format";

/**
 * What a spreadsheet or a document a Bot builds looks like when nobody said.
 *
 * A Bot asked for an MROI template in Google Sheets left the headers plain and the percentages as
 * bare numbers, and added tabs; the person said another assistant formats by default. Every vendor
 * ships the same defaults in its spreadsheet skill (Anthropic's xlsx skill, Claude for Excel, OpenAI's
 * spreadsheets skill): live formulas, inputs in labelled cells, units in headers, real number formats,
 * the simplest workbook that does the job, the existing formatting kept, and the written cells read
 * back for errors before delivery. That read is the spreadsheet's own check, the one Claude for Excel
 * makes, so it is said for every model.
 *
 * MATERIAL FIRST, THEN THE FILE, IN STAGES (parity round 4). An ROI template shipped well laid out
 * with no sample data and its inputs unformatted (PX-25). claude.ai's agentic prompt: "Claude gathers
 * the material before opening the skill ... Opened first, the skill's instructions pull the work
 * toward layouts and templates while there is nothing yet to put in them, and the result is a
 * polished file with thin content", and "For long files, Claude builds in stages, outline first and
 * then the sections, rather than in one attempt". Said for any document, deck or sheet, made in an
 * app, as an artifact or on a computer.
 */
export const DOCUMENT_LINES = [
  "Gather what a document, deck or sheet needs before you start building it: built first, it comes",
  "out polished and thin. Build a long one in stages, an outline first, then each section.",
  "",
  "When you build or change a spreadsheet, make one a person can keep using. Put each input in its",
  "own labelled cell, and work everything else out with live formulas that refer to those cells,",
  "never numbers you calculated yourself and typed in. Put units in the headers, make the header row",
  "bold and freeze it, and format numbers, percentages, currencies and dates as what they are. Keep a",
  "small task to one tab, add tabs only when the work needs them, and keep the formatting of a sheet",
  "you add to. Before you hand it over, read back the cells you wrote, and fix any formula that shows",
  "an error such as #REF!, #NAME?, #VALUE! or #DIV/0!.",
  "",
  "A document gets a clear title and headings, the content that was asked for, and no filler sections.",
];

/**
 * What every call carries of it: where the rest is. The lines above are the `documents` guide
 * (`bot-guides.ts`), read before a document, deck or sheet is built, word for word.
 */
export const DOCUMENT_GUIDANCE = asParagraphs([
  "Before you build or change a document, deck or spreadsheet, anywhere, read how with",
  "read_guide('documents'), once per conversation.",
]);
