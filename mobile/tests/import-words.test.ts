/**
 * What an import says about itself on the phone is what the web app's import screens say: the phone keeps its own copy
 * (src/imports/words.ts) and this holds the two to the same answers, on imports as the server reports them. The steps
 * to get each assistant's export are the web app's, word for word.
 */
import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { CHATGPT_DATA_CONTROLS as WEB_CHATGPT_DATA_CONTROLS } from "../../app/src/components/imports/sources/chatgpt";
import { CLAUDE_PRIVACY_SETTINGS as WEB_CLAUDE_PRIVACY_SETTINGS } from "../../app/src/components/imports/sources/claude";
import { GROK_DATA_PAGE as WEB_GROK_DATA_PAGE } from "../../app/src/components/imports/sources/grok";
import * as web from "../../app/src/lib/imports/words";
import type {
  AssistantImport,
  ImportSummary,
} from "../src/api/generated/model";
import { partsToSend, unfinishedImportOf } from "../src/imports/resume";
import {
  CHATGPT_DATA_CONTROLS,
  CLAUDE_PRIVACY_SETTINGS,
  GROK_DATA_PAGE,
  PHONE_IMPORT_SOURCES,
} from "../src/imports/sources";
import * as phone from "../src/imports/words";

const count = (added: number, updated = 0, unchanged = 0, skipped = 0) => ({
  added,
  updated,
  unchanged,
  skipped,
});

const summary = (over: Partial<ImportSummary> = {}): ImportSummary => ({
  conversations: count(0),
  bots: count(0),
  routines: count(0),
  skills: count(0),
  memories: count(0),
  apps: count(0),
  instructions: "none",
  reconnect: [],
  notes: [],
  ...over,
});

const SUMMARIES: ImportSummary[] = [
  summary(),
  summary({ conversations: count(412, 3, 40), bots: count(2) }),
  summary({ conversations: count(0, 5), instructions: "added" }),
  summary({ conversations: count(1), memories: count(0, 0, 0, 3) }),
  summary({ routines: count(1), skills: count(0, 1), apps: count(1200) }),
];

const base: AssistantImport = {
  id: "imp_1",
  status: "importing",
  sizeBytes: 3000,
  partBytes: 1024,
  partCount: 3,
  maxFileBytes: 1e9,
  receivedParts: [1],
  createdAt: "2026-12-31T15:00:00.000Z",
};

const IMPORTS: AssistantImport[] = [
  base,
  { ...base, status: "waiting-for-file", receivedParts: [] },
  { ...base, status: "receiving", receivedParts: [1, 3] },
  { ...base, status: "ready", receivedParts: [1, 2, 3] },
  {
    ...base,
    progress: {
      stage: "conversations",
      conversations: 120,
      conversationsTotal: 412,
    },
  },
  { ...base, progress: { stage: "conversations", conversations: 7 } },
  { ...base, progress: { stage: "skills", conversations: 0 } },
  { ...base, progress: { stage: "something-new", conversations: 0 } },
  { ...base, status: "imported", summary: SUMMARIES[1], sourceName: "ChatGPT" },
  { ...base, status: "imported" },
  { ...base, status: "failed", error: "The file isn't a ChatGPT export." },
  { ...base, status: "failed" },
  { ...base, status: "a-later-status" },
];

test("each kind's counts, and what a finished import brought, read as the web app reads them", () => {
  for (const one of SUMMARIES) {
    expect(phone.importedLine(one)).toBe(web.importedLine(one));
    for (const kind of phone.SUMMARY_KINDS)
      expect(phone.countSaid(one[kind.key])).toBe(web.countSaid(one[kind.key]));
  }
  expect(phone.SUMMARY_KINDS).toEqual(web.SUMMARY_KINDS);
});

test("an import's status, progress and title read as the web app reads them, an unknown status as importing", () => {
  for (const one of IMPORTS) {
    expect(phone.statusSaid(one)).toBe(web.statusSaid(one));
    expect(phone.progressSaid(one)).toBe(web.progressSaid(one));
    expect(phone.progressPercent(one)).toBe(web.progressPercent(one));
    expect(phone.receivedPercent(one)).toBe(web.receivedPercent(one));
    expect(phone.importTitle(one)).toBe(web.importTitle(one));
  }
  expect(phone.isRunning({ status: "a-later-status" })).toBe(true);
  expect(phone.isRunning({ status: "imported" })).toBe(false);
});

test("a stopped upload sends only the parts that didn't arrive, and is found again by the same file's name and size", () => {
  expect(partsToSend({ partCount: 4, receivedParts: [1, 3] })).toEqual([2, 4]);
  expect(partsToSend({ partCount: 2, receivedParts: [1, 2] })).toEqual([]);
  const stopped = { ...base, status: "receiving", fileName: "a.zip" };
  expect(unfinishedImportOf({ name: "a.zip", size: 3000 }, [stopped])?.id).toBe(
    "imp_1",
  );
  expect(unfinishedImportOf({ name: "a.zip", size: 3001 }, [stopped])).toBe(
    undefined,
  );
  expect(
    unfinishedImportOf({ name: "a.zip", size: 3000 }, [
      { ...stopped, status: "imported" },
    ]),
  ).toBe(undefined);
});

test("each assistant's export page opens where the web app's link opens it", () => {
  expect([
    CHATGPT_DATA_CONTROLS,
    CLAUDE_PRIVACY_SETTINGS,
    GROK_DATA_PAGE,
  ]).toEqual([
    WEB_CHATGPT_DATA_CONTROLS,
    WEB_CLAUDE_PRIVACY_SETTINGS,
    WEB_GROK_DATA_PAGE,
  ]);
  // Each step that opens a page opens the page the web app's step opens.
  const opened = PHONE_IMPORT_SOURCES.flatMap((source) =>
    source.steps.flatMap((step) => (step.link ? [step.link.url] : [])),
  );
  expect(opened).toEqual([
    WEB_CHATGPT_DATA_CONTROLS,
    WEB_CLAUDE_PRIVACY_SETTINGS,
    WEB_GROK_DATA_PAGE,
  ]);
});

test("each assistant's steps are the web app's words", () => {
  const sources = join(
    import.meta.dir,
    "../../app/src/components/imports/sources",
  );
  for (const source of PHONE_IMPORT_SOURCES) {
    const said = readFileSync(join(sources, `${source.id}.tsx`), "utf8")
      .replace(/\s+/g, " ")
      .replace(/&apos;|'/g, "'");
    for (const step of source.steps.slice(0, 3)) {
      const first = step.text.split(". ")[0] ?? step.text;
      expect(said).toContain(first);
      if (step.link) expect(said).toContain(step.link.label);
    }
  }
});
