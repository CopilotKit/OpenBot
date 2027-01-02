import { describe, expect, test } from "bun:test";
import type { AssistantImport, ImportSummary } from "@/lib/api/generated/model";
import { reminderSaid } from "@/components/imports/import-reminder";
import { partsToSend, unfinishedImportOf } from "@/lib/imports/upload";
import {
  countSaid,
  errorSaid,
  importedLine,
  progressPercent,
  progressSaid,
  statusSaid,
} from "@/lib/imports/words";

/**
 * What the import screens say of an import, and which parts of a file go again when it is added a
 * second time. The imports are the API's own examples (api/openapi/imports.yaml), as a server
 * answers them.
 */

const NONE = { added: 0, updated: 0, unchanged: 0, skipped: 0 };
const SUMMARY: ImportSummary = {
  conversations: { added: 12, updated: 3, unchanged: 1265, skipped: 0 },
  bots: NONE,
  routines: NONE,
  skills: NONE,
  memories: NONE,
  instructions: "added",
  apps: NONE,
  reconnect: [],
  notes: [],
};

/** A 70 MiB ChatGPT export in three 32 MiB parts, as the server first answers it. */
const WAITING: AssistantImport = {
  id: "aim_0e1f2a3b4c5d6f1d",
  status: "waiting-for-file",
  fileName: "chatgpt-export.zip",
  sizeBytes: 73400320,
  partBytes: 33554432,
  partCount: 3,
  maxFileBytes: 10737418240,
  receivedParts: [],
  createdAt: "2026-12-08T10:00:00Z",
};

describe("an import's own words", () => {
  test("a finished import says what came, never what stayed the same", () => {
    expect(importedLine(SUMMARY)).toBe(
      "12 new conversations, 3 updated, your custom instructions.",
    );
    expect(
      importedLine({
        ...SUMMARY,
        conversations: { added: 0, updated: 1, unchanged: 40, skipped: 0 },
        bots: { added: 2, updated: 0, unchanged: 0, skipped: 0 },
        instructions: "unchanged",
      }),
    ).toBe("1 conversation updated, 2 new Bots.");
    // A second upload of the same export brings nothing, and says so.
    expect(
      importedLine({
        ...SUMMARY,
        conversations: { added: 0, updated: 0, unchanged: 1280, skipped: 0 },
        instructions: "unchanged",
      }),
    ).toBe("Nothing new since your last import.");
  });

  test("one kind's row counts all four, and None when there were none", () => {
    expect(countSaid(SUMMARY.conversations)).toBe(
      "12 new, 3 updated, 1,265 unchanged",
    );
    expect(countSaid({ added: 0, updated: 0, unchanged: 0, skipped: 2 })).toBe(
      "2 skipped",
    );
    expect(countSaid(NONE)).toBe("None");
  });

  test("while importing, how far it has got; an unknown stage is just importing", () => {
    const importing = {
      progress: {
        stage: "conversations",
        conversations: 412,
        conversationsTotal: 1280,
      },
    };
    expect(progressSaid(importing)).toBe(
      "Bringing in conversations, 412 of 1,280",
    );
    expect(progressPercent(importing)).toBe(32);
    expect(
      progressSaid({ progress: { stage: "bots", conversations: 0 } }),
    ).toBe("Bringing in Bots");
    expect(
      progressSaid({ progress: { stage: "indexing", conversations: 0 } }),
    ).toBe("Importing");
    expect(
      progressPercent({ progress: { stage: "reading", conversations: 0 } }),
    ).toBeNull();
  });

  test("a row says each status, and an unknown one as importing", () => {
    expect(statusSaid(WAITING, 40)).toBe("Uploading, 40%");
    expect(
      statusSaid({ ...WAITING, status: "receiving", receivedParts: [1] }),
    ).toBe("Stopped at 33%. Add the same file again to carry on.");
    expect(statusSaid({ ...WAITING, status: "ready" })).toBe("Starting");
    expect(
      statusSaid({ ...WAITING, status: "imported", summary: SUMMARY }),
    ).toBe("12 new conversations, 3 updated, your custom instructions.");
    expect(
      statusSaid({
        ...WAITING,
        status: "failed",
        error: "OpenBot can't read this file.",
      }),
    ).toBe("OpenBot can't read this file.");
    expect(statusSaid({ ...WAITING, status: "rechecking" })).toBe("Importing");
  });

  test("a failed import never shows the server's raw validation output", () => {
    // A Claude export holding a message with no content, as the server said it.
    const raw =
      'A conversation\'s history couldn\'t be imported ([ { "code": "invalid_union", ' +
      '"errors": [ [ { "expected": "string", "code": "invalid_type", "path": [], ' +
      '"message": "Invalid input: expected string, received undefined" } ], ' +
      '[ { "expected": "array", "code": "invalid_type", "path": [], "message": ' +
      '"Invalid input: expected array, received undefined" } ] ], "path": ' +
      '[ "content" ], "message": "Invalid input" } ]). Try again.';
    expect(statusSaid({ ...WAITING, status: "failed", error: raw })).toBe(
      "A conversation's history couldn't be imported. Try again.",
    );
    // An error that is only a payload falls back to the row's own words.
    expect(errorSaid('[{"code":"invalid_union"}]')).toBeUndefined();
    expect(errorSaid(undefined)).toBeUndefined();
    // A plain sentence is said as it is.
    expect(errorSaid("OpenBot can't read this file.")).toBe(
      "OpenBot can't read this file.",
    );
  });
});

describe("the reminder's bar", () => {
  const due = (sourceName: string, lastImportedAt: string) => ({
    source: sourceName.toLowerCase(),
    sourceName,
    lastImportedAt,
  });
  const now = Date.parse("2026-12-08T10:00:00Z");

  test("says how long it has been since the oldest import that is due", () => {
    expect(
      reminderSaid(
        {
          enabled: true,
          everyDays: 30,
          due: [
            due("ChatGPT", "2026-11-02T10:04:00Z"),
            due("Claude", "2026-11-07T10:00:00Z"),
          ],
        },
        now,
      ),
    ).toBe("It's been 35 days since you imported from ChatGPT and Claude.");
  });

  test("says nothing when off, or when nothing is due", () => {
    expect(
      reminderSaid(
        {
          enabled: false,
          everyDays: 30,
          due: [due("ChatGPT", "2026-11-02T10:04:00Z")],
        },
        now,
      ),
    ).toBeNull();
    expect(
      reminderSaid({ enabled: true, everyDays: 30, due: [] }, now),
    ).toBeNull();
  });
});

describe("adding the same file again", () => {
  test("carries on its unfinished import, and sends only the parts that didn't arrive", () => {
    const stopped = { ...WAITING, status: "receiving", receivedParts: [2] };
    const file = { name: "chatgpt-export.zip", size: 73400320 };
    expect(unfinishedImportOf(file, [stopped])).toBe(stopped);
    expect(partsToSend(stopped)).toEqual([1, 3]);
  });

  test("starts afresh for another file, or one already imported", () => {
    const file = { name: "chatgpt-export.zip", size: 73400320 };
    expect(
      unfinishedImportOf({ ...file, size: 73400321 }, [WAITING]),
    ).toBeUndefined();
    expect(
      unfinishedImportOf(file, [
        { ...WAITING, status: "imported", summary: SUMMARY },
      ]),
    ).toBeUndefined();
    expect(partsToSend(WAITING)).toEqual([1, 2, 3]);
  });
});
