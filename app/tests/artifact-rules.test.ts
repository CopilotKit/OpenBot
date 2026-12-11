import { describe, expect, test } from "bun:test";
import { artifactSnapshotOf } from "@/lib/artifacts/card";
import { accessEndedSentence, artifactEventOf } from "@/lib/artifacts/events";
import { sourceFiles, versionDiff } from "@/lib/artifacts/source";
import { authorName, exportFormats, kindName } from "@/lib/artifacts/words";

/**
 * The rules the artifact screens draw by, against what the server and the Bot's tools really answer:
 * which tool answers draw a card and at which version, who a version says made it, what the source
 * and the diff of a version are, and what the artifact's socket means.
 */

const url = "https://artifacts.open.bot/q7JvXh2cR0aW9mBkTn4sLe";
const ref = {
  id: "q7JvXh2cR0aW9mBkTn4sLe",
  title: "Q3 launch plan",
  kind: "document",
  version: 3,
  url,
  visibility: "private",
};

describe("a card from an artifact tool's answer", () => {
  test("is pinned to the version the answer names, with the call's note", () => {
    // artifact_edit's answer as the server writes it (shared/artifacts/tools.ts), as text.
    expect(
      artifactSnapshotOf(JSON.stringify({ ok: true, artifact: ref }), {
        id: ref.id,
        if_version: 2,
        note: "Raised the growth goal",
      }),
    ).toEqual({
      id: ref.id,
      title: "Q3 launch plan",
      kind: "document",
      version: 3,
      url,
      note: "Raised the growth goal",
      restoredFrom: null,
    });
  });

  test("says which version a restore brought back", () => {
    expect(
      artifactSnapshotOf({
        ok: true,
        artifact: { ...ref, version: 6 },
        restoredFrom: 2,
      })?.restoredFrom,
    ).toBe(2);
  });

  test("is not drawn for a refusal, a list, or a call still on its way", () => {
    expect(
      artifactSnapshotOf({
        ok: false,
        reason:
          "The artifact moved on to version 4. Read it, then make your change again.",
        conflict: { currentVersion: 4 },
      }),
    ).toBeNull();
    expect(artifactSnapshotOf({ ok: true, artifacts: [ref] })).toBeNull();
    expect(artifactSnapshotOf(undefined)).toBeNull();
    expect(artifactSnapshotOf("not json")).toBeNull();
  });

  test("keeps a kind this app doesn't know yet, for the card to name generically", () => {
    const snapshot = artifactSnapshotOf({
      ok: true,
      artifact: { ...ref, kind: "whiteboard" },
    });
    expect(snapshot?.kind).toBe("whiteboard");
    expect(kindName("whiteboard")).toBe("Artifact");
    expect(exportFormats("whiteboard")).toEqual([]);
  });
});

describe("who made a version", () => {
  const me = "dana";
  test("a person: You, or their name", () => {
    expect(
      authorName({ kind: "person", id: "dana", name: "Dana Whitfield" }, me),
    ).toBe("You");
    expect(
      authorName({ kind: "person", id: "sam", name: "Sam Ortiz" }, me),
    ).toBe("Sam Ortiz");
  });
  test("a Bot for a person: the Bot, and who it worked for", () => {
    const bot = (forWhom: { id: string; name: string | null }) => ({
      kind: "bot",
      id: "researcher",
      name: "Researcher",
      onBehalfOf: forWhom,
    });
    expect(authorName(bot({ id: "dana", name: "Dana Whitfield" }), me)).toBe(
      "Researcher for you",
    );
    expect(authorName(bot({ id: "sam", name: "Sam Ortiz" }), me)).toBe(
      "Researcher for Sam Ortiz",
    );
  });
  test("a connected Bot: its own name", () => {
    expect(
      authorName(
        {
          kind: "connected-bot",
          id: "forecaster",
          name: "Forecaster",
          onBehalfOf: { id: "dana", name: "Dana" },
        },
        me,
      ),
    ).toBe("Forecaster");
  });
  test("an account that is gone, and a kind this app doesn't know, read as the API asks", () => {
    expect(authorName({ kind: "person", id: null, name: null }, me)).toBe(
      "Someone",
    );
    expect(authorName({ kind: "robot", id: "x", name: "Helper" }, me)).toBe(
      "Helper",
    );
  });
});

describe("a version's source and what changed", () => {
  test("a page's entry file comes first, then the rest, then its packages", () => {
    const files = sourceFiles("page", {
      files: {
        "lib/price.ts": "export const price = 12;\n",
        "App.tsx": "export default 1;\n",
      },
      entry: "App.tsx",
      packages: { recharts: "3.2.1" },
    });
    expect(files.map((file) => file.name)).toEqual([
      "App.tsx",
      "lib/price.ts",
      "packages.json",
    ]);
  });

  test("a document compares line by line, counting what was added and removed", () => {
    const before = sourceFiles("document", {
      markdown: "# Plan\n\nGrow by 15%\n",
    });
    const after = sourceFiles("document", {
      markdown: "# Plan\n\nGrow by 20%\n\n## Risks\n",
    });
    const diff = versionDiff(before, after);
    expect(diff.added).toBe(3);
    expect(diff.removed).toBe(1);
    expect(
      diff.rows.filter((row) => row.kind === "del").map((row) => row.text),
    ).toEqual(["Grow by 15%"]);
  });

  test("adding and removing an empty source file is visible without adding lines", () => {
    const empty = { name: "styles.css", language: "css", text: "" };
    expect(versionDiff([], [empty])).toEqual({
      rows: [{ kind: "file-add", text: empty.name }],
      added: 0,
      removed: 0,
    });
    expect(versionDiff([empty], [])).toEqual({
      rows: [{ kind: "file-del", text: empty.name }],
      added: 0,
      removed: 0,
    });
    expect(versionDiff([empty], [empty]).rows).toEqual([]);
  });

  test("the same content twice has nothing to show", () => {
    const files = sourceFiles("sheet", {
      sheets: [{ name: "A", columns: [], rows: [] }],
    });
    expect(versionDiff(files, files).rows).toEqual([]);
  });
});

describe("the artifact's socket", () => {
  test("access ended, with why, and a reason this app doesn't know read as unshared", () => {
    expect(
      artifactEventOf(
        JSON.stringify({
          artifactId: "a",
          organizationId: "o",
          reason: "deleted",
        }),
      ),
    ).toEqual({ kind: "ended", reason: "deleted" });
    expect(
      artifactEventOf({
        artifactId: "a",
        organizationId: "o",
        reason: "expired",
      }),
    ).toEqual({
      kind: "ended",
      reason: "unshared",
    });
    expect(accessEndedSentence("unshared")).toBe(
      "This artifact isn't shared with you any more.",
    );
  });
  test("who may see it changed, and anything else ignored", () => {
    expect(artifactEventOf({ artifactId: "a", organizationId: "o" })).toEqual({
      kind: "changed",
    });
    expect(artifactEventOf("nonsense")).toBeNull();
    expect(artifactEventOf({ hello: true })).toBeNull();
  });
});
