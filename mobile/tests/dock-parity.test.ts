/**
 * What the phone's dock says and keeps is what the web app's dock says and keeps (../src/dock/dock-words.ts against
 * app/src/components/channels/requests/request-dock.tsx and app/src/components/approvals/question-notice.tsx, and
 * ../src/dock/dock-memory.ts against app/src/lib/requests/dock-memory.ts): a list that couldn't be read, a question
 * asked in parts answered as one text, on questions as a Bot really asks them, and where a reply begun to a request is
 * kept. The web reads a part's answer from its form; the phone from what was picked and typed: each is given the same.
 */
import { expect, test } from "bun:test";
import { partsAnswer as webPartsAnswer } from "../../app/src/components/approvals/question-notice";
import { loadFailedWords as webLoadFailedWords } from "../../app/src/components/channels/requests/request-dock";
import {
  isReplyDraftKey as webIsReplyDraftKey,
  replyDraftKey as webReplyDraftKey,
} from "../../app/src/lib/requests/dock-memory";
import type { QuestionPart } from "../src/api/generated/model";
import { isReplyDraftKey, replyDraftKey } from "../src/dock/dock-memory";
import { loadFailedWords, partsAnswer } from "../src/dock/dock-words";

/** What the web's form holds for these answers: each part's picks and words under its own field. */
function formOf(given: readonly (readonly string[])[]): FormData {
  const form = new FormData();
  given.forEach((values, index) => {
    for (const value of values) form.append(`part-${index}`, value);
  });
  return form;
}

const REGION: QuestionPart = {
  header: "Region",
  question: "Which regions should the pipeline comparison cover?",
  options: ["EMEA", "APAC", "Americas"],
};
const PERIOD: QuestionPart = {
  header: "Period",
  question: "Which quarter should I compare against?",
  options: ["Q3", "Q2"],
};
const NOTES: QuestionPart = {
  header: "Anything else",
  question: "Anything I should leave out?",
};

const CASES: [string, QuestionPart[], string[][]][] = [
  ["one part, one pick", [REGION], [["EMEA"]]],
  ["one part, several picks", [REGION], [["EMEA", "APAC"]]],
  [
    "a pick and the person's own words, with the spaces they typed",
    [PERIOD],
    [["Q3", "  and the last two weeks of Q2  "]],
  ],
  ["only words of their own, no options", [NOTES], [["Renewals under $5k"]]],
  ["a part left empty", [REGION, PERIOD], [["APAC"], []]],
  ["a part given only spaces", [REGION, NOTES], [["Americas"], ["   "]]],
  [
    "three parts, the middle one empty",
    [REGION, PERIOD, NOTES],
    [["EMEA", "Americas"], [], ["Skip churned accounts"]],
  ],
  ["fewer answers than parts", [REGION, PERIOD, NOTES], [["EMEA"]]],
];

test("a question in parts is answered in the same text", () => {
  for (const [, parts, given] of CASES)
    expect(partsAnswer(parts, given)).toBe(
      webPartsAnswer(parts, formOf(given)),
    );
  // A line per part, under its header.
  expect(partsAnswer([REGION, PERIOD], [["EMEA", "APAC"], []])).toBe(
    "Region: EMEA, APAC\nPeriod: ",
  );
});

test("a reply begun to a request is kept under the web app's key, one per request and version", () => {
  const replies: [string, string, number][] = [
    ["bot_research", "req_renewals", 1],
    ["bot_research", "req_renewals", 2],
    ["bot_sales", "req_renewals", 1],
    ["bot_research", "req_7f3a9c", 12],
  ];
  for (const reply of replies)
    expect(replyDraftKey(...reply)).toBe(webReplyDraftKey(...reply));
  // Each request and version its own: no reply is ever kept under another's key.
  expect(new Set(replies.map((reply) => replyDraftKey(...reply))).size).toBe(
    replies.length,
  );
  for (const draft of [
    replyDraftKey("bot_research", "req_renewals", 3),
    "c_pipeline",
    "conversation:c_pipeline",
    "",
  ])
    expect(isReplyDraftKey(draft)).toBe(webIsReplyDraftKey(draft));
});

test("a list that couldn't be read says the same, with requests known and without", () => {
  for (const known of [true, false])
    expect(loadFailedWords(known)).toBe(webLoadFailedWords(known));
  expect(loadFailedWords(true)).not.toBe(loadFailedWords(false));
});
