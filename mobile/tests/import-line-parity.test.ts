/**
 * The line under an import's title on the phone (../src/imports/import-line.ts) is the web app's import screen's
 * (app/src/lib/imports/words.ts `importDescription`), on imports as listAssistantImports really sends them: a file
 * added this year and another, one with no file name, and one OpenBot Desktop keeps in step.
 */
import { expect, test } from "bun:test";
import { importDescription as webImportDescription } from "../../app/src/lib/imports/words";
import type { AssistantImport } from "../src/api/generated/model";
import { importDescription } from "../src/imports/import-line";

const NOW = new Date("2026-12-31T12:00:00.000Z");

const imported = (extra: Partial<AssistantImport>) =>
  ({
    source: "chatgpt",
    sourceName: "ChatGPT",
    fileName: "export.zip",
    sizeBytes: 48_213_504,
    createdAt: "2026-12-08T15:04:00.000Z",
    ...extra,
  }) as AssistantImport;

test("a file the person added reads as the web app's line", () => {
  for (const one of [
    imported({}),
    imported({ source: "claude", sourceName: "Claude", sizeBytes: 912 }),
    imported({ createdAt: "2025-03-02T09:00:00.000Z", sizeBytes: 3_500_000 }),
    imported({ fileName: null as never }),
    imported({ source: "grok", sourceName: "Grok", fileName: "" }),
  ])
    expect(importDescription(one, NOW)).toBe(webImportDescription(one, NOW));
});

// Known difference: the web is the reference; see the phonecopies report.
test.failing("a coding tool OpenBot Desktop keeps in step reads as the web app's line", () => {
  for (const one of [
    imported({
      source: "claude-code",
      sourceName: "Claude Code",
      fileName: null as never,
    }),
    imported({
      source: "cursor",
      sourceName: null as never,
      fileName: null as never,
    }),
  ])
    expect(importDescription(one, NOW)).toBe(webImportDescription(one, NOW));
});
