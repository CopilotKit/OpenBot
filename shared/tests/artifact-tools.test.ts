import { describe, expect, test } from "bun:test";
import { z } from "zod";
import { ARTIFACT_COMMENT_TOOL_REF } from "../artifacts/comment-tools";
import {
  ARTIFACT_MANAGE_TOOL_REF,
  ARTIFACT_SHARE_TOOL_REF,
  ARTIFACT_TOOL_DESCRIPTIONS,
  ARTIFACT_TOOL_PARAMETERS,
  ARTIFACT_TOOLS,
  artifactShareAsk,
  readArtifactAnswer,
} from "../artifacts/tools";
import { approvalPhrase, ownToolLabel } from "../tool-name";

const REF = {
  id: "q7JvXh2cR0aW9mBkTn4sLe",
  title: "Q4 launch plan",
  kind: "document",
  version: 3,
  url: "https://artifacts.open.bot/q7JvXh2cR0aW9mBkTn4sLe",
  visibility: "private",
};

describe("the artifact tools", () => {
  test("every tool has a description for the model and a JSON Schema a provider takes", () => {
    for (const name of ARTIFACT_TOOLS) {
      expect(ARTIFACT_TOOL_DESCRIPTIONS[name].length).toBeGreaterThan(40);
      const schema = z.toJSONSchema(ARTIFACT_TOOL_PARAMETERS[name]) as {
        type?: string;
      };
      expect(schema.type).toBe("object");
    }
  });

  test("every write names the version it was made on", () => {
    for (const name of [
      "artifact_edit",
      "artifact_rewrite",
      "artifact_patch",
      "artifact_restore",
    ] as const) {
      const schema = z.toJSONSchema(ARTIFACT_TOOL_PARAMETERS[name]) as {
        required?: string[];
      };
      expect(schema.required).toContain("if_version");
    }
  });

  test("a rename takes a new title and no version: it changes the record, not the content", () => {
    const rename = ARTIFACT_TOOL_PARAMETERS.artifact_rename;
    const schema = z.toJSONSchema(rename) as { required?: string[] };
    expect(schema.required).toEqual(["id", "title"]);
    expect(rename.safeParse({ id: REF.id, title: "" }).success).toBe(false);
    expect(
      rename.safeParse({ id: REF.id, title: "Q4 launch plan, final" }).success,
    ).toBe(true);
  });

  test("a pin takes the artifact and whether to pin it, and no version: a pin is the person's own", () => {
    const pin = ARTIFACT_TOOL_PARAMETERS.openbot_artifact_pin;
    const schema = z.toJSONSchema(pin) as { required?: string[] };
    expect(schema.required).toEqual(["id", "pinned"]);
    expect(pin.safeParse({ id: REF.id }).success).toBe(false);
    expect(pin.safeParse({ id: REF.id, pinned: "yes" }).success).toBe(false);
    expect(pin.safeParse({ id: REF.id, pinned: false }).success).toBe(true);
  });

  test("an edit needs at least one exact pair of old and new text", () => {
    const edit = ARTIFACT_TOOL_PARAMETERS.artifact_edit;
    expect(
      edit.safeParse({ id: REF.id, if_version: 1, edits: [] }).success,
    ).toBe(false);
    expect(
      edit.safeParse({
        id: REF.id,
        if_version: 1,
        edits: [{ old: "", new: "x" }],
      }).success,
    ).toBe(false);
    expect(
      edit.safeParse({
        id: REF.id,
        if_version: 1,
        edits: [{ old: "Three launches", new: "Four launches" }],
      }).success,
    ).toBe(true);
  });

  test("every tool has words for its step", () => {
    for (const name of ARTIFACT_TOOLS) {
      expect(ownToolLabel(name)).not.toBeNull();
      expect(ownToolLabel(name, true)).not.toBeNull();
    }
  });
});

