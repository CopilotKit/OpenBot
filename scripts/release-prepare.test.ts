import { afterEach, expect, test, setDefaultTimeout } from "bun:test";
import {
  copyFileSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ApiPull, Collected } from "./release-collect-notes";
import { parseGroups } from "./release-notes";
import {
  main,
  type PrepareOptions,
  prepareRelease as prepareWith,
} from "./release-prepare";
import type { Bump, Kind } from "./release-version";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (101 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const directories: string[] = [];

/** What a release ships when no pull request since the last one carries a note. */
const nothing = (): Collected => ({
  previousTag: "v0.1.0",
  notes: [],
  none: [],
  problems: [],
  skipped: [],
  before: [],
  withoutPull: [],
});

const pull = (number: number, body: string | null): ApiPull => ({
  number,
  title: `Change ${number}`,
  html_url: `https://github.com/CopilotKit/OpenBot/pull/${number}`,
  body,
  user: { login: "davidmckayv" },
  head: { ref: `change-${number}`, repo: { full_name: "CopilotKit/OpenBot" } },
  merged_at: "2026-12-01T00:00:00Z",
  merge_commit_sha: `sha${number}`,
});

/** Notes from pull requests, each given as the text under its `## Changelog`. */
const fromPulls =
  (...notes: string[]) =>
  (): Collected => ({
    ...nothing(),
    notes: notes.map((note, index) => ({
      pull: pull(100 + index, `## Changelog\n\n${note}`),
      groups: parseGroups(note).groups,
    })),
  });

/** prepareRelease with no pull requests to read unless a test gives some. */
const prepareRelease = (
  root: string,
  bump: Bump,
  kind: Kind,
  options: PrepareOptions = {},
) => prepareWith(root, bump, kind, { collect: nothing, ...options });

const cargo = (version: string) =>
  `[package]\nname = "openbot-desktop"\nversion = "${version}"\n\n[dependencies]\nexample = "0.0.10"\n`;
const lock = (version: string) =>
  `version = 4\n\n[[package]]\nname = "example"\nversion = "0.0.10"\n\n[[package]]\nname = "openbot-desktop"\nversion = "${version}"\ndependencies = ["example"]\n`;

// What sat under Unreleased before notes moved into pull requests' descriptions.
const LEGACY = "**Changes.**\n\n- Something new.\n";
const LEGACY_NOTES = "**Changes.**\n\n- Something new.";

function fixture(version: string, unreleased = LEGACY) {
  const root = mkdtempSync(join(tmpdir(), "openbot-release-prepare-"));
  directories.push(root);
  mkdirSync(join(root, "desktop/src-tauri"), { recursive: true });
  mkdirSync(join(root, "desktop/scripts"));
  mkdirSync(join(root, "scripts"));
  const write = (path: string, text: string) =>
    writeFileSync(join(root, path), text);
  write("package.json", `${JSON.stringify({ version }, null, 2)}\n`);
  write(
    "CHANGELOG.md",
    `# Changelog\n\n## Unreleased\n\n${unreleased}\n## 0.1.0\n\n- First.\n`,
  );
  write(
    "desktop/src-tauri/tauri.conf.json",
    '{"version":"../../package.json"}',
  );
  write("desktop/src-tauri/Cargo.toml", cargo(version));
  write("desktop/src-tauri/Cargo.lock", lock(version));
  write(
    "backend-images.env",
    "# The OpenBot images.\n#\n# Pinned by tag.\nOPENBOT_BACKEND_TAG=main\n",
  );
  copyFileSync(
    join(import.meta.dir, "../desktop/scripts/desktop-version.ts"),
    join(root, "desktop/scripts/desktop-version.ts"),
  );
  copyFileSync(
    join(import.meta.dir, "release-version.ts"),
    join(root, "scripts/release-version.ts"),
  );
  const read = (path: string) => readFileSync(join(root, path), "utf8");
  return { root, read };
}

afterEach(() => {
  for (const directory of directories.splice(0)) {
    rmSync(directory, { recursive: true, force: true });
  }
});

test("a stable patch promotes the changelog and moves Cargo", () => {
  const { root, read } = fixture("0.2.0");
  const result = prepareRelease(root, "patch", "stable");
  expect(result.version).toBe("0.2.1");
  // Every release PR goes into its release branch, never main (scripts/release-never-main.test.ts).
  expect(result.base).toBe("release/0.2");
  expect(result.notes).toBe(LEGACY_NOTES);
  expect(JSON.parse(read("package.json")).version).toBe("0.2.1");
  expect(read("CHANGELOG.md")).toBe(
    `# Changelog\n\n## Unreleased\n\n## 0.2.1\n\n${LEGACY_NOTES}\n\n## 0.1.0\n\n- First.\n`,
  );
  expect(read("desktop/src-tauri/Cargo.toml")).toContain('version = "0.2.1"');
  expect(read("desktop/src-tauri/Cargo.lock")).toContain(
    'name = "openbot-desktop"\nversion = "0.2.1"',
  );
});

test("a release pins the OpenBot images to its own version", () => {
  for (const [version, kind, expected] of [
    ["0.2.0", "stable", "v0.2.1"],
    ["0.2.0", "rc", "v0.2.1-rc.1"],
    ["0.3.0-rc.2", "final", "v0.3.0"],
  ] as const) {
    const { root, read } = fixture(version);
    prepareRelease(root, "patch", kind);
    expect(read("backend-images.env")).toBe(
      `# The OpenBot images.\n#\n# Pinned by tag.\nOPENBOT_BACKEND_TAG=${expected}\n`,
    );
  }
});

test("a release refuses a backend-images.env with no single tag line", () => {
  for (const text of [
    "# Nothing pinned.\n",
    "OPENBOT_BACKEND_TAG=a\nOPENBOT_BACKEND_TAG=b\n",
  ]) {
    const { root } = fixture("0.2.0");
    writeFileSync(join(root, "backend-images.env"), text);
    expect(() => prepareRelease(root, "patch", "stable")).toThrow(
      "must set OPENBOT_BACKEND_TAG on exactly one line",
    );
  }
});

test("a candidate writes its notes under Unreleased, where publishing it reads them", () => {
  const { root, read } = fixture("0.2.0");
  const result = prepareRelease(root, "minor", "rc", {
    collect: fromPulls("**API.**\n\n- **Added: something.**"),
  });
  expect(result.version).toBe("0.3.0-rc.1");
  expect(result.base).toBe("release/0.3");
  const notes = `${LEGACY_NOTES}\n\n**API.**\n\n- **Added: something.**`;
  expect(result.notes).toBe(notes);
  expect(read("CHANGELOG.md")).toBe(
    `# Changelog\n\n## Unreleased\n\n${notes}\n\n## 0.1.0\n\n- First.\n`,
  );
});

test("final finishes a candidate under its own heading", () => {
  const { root, read } = fixture("0.3.0-rc.2");
  const result = prepareRelease(root, "patch", "final");
  expect(result.version).toBe("0.3.0");
  expect(result.base).toBe("release/0.3");
  expect(result.notes).toBe(LEGACY_NOTES);
  expect(read("CHANGELOG.md")).toContain(
    `## Unreleased\n\n## 0.3.0\n\n${LEGACY_NOTES}\n\n## 0.1.0`,
  );
});

test("a release's notes are its pull requests' notes, merged by heading, Before upgrading first", () => {
  const { root, read } = fixture("0.2.0", "\n");
  const result = prepareRelease(root, "patch", "stable", {
    collect: fromPulls(
      "**Conversations.**\n\n- **One.** First.",
      "**Before upgrading.**\n\n- **No migrations.**\n\n**Conversations.**\n\n- **Two.** Second,\n  wrapped.",
    ),
  });
  const notes =
    "**Before upgrading.**\n\n- **No migrations.**\n\n**Conversations.**\n\n- **One.** First.\n- **Two.** Second,\n  wrapped.";
  expect(result.notes).toBe(notes);
  expect(read("CHANGELOG.md")).toBe(
    `# Changelog\n\n## Unreleased\n\n## 0.2.1\n\n${notes}\n\n## 0.1.0\n\n- First.\n`,
  );
});

test("a later candidate or the final reads Unreleased from where the release line began, so no note counts twice", () => {
  // The first candidate wrote the old Unreleased and its pull request's note under Unreleased on
  // the release branch. The final reads the old Unreleased from the commit that candidate was cut
  // from, and the note from the pull request again.
  const note = "**API.**\n\n- **Added: something.**";
  const { root, read } = fixture("0.3.0-rc.1", `${LEGACY_NOTES}\n\n${note}\n`);
  const result = prepareRelease(root, "patch", "final", {
    collect: () => ({
      ...fromPulls(note)(),
      startedFrom: {
        tag: "v0.3.0-rc.1",
        changelog: `# Changelog\n\n## Unreleased\n\n${LEGACY}\n## 0.1.0\n\n- First.\n`,
      },
    }),
  });
  expect(result.notes).toBe(`${LEGACY_NOTES}\n\n${note}`);
  expect(read("CHANGELOG.md")).toBe(
    `# Changelog\n\n## Unreleased\n\n## 0.3.0\n\n${LEGACY_NOTES}\n\n${note}\n\n## 0.1.0\n\n- First.\n`,
  );
});

test("a pull request without a note stops the release, named, and nothing is written", () => {
  const { root, read } = fixture("0.2.0");
  const before = read("CHANGELOG.md");
  const missing = pull(2646, "## What this changes\n\nA fix.");
  expect(() =>
    prepareRelease(root, "patch", "stable", {
      collect: () => ({
        ...nothing(),
        problems: [
          {
            pull: missing,
            problems: ["Its description has no note under ## Changelog."],
          },
        ],
      }),
    }),
  ).toThrow(
    "- #2646 Change 2646 (https://github.com/CopilotKit/OpenBot/pull/2646): Its description has no note under ## Changelog.",
  );
  expect(read("CHANGELOG.md")).toBe(before);
  expect(JSON.parse(read("package.json")).version).toBe("0.2.0");
});

test("lines under Unreleased with no heading are refused, not guessed at", () => {
  const { root } = fixture("0.2.0", "- Something new.\n");
  expect(() => prepareRelease(root, "patch", "stable")).toThrow(
    "The lines under '## Unreleased' in CHANGELOG.md can't be read",
  );
});

for (const kind of ["stable", "rc", "beta", "final"] as Kind[]) {
  test(`no note anywhere throws for ${kind}`, () => {
    const { root } = fixture(kind === "final" ? "0.3.0-rc.1" : "0.2.0", "\n");
    expect(() => prepareRelease(root, "patch", kind)).toThrow(
      "A release nobody can describe is not a release.",
    );
  });
}

const deprecatedSpec = `openapi: 3.1.0
info: { title: t, version: "1" }
paths:
  /api/v2/things/{thingId}:
    get:
      deprecated: true
      x-deprecation-date: "2026-12-01"
      x-sunset: "2027-12-01"
      parameters:
        - { name: thingId, in: path, required: true, schema: { type: string } }
      responses: { "200": { description: ok } }
`;

test("a release that would ship a deprecation its changelog doesn't list is refused", () => {
  const { root, read } = fixture("0.2.0");
  mkdirSync(join(root, "api"));
  writeFileSync(join(root, "api/openapi.yaml"), deprecatedSpec);
  expect(() => prepareRelease(root, "patch", "stable")).toThrow(
    "- `GET /api/v2/things/{thingId}`: Sunset 2027-12-01",
  );
  expect(JSON.parse(read("package.json")).version).toBe("0.2.0");

  // Listed in a pull request's note, with its sunset, it ships.
  const result = prepareRelease(root, "patch", "stable", {
    collect: fromPulls(
      "**Before upgrading.**\n\n- **Deprecated.**\n  - `GET /api/v2/things/{thingId}`: Sunset 2027-12-01.",
    ),
  });
  expect(result.version).toBe("0.2.1");
});

test("a missing Unreleased heading throws", () => {
  const { root } = fixture("0.2.0");
  writeFileSync(join(root, "CHANGELOG.md"), "# Changelog\n");
  expect(() => prepareRelease(root, "patch", "stable")).toThrow(
    "no '## Unreleased' section",
  );
});

const cliPath = "desktop/intelligence-cli.json";

// The shape intelligence-cli.json has: the CLI choice and the pinned Node, laid out the way
// biome formats it.
const node = {
  version: "26.13.0",
  sha256: {
    "darwin-arm64":
      "d38bd5e5a2ddce6bbb5ce45e46e208337da4d51fffe611e567fd32073d6439f6",
    "win32-x64":
      "14319838b3f355e0398c13569a90270bce4fc68f25189f58c59b03dadae0e6d5",
  },
};
const nodeText = `"node": {
    "version": "26.13.0",
    "sha256": {
      "darwin-arm64": "${node.sha256["darwin-arm64"]}",
      "win32-x64": "${node.sha256["win32-x64"]}"
    }
  }`;

function withCli(version: string, cli: string) {
  const { root, read } = fixture(version);
  writeFileSync(
    join(root, cliPath),
    `{\n  "cli": ${JSON.stringify(cli)},\n  ${nodeText}\n}\n`,
  );
  return { root, read };
}

test("a release candidate fixes a latest CLI to an exact version", () => {
  const { root, read } = withCli("0.1.0", "latest");
  const specs: string[] = [];
  prepareRelease(root, "minor", "rc", {
    npmView: (spec) => {
      specs.push(spec);
      return "4.33.1";
    },
  });
  expect(specs).toEqual(["copilotkit@latest"]);
  expect(JSON.parse(read(cliPath))).toEqual({ cli: "4.33.1", node });
  // Only the cli value changes: the pinned Node stays byte for byte.
  expect(read(cliPath)).toBe(`{\n  "cli": "4.33.1",\n  ${nodeText}\n}\n`);
});

test("a release candidate with a fixed CLI leaves the file alone", () => {
  const { root, read } = withCli("0.1.0", "4.34.0-rc.1");
  const before = read(cliPath);
  prepareRelease(root, "minor", "rc", {
    npmView: () => {
      throw new Error("npmView must not be called");
    },
  });
  expect(read(cliPath)).toBe(before);
});

test("a release candidate fixes any dist-tag CLI to an exact version", () => {
  const { root, read } = withCli("0.1.0", "next");
  const specs: string[] = [];
  prepareRelease(root, "minor", "rc", {
    npmView: (spec) => {
      specs.push(spec);
      return "4.34.0-rc.2";
    },
  });
  expect(specs).toEqual(["copilotkit@next"]);
  expect(read(cliPath)).toBe(`{\n  "cli": "4.34.0-rc.2",\n  ${nodeText}\n}\n`);
});

test.each([
  "https://pkg.pr.new/CopilotKit/Intelligence/copilotkit-pr@4dd2119",
  "file:copilotkit-cli.tgz",
])("a release candidate leaves the CLI %s alone", (cli) => {
  const { root, read } = withCli("0.1.0", cli);
  const before = read(cliPath);
  prepareRelease(root, "minor", "rc", {
    npmView: () => {
      throw new Error("npmView must not be called");
    },
  });
  expect(read(cliPath)).toBe(before);
});

test("a stable release never touches a latest CLI", () => {
  const { root, read } = withCli("0.1.0", "latest");
  const before = read(cliPath);
  prepareRelease(root, "patch", "stable", {
    npmView: () => {
      throw new Error("npmView must not be called");
    },
  });
  expect(read(cliPath)).toBe(before);
});

function runCli(unreleased?: string) {
  const { root } = fixture("0.2.0", unreleased);
  const output = join(root, "github-output.txt");
  const summary = join(root, "step-summary.md");
  const temp = join(root, "runner-temp");
  mkdirSync(temp);
  const code = main(
    ["patch", "stable"],
    root,
    { GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: summary, RUNNER_TEMP: temp },
    { collect: nothing },
  );
  return { code, output, summary, temp };
}

test("the CLI entry writes version and base to GITHUB_OUTPUT, and the notes to a file", () => {
  const { code, output, summary, temp } = runCli();
  expect(code).toBe(0);
  const file = join(temp, "release-notes.md");
  expect(readFileSync(output, "utf8")).toBe(
    `version=0.2.1\nbase=release/0.2\nnotes_file=${file}\n`,
  );
  expect(readFileSync(file, "utf8")).toBe(LEGACY_NOTES);
  expect(readFileSync(summary, "utf8")).toContain("Notes since v0.1.0:");
});

test("the notes file holds the whole section, past what one env var can carry", () => {
  const line = "- A long note.\n";
  const { code, temp } = runCli(`**Changes.**\n\n${line.repeat(20000)}`);
  expect(code).toBe(0);
  const notes = readFileSync(join(temp, "release-notes.md"), "utf8");
  expect(notes.length).toBeGreaterThan(200_000);
  expect(notes).toBe(`**Changes.**\n\n${line.repeat(20000).trim()}`);
});

test("the CLI entry fails, saying why, on bad arguments", () => {
  const { root } = fixture("0.2.0");
  expect(main(["sideways", "stable"], root, {}, { collect: nothing })).toBe(1);
});

const policy = (version: string) =>
  `{\n  "$schema": "./shared/release-policy.schema.json",\n  "version": "${version}",\n  "upgrade": { "fromVersions": ["v0.2.0"] }\n}\n`;

test("a candidate carries the policy written for its release", () => {
  const { root, read } = fixture("0.2.0");
  writeFileSync(join(root, "release-policy.json"), policy("v0.3.0"));
  const prepared = prepareRelease(root, "minor", "rc");
  expect(prepared.version).toBe("0.3.0-rc.1");
  expect(read("release-policy.json")).toBe(policy("v0.3.0-rc.1"));
});

test("the final takes over its candidate's policy", () => {
  const { root, read } = fixture("0.3.0-rc.2");
  writeFileSync(join(root, "release-policy.json"), policy("v0.3.0-rc.2"));
  prepareRelease(root, "minor", "final");
  expect(read("release-policy.json")).toBe(policy("v0.3.0"));
});

test("a policy written for another release is left for a person to rewrite", () => {
  const { root, read } = fixture("0.2.0");
  writeFileSync(join(root, "release-policy.json"), policy("v0.2.0"));
  prepareRelease(root, "minor", "rc");
  expect(read("release-policy.json")).toBe(policy("v0.2.0"));
});
