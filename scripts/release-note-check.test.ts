import { describe, expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  addedDeprecations,
  type PullRequestFacts,
  releaseNoteProblems,
  releaseSystemPullRequest,
} from "./release-note-check";
import {
  combineNotes,
  parseGroups,
  parseNote,
  renderGroups,
} from "./release-notes";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (78 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");
const fixture = (name: string) =>
  readFileSync(
    join(import.meta.dir, "release-note-check.fixtures", name),
    "utf8",
  );

/** #2654's real description, which carried no note: its lines went into CHANGELOG.md. */
const BODY_2654 = fixture("pr-2654.md");
/** The lines #2654 added to CHANGELOG.md, which its description carries now instead. */
const NOTE_2654 = fixture("pr-2654-changelog.md");
const WITH_NOTE = `${BODY_2654}\n## Changelog\n\n${NOTE_2654}`;

/** #2654 as GitHub describes it: a person's branch, the spec, the clients and CHANGELOG.md. */
const PR_2654: PullRequestFacts = {
  author: "davidmckayv",
  authorType: "User",
  headRef: "waste/urls",
  headRepository: "CopilotKit/OpenBot",
  repository: "CopilotKit/OpenBot",
  body: BODY_2654,
  files: [
    "CHANGELOG.md",
    "api/openapi.yaml",
    "api/openapi/bot-grants.yaml",
    "app/src/lib/api/generated/bot-grants/bot-grants.ts",
  ],
};

/** Release v1.2.7's own pull request (#2648), as Create release PR opened it. */
const RELEASE_2648: PullRequestFacts = {
  author: "github-actions[bot]",
  authorType: "Bot",
  headRef: "release/publish/v1.2.7",
  headRepository: "CopilotKit/OpenBot",
  repository: "CopilotKit/OpenBot",
  body: "## Release v1.2.7\n\nMerging this publishes the image, tags the commit and creates the GitHub Release.",
  files: [
    "CHANGELOG.md",
    "backend-images.env",
    "desktop/src-tauri/Cargo.lock",
    "desktop/src-tauri/Cargo.toml",
    "package.json",
  ],
};

const SPEC = () =>
  Bun.YAML.parse(readFileSync(join(ROOT, "api/openapi.yaml"), "utf8"));

/** The real spec with each of #2654's two deprecation marks (deprecated 2026-12-01) changed. */
function with2654Marks(change: (record: Record<string, unknown>) => void) {
  const spec = SPEC();
  const walk = (node: unknown) => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item);
      return;
    }
    if (typeof node !== "object" || node === null) return;
    const record = node as Record<string, unknown>;
    if (record["x-deprecation-date"] === "2026-12-01") change(record);
    for (const value of Object.values(record)) walk(value);
  };
  walk(spec);
  return spec;
}

/** The real spec as it was before #2654: its two deprecations not yet marked. */
function before2654(): unknown {
  return with2654Marks((record) => {
    delete record.deprecated;
    delete record["x-deprecation-date"];
    delete record["x-sunset"];
  });
}

/**
 * The real spec as #2654 left it: its two deprecations with the sunset its note named, 2027-12-01.
 * They moved a day later once v1.2.8 served them, to a full 365 days after that release.
 */
function as2654LeftIt(): unknown {
  return with2654Marks((record) => {
    record["x-sunset"] = "2027-12-01";
  });
}