describe("reading an answer back", () => {
  test("a write: the artifact and its new version", () => {
    expect(
      readArtifactAnswer(JSON.stringify({ ok: true, artifact: REF })),
    ).toEqual({ ok: true, artifact: REF });
  });

  test("a stale write: the current version, so the Bot reads it again", () => {
    expect(
      readArtifactAnswer(
        JSON.stringify({
          ok: false,
          reason: "Someone changed it.",
          conflict: { currentVersion: 4 },
        }),
      ),
    ).toEqual({
      ok: false,
      reason: "Someone changed it.",
      conflict: { currentVersion: 4 },
    });
  });

  test("an edit that matched twice says which one", () => {
    const answer = readArtifactAnswer({
      ok: false,
      reason: "Edit 2's old text appears 2 times.",
      failedEdit: { index: 1, matches: 2 },
    });
    expect(answer).toMatchObject({ failedEdit: { index: 1, matches: 2 } });
  });

  test("a read, a list, versions, an export and a share each read back as what they are", () => {
    expect(
      readArtifactAnswer({
        ok: true,
        artifact: REF,
        currentVersion: 3,
        content: { markdown: "# Q4" },
      }),
    ).toMatchObject({ currentVersion: 3, content: { markdown: "# Q4" } });
    expect(
      readArtifactAnswer({ ok: true, artifacts: [REF, { id: 1 }] }),
    ).toEqual({ ok: true, artifacts: [REF] });
    expect(
      readArtifactAnswer({
        ok: true,
        artifact: REF,
        versions: [
          {
            version: 3,
            author: {
              kind: "connected-bot",
              name: "Scout",
              onBehalfOf: "Dana",
            },
            note: "Added December",
            createdAt: "2026-11-30T12:00:00.000Z",
            current: true,
          },
        ],
      }),
    ).toMatchObject({
      versions: [{ version: 3, author: { kind: "connected-bot" } }],
    });
    expect(
      readArtifactAnswer({
        ok: true,
        artifact: REF,
        file: {
          attachmentId: "a1",
          name: "Q4 launch plan.docx",
          mimeType:
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
          sizeBytes: 8123,
          url: "/api/attachments/a1",
        },
      }),
    ).toMatchObject({ file: { name: "Q4 launch plan.docx" } });
    expect(
      readArtifactAnswer({
        ok: true,
        artifact: REF,
        shared: {
          visibility: "organization",
          people: [{ who: "sam@example.com", role: "editor", kind: "invited" }],
        },
      }),
    ).toMatchObject({ shared: { visibility: "organization" } });
  });

  test("a rename: the artifact under its new name, and the name it had", () => {
    expect(
      readArtifactAnswer({
        ok: true,
        artifact: { ...REF, title: "Q4 launch plan, final" },
        renamed: { from: "Q4 launch plan" },
      }),
    ).toEqual({
      ok: true,
      artifact: { ...REF, title: "Q4 launch plan, final" },
      renamed: { from: "Q4 launch plan" },
    });
    expect(
      readArtifactAnswer({ ok: true, artifact: REF, renamed: { from: 3 } }),
    ).toBeNull();
  });

  test("a pin: the artifact and whether it is pinned for the person now, never read as a plain write", () => {
    expect(
      readArtifactAnswer({ ok: true, artifact: REF, pinned: true }),
    ).toEqual({ ok: true, artifact: REF, pinned: true });
    expect(
      readArtifactAnswer(
        JSON.stringify(
          JSON.stringify({ ok: true, artifact: REF, pinned: false }),
        ),
      ),
    ).toEqual({ ok: true, artifact: REF, pinned: false });
    // Not a boolean: not a pin, so it falls through to the plain write and says nothing of a pin.
    expect(
      readArtifactAnswer({ ok: true, artifact: REF, pinned: "yes" }),
    ).toEqual({ ok: true, artifact: REF });
  });

  test("a page's write carries what its build warned about, each with its place when it has one", () => {
    expect(
      readArtifactAnswer({
        ok: true,
        artifact: { ...REF, kind: "page" },
        warnings: [
          {
            file: "src/App.tsx",
            line: 3,
            column: 12,
            message: 'src/App.tsx:3:12: Duplicate key "a" in object literal',
            path: 'files["src/App.tsx"]',
          },
          { message: "No place" },
          { file: "src/App.tsx" },
          "not a warning",
        ],
      }),
    ).toEqual({
      ok: true,
      artifact: { ...REF, kind: "page" },
      warnings: [
        {
          file: "src/App.tsx",
          line: 3,
          column: 12,
          message: 'src/App.tsx:3:12: Duplicate key "a" in object literal',
        },
        { message: "No place" },
      ],
    });
    // No warnings, no list.
    expect(
      readArtifactAnswer({ ok: true, artifact: REF, warnings: [] }),
    ).toEqual({ ok: true, artifact: REF });
  });

  /*
   * FOUND IN THE PARITY TEST. The built-in runtime hands a tool's text answer on as a JSON string of
   * it, where a connected Bot's run hands it on as it was, so a built-in Bot's cards read nothing.
   */
  test("an answer written as a JSON string again reads the same as the answer", () => {
    const answer = JSON.stringify({ ok: true, artifact: REF });
    expect(readArtifactAnswer(JSON.stringify(answer))).toEqual(
      readArtifactAnswer(answer),
    );
    expect(readArtifactAnswer(JSON.stringify(answer))).toEqual({
      ok: true,
      artifact: REF,
    });
  });

  test("the manage tool's answers each read back as what they are, never as a plain write", () => {
    const request = {
      id: "req_8f2",
      who: "Sam Lee",
      email: "sam@example.com",
      role: "editor",
      message: "Need to fix the numbers",
      createdAt: "2026-12-11T09:00:00.000Z",
    };
    expect(
      readArtifactAnswer({
        ok: true,
        deleted: { id: REF.id, title: REF.title, kind: REF.kind },
      }),
    ).toEqual({
      ok: true,
      deleted: { id: REF.id, title: REF.title, kind: REF.kind },
    });
    expect(
      readArtifactAnswer({
        ok: true,
        artifact: { ...REF, title: "Q4 launch plan (copy)", version: 1 },
        duplicatedFrom: { id: REF.id, title: REF.title, version: 3 },
      }),
    ).toMatchObject({
      duplicatedFrom: { id: REF.id, title: REF.title, version: 3 },
    });
    // Asking reveals nothing: an artifact the person can't open is named by its id alone.
    expect(
      readArtifactAnswer({
        ok: true,
        requested: { id: REF.id, role: "viewer", title: null, owner: null },
      }),
    ).toEqual({
      ok: true,
      requested: { id: REF.id, role: "viewer", title: null, owner: null },
    });
    expect(
      readArtifactAnswer({ ok: true, artifact: REF, requests: [request] }),
    ).toEqual({ ok: true, artifact: REF, requests: [request] });
    expect(
      readArtifactAnswer({ ok: true, artifact: REF, declined: request }),
    ).toEqual({ ok: true, artifact: REF, declined: request });
    // A delete nobody asked for in a conversation says so, by a field and not by its words.
    expect(
      readArtifactAnswer({
        ok: false,
        refused: true,
        unattended: true,
        reason: "Deleting an artifact can't be undone.",
      }),
    ).toMatchObject({ ok: false, refused: true, unattended: true });
  });

  test("anything else is not an answer", () => {
    expect(readArtifactAnswer("Error: the run stopped")).toBeNull();
    expect(readArtifactAnswer(undefined)).toBeNull();
    expect(readArtifactAnswer({ ok: true, artifact: { id: "x" } })).toBeNull();
  });
});