describe("a release note", () => {
  test("is read from under ## Changelog, comments and Windows line ends taken out", () => {
    const body = `## What this changes\r\n\r\nA fix.\r\n\r\n## Changelog\r\n\r\n<!-- Template help. -->\r\n${NOTE_2654.replace(/\n/g, "\r\n")}\r\n## Proof\r\n\r\nRan it.`;
    const note = parseNote(body);
    expect(note.kind).toBe("notes");
    if (note.kind !== "notes") return;
    expect(renderGroups(note.groups)).toBe(NOTE_2654.trim());
  });

  test("a fenced Markdown example cannot hide the real changelog", () => {
    const body = [
      "## What this changes",
      "````markdown",
      "```yaml",
      "~~~",
      "## Changelog",
      "**Example.**",
      "- This is inside the example.",
      "```",
      "````",
      "## Changelog",
      "**Local setup.**",
      "- The real note.",
    ].join("\n");
    expect(parseNote(body)).toEqual({
      kind: "notes",
      groups: [{ heading: "Local setup.", lines: ["- The real note."] }],
    });
  });

  test("none, for a change nobody running OpenBot would notice", () => {
    for (const text of ["none", "None.", "none: CI only", "NONE"]) {
      expect(parseNote(`## Changelog\n\n${text}\n`).kind).toBe("none");
    }
  });

  test("missing: no heading, or nothing but the template's comment under it", () => {
    expect(parseNote(BODY_2654).kind).toBe("missing");
    expect(parseNote(null).kind).toBe("missing");
    expect(
      parseNote(
        "## Changelog\n\n<!-- Write the note here. -->\n\n## Proof\n\nx",
      ).kind,
    ).toBe("missing");
  });

  test("the old template's checkbox is not a note: it names what to do", () => {
    const note = parseNote(
      "## Changelog\n\n- [ ] A line in `CHANGELOG.md` under `Unreleased`, or a sentence on why a deployment behaves no\n      differently afterwards.\n",
    );
    expect(note.kind).toBe("invalid");
    if (note.kind !== "invalid") return;
    expect(note.problems[0]).toContain("comes before any heading");
  });

  test("a heading with nothing under it is refused", () => {
    const note = parseNote(
      "## Changelog\n\n**API.**\n\n**Signing in.**\n\n- A line.",
    );
    expect(note).toEqual({
      kind: "invalid",
      problems: ["**API.** has nothing under it."],
    });
  });

  test("CHANGELOG.md's own released sections read back exactly as they are written", () => {
    const changelog = readFileSync(join(ROOT, "CHANGELOG.md"), "utf8");
    for (const version of ["1.2.7", "1.2.6", "1.2.5"]) {
      const section = changelog
        .split(`\n## ${version}\n`)[1]
        .split(/\n## /)[0]
        .trim();
      const { groups, problems } = parseGroups(section);
      expect(problems).toEqual([]);
      expect(renderGroups(groups)).toBe(section);
    }
  });

  test("notes merge by heading, Before upgrading first, the rest in the order they came", () => {
    const desktop = parseGroups(
      "**OpenBot Desktop.**\n\n- Desktop's sign-in address stays short.\n\n**API.**\n\n- Added: the scope `openbot`.",
    ).groups;
    const urls = parseGroups(NOTE_2654).groups;
    const more = parseGroups(
      "**API.**\n\n- Changed: tokens of OpenBot's own apps.",
    ).groups;
    expect(renderGroups(combineNotes([desktop, urls, more]))).toBe(
      [
        NOTE_2654.split("\n\n**Smaller addresses.**")[0],
        "**OpenBot Desktop.**\n\n- Desktop's sign-in address stays short.",
        "**API.**\n\n- Added: the scope `openbot`.\n- Changed: tokens of OpenBot's own apps.",
        `**Smaller addresses.**${NOTE_2654.split("**Smaller addresses.**")[1].trimEnd()}`,
      ].join("\n\n"),
    );
  });
});

describe("the release note check", () => {
  test("refuses a person's pull request that changes CHANGELOG.md, even with a note", () => {
    const problems = releaseNoteProblems({ ...PR_2654, body: WITH_NOTE });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("CHANGELOG.md is written by the release");
  });

  test("passes the same pull request once CHANGELOG.md is out of it and the note is in the description", () => {
    const pr = {
      ...PR_2654,
      body: WITH_NOTE,
      files: PR_2654.files.filter((file) => file !== "CHANGELOG.md"),
    };
    expect(
      releaseNoteProblems(pr, addedDeprecations(before2654(), as2654LeftIt())),
    ).toEqual([]);
  });

  test("refuses a description with no note, and says how to write one", () => {
    const problems = releaseNoteProblems({
      ...PR_2654,
      files: ["app/src/lib/marks.ts"],
    });
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("no release note");
    expect(problems[0]).toContain("none");
  });

  test("passes none", () => {
    expect(
      releaseNoteProblems({
        ...PR_2654,
        body: `${BODY_2654}\n## Changelog\n\nnone\n`,
        files: ["scripts/ci-changes.ts"],
      }),
    ).toEqual([]);
  });

  test("lets the release's own pull request write CHANGELOG.md, with no note of its own", () => {
    expect(releaseSystemPullRequest(RELEASE_2648)).toBe(true);
    expect(releaseNoteProblems(RELEASE_2648)).toEqual([]);
    for (const headRef of [
      "release/publish/v1.2.8-rc.1",
      "merge-back/v1.2.0",
      "main-images/v1.2.7",
    ]) {
      expect(releaseNoteProblems({ ...RELEASE_2648, headRef })).toEqual([]);
    }
  });

  test("lets the release's own pull request through when the CI App opened it, as v1.2.19's was", () => {
    // Create release PR opens the release PR with the CI App's token since 1.2.18, so its required
    // checks start by themselves; v1.2.19's (#3897) was the first, and this check failed it.
    const release1219: PullRequestFacts = {
      ...RELEASE_2648,
      author: "copilotkit-ci[bot]",
      headRef: "release/publish/v1.2.19",
      body: "## Release v1.2.19\n\nMerging this publishes the image, tags the commit and creates the GitHub Release.",
    };
    expect(releaseSystemPullRequest(release1219)).toBe(true);
    expect(releaseNoteProblems(release1219)).toEqual([]);
    for (const headRef of ["merge-back/v1.3.0", "main-images/v1.2.19"]) {
      expect(releaseNoteProblems({ ...release1219, headRef })).toEqual([]);
    }
    // The CI App from any other branch, or a fork, is held to the rule like anyone.
    for (const pr of [
      { ...release1219, headRef: "fix/changelog" },
      { ...release1219, headRepository: "someone/OpenBot" },
    ]) {
      expect(releaseNoteProblems(pr).join("\n")).toContain(
        "CHANGELOG.md is written by the release",
      );
    }
  });

  test("a person can't pass as the release: not by its branch, its title or a fork", () => {
    for (const pr of [
      // A person's pull request from a branch named like the release's.
      { ...PR_2654, headRef: "release/publish/v1.2.8" },
      // The release's author from a branch the release never opens.
      { ...RELEASE_2648, headRef: "fix/changelog" },
      // A fork's branch, whoever it says opened it.
      { ...RELEASE_2648, headRepository: "someone/OpenBot" },
      // A user account named like the bot, which GitHub does not allow, but not a Bot either way.
      { ...RELEASE_2648, authorType: "User" },
    ]) {
      expect(releaseSystemPullRequest(pr)).toBe(false);
      expect(releaseNoteProblems(pr).join("\n")).toContain(
        "CHANGELOG.md is written by the release",
      );
    }
  });

  test("a new deprecation must be named in the note, with its sunset", () => {
    const added = addedDeprecations(before2654(), as2654LeftIt());
    expect(added.map((element) => element.key).sort()).toEqual([
      "GET /api/v2/organizations/{organizationId}/bots/{botId}/apps/{appId} query actions",
      "GET /api/v2/organizations/{organizationId}/people/{personId}/recording-titles",
    ]);
    const files = ["api/openapi.yaml"];
    // `none` for a change that deprecates something is not a note.
    expect(
      releaseNoteProblems(
        { ...PR_2654, files, body: "## Changelog\n\nnone" },
        added,
      ),
    ).toHaveLength(2);
    // The note without the recording titles' line misses exactly that one.
    const without = WITH_NOTE.split("\n")
      .filter((line) => !line.includes("recording-titles`: Sunset"))
      .join("\n");
    const problems = releaseNoteProblems(
      { ...PR_2654, files, body: without },
      added,
    );
    expect(problems).toHaveLength(1);
    expect(problems[0]).toContain("recording-titles");
    expect(problems[0]).toContain("2027-12-01");
  });

  test("the spec's deprecations already released are not this pull request's to note", () => {
    expect(addedDeprecations(SPEC(), SPEC())).toEqual([]);
  });
});