describe("the approval card for the manage and comment tools", () => {
  const target = { artifact: { id: REF.id, title: "Q4 launch plan" } };
  test.each([
    [
      { action: "delete" },
      target,
      "delete “Q4 launch plan” and every version of it",
    ],
    [
      { action: "duplicate" },
      target,
      "make a private copy of “Q4 launch plan”",
    ],
    [
      { action: "request_access", role: "editor" },
      { ...target, owner: "Dana Reyes" },
      "ask Dana Reyes for edit access to “Q4 launch plan”",
    ],
    // One the person can't open: no name, no owner.
    [
      { action: "request_access" },
      {},
      "ask its owner for view access to an artifact",
    ],
    [
      { action: "decline_request" },
      { ...target, requester: "Sam Lee" },
      "turn down Sam Lee's request for “Q4 launch plan”",
    ],
  ])("%o asks the person to %s", (args, aimed, said) => {
    expect(
      approvalPhrase({
        toolRef: ARTIFACT_MANAGE_TOOL_REF,
        scope: "openbot",
        args,
        target: aimed,
      }),
    ).toContain(said);
  });

  test.each([
    [{ action: "start" }, "comment on “Q4 launch plan”"],
    [{ action: "delete" }, "delete your comment on “Q4 launch plan”"],
    [{ action: "reopen" }, "reopen a comment thread on “Q4 launch plan”"],
  ])("a comment's %o asks to %s", (args, said) => {
    expect(
      approvalPhrase({
        toolRef: ARTIFACT_COMMENT_TOOL_REF,
        scope: "openbot",
        args,
        target,
      }),
    ).toContain(said);
  });
});

describe("the approval card for a share", () => {
  const target = { artifact: { id: REF.id, title: "Q4 launch plan" } };
  test.each([
    [
      { visibility: "public" },
      "share “Q4 launch plan” with anyone who has the link",
    ],
    [
      { visibility: "organization" },
      "share “Q4 launch plan” with your organization",
    ],
    [{ visibility: "private" }, "make “Q4 launch plan” private"],
    [
      { add: [{ who: "sam@example.com", role: "viewer" }] },
      "share “Q4 launch plan” with sam@example.com",
    ],
    [
      {
        add: [
          { who: "sam@example.com", role: "viewer" },
          { who: "Design", role: "editor" },
          { who: "kim@example.com", role: "viewer" },
        ],
      },
      "share “Q4 launch plan” with sam@example.com and kim@example.com as viewers and Design as an editor",
    ],
    [
      {
        add: [
          { who: "sam@example.com", role: "editor" },
          { who: "Design", role: "editor" },
        ],
      },
      "share “Q4 launch plan” with sam@example.com and Design as editors",
    ],
    [
      { remove: ["sam@example.com"] },
      "take sam@example.com off “Q4 launch plan”",
    ],
    [
      { visibility: "organization", remove: ["sam@example.com"] },
      "share “Q4 launch plan” with your organization and take sam@example.com off it",
    ],
    [
      {
        visibility: "public",
        add: [{ who: "alex@partner.example", role: "viewer" }],
        remove: ["Design", "kim@example.com"],
      },
      "share “Q4 launch plan” with anyone who has the link, share it with alex@partner.example and take Design and kim@example.com off it",
    ],
    [{}, "change who can open “Q4 launch plan”"],
  ])("%j asks %s", (args, words) => {
    expect(artifactShareAsk(args, target)).toBe(words);
    expect(
      approvalPhrase({
        toolRef: ARTIFACT_SHARE_TOOL_REF,
        scope: "openbot",
        args,
        target,
      }),
    ).toBe(words);
  });
});
