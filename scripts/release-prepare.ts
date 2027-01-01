import {
  appendFileSync,
  existsSync,
  mkdtempSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import {
  deprecationsIn,
  missingFromChangelog,
} from "../shared/api-deprecations";
import {
  type Collected,
  collectNotes,
  liveCollectDeps,
} from "./release-collect-notes";
import { combineNotes, parseGroups, renderGroups } from "./release-notes";
import {
  type Bump,
  type Kind,
  nextVersion,
  releaseBranch,
} from "./release-version";

export type Prepared = {
  version: string;
  base: string;
  notes: string;
  collected: Collected;
};

// The lines of a "## " section, from the line after its heading to the next
// "## " heading.
function sectionBody(changelog: string, heading: string): string {
  const lines = changelog.split("\n");
  const body: string[] = [];
  let found = false;
  for (const line of lines) {
    if (line === heading) {
      found = true;
      continue;
    }
    if (line.startsWith("## ")) found = false;
    if (found) body.push(line);
  }
  return body.join("\n").trim();
}

/**
 * CHANGELOG.md with what sits under `## Unreleased` replaced by `replacement`, which is a section
 * body or a whole `## X.Y.Z` section of its own, and the sections after it kept as they are.
 */
function replaceUnreleased(changelog: string, replacement: string): string {
  const lines = changelog.split("\n");
  const start = lines.indexOf("## Unreleased");
  let end = lines.findIndex(
    (line, index) => index > start && line.startsWith("## "),
  );
  if (end === -1) end = lines.length;
  const before = lines.slice(0, start + 1).join("\n");
  const after = lines.slice(end).join("\n");
  return after === ""
    ? `${before}\n\n${replacement}\n`
    : `${before}\n\n${replacement}\n\n${after}`;
}

export type PrepareOptions = {
  npmView?: (spec: string) => string;
  /**
   * The notes of the pull requests this release ships (scripts/release-collect-notes.ts). By default
   * read from this checkout's history and the GitHub API.
   */
  collect?: (version: string) => Collected;
};

/** The repository the release's pull requests are read from. */
const repositoryOf = (env: NodeJS.ProcessEnv) =>
  env.GITHUB_REPOSITORY || "CopilotKit/OpenBot";

function describePull(pull: Collected["notes"][number]["pull"]): string {
  return `#${pull.number} ${pull.title} (${pull.html_url})`;
}

// Asks npm for the version a spec resolves to.
function npmViewVersion(spec: string): string {
  const view = Bun.spawnSync(["npm", "view", spec, "version"]);
  if (view.exitCode !== 0) {
    throw new Error(`npm view ${spec} failed: ${view.stderr.toString()}`);
  }
  return view.stdout.toString().trim();
}

// Writes the version, the Cargo files, the OpenBot image tag and the
// changelog for one release, and says what the release is called, which branch
// it is cut from, and what its notes say.
export function prepareRelease(
  root: string,
  bump: Bump,
  kind: Kind,
  options: PrepareOptions = {},
): Prepared {
  const packagePath = join(root, "package.json");
  const pkg = JSON.parse(readFileSync(packagePath, "utf8"));
  const version = nextVersion(pkg.version, bump, kind);

  // CHANGELOG.md is written by the release and by nothing else, for the person deciding whether to
  // upgrade. Each pull request carries its note in its own description, written by hand under
  // `## Changelog` (scripts/release-notes.ts); this gathers the notes of every pull request the
  // release ships. It never generates notes from commit subjects, because a commit subject is
  // written for the person reading the diff. Whatever still sits under `## Unreleased`, written
  // there before notes moved into descriptions, comes first, so no note is lost on the way.
  const changelogPath = join(root, "CHANGELOG.md");
  const changelog = readFileSync(changelogPath, "utf8");
  if (!/^## Unreleased$/m.test(changelog)) {
    throw new Error("CHANGELOG.md has no '## Unreleased' section.");
  }
  const collect =
    options.collect ??
    ((v: string) =>
      collectNotes(
        v,
        "HEAD",
        repositoryOf(process.env),
        liveCollectDeps(root, repositoryOf(process.env)),
      ));
  const collected = collect(version);

  // What was under Unreleased before this release line began: here, or, once a candidate of this
  // version has written its own notes there, on the commit the first candidate was cut from.
  const before = collected.startedFrom
    ? (collected.startedFrom.changelog ?? "")
    : changelog;
  const legacy = parseGroups(sectionBody(before, "## Unreleased"));
  if (legacy.problems.length > 0) {
    throw new Error(
      `The lines under '## Unreleased' in CHANGELOG.md${collected.startedFrom ? ` before ${collected.startedFrom.tag}` : ""} can't be read:\n${legacy.problems.join("\n")}`,
    );
  }
  if (collected.problems.length > 0) {
    throw new Error(
      [
        `These pull requests ship in ${version} without a release note it can read:`,
        ...collected.problems.map(
          ({ pull, problems }) =>
            `- ${describePull(pull)}: ${problems.join(" ")}`,
        ),
        "Edit each one's description: under '## Changelog', write its note under a bold heading, or 'none'. Then run Create release PR again. A merged pull request's description can still be edited.",
      ].join("\n"),
    );
  }
  const groups = combineNotes([
    legacy.groups,
    ...collected.notes.map((note) => note.groups),
  ]);
  if (groups.length === 0) {
    throw new Error(
      `Nothing to release: no pull request since ${collected.previousTag ?? "the start"} has a release note, and nothing is under '## Unreleased'. A release nobody can describe is not a release.`,
    );
  }
  const notes = renderGroups(groups);

  // Unreleased becomes the version, and stays as an empty heading above it. A candidate or beta is
  // not the release itself: its notes go under Unreleased, where publishing a prerelease reads
  // them, and the final writes them again, with whatever shipped since, under its own heading.
  const promotes = kind === "stable" || kind === "final";
  const written = replaceUnreleased(
    changelog,
    promotes ? `## ${version}\n\n${notes}` : notes,
  );

  // A deprecation reaches the people it affects through the changelog, which the Deprecation and
  // Sunset headers link to. No release ships one the changelog doesn't list with its sunset.
  const specPath = join(root, "api/openapi.yaml");
  if (existsSync(specPath)) {
    const missing = missingFromChangelog(
      deprecationsIn(Bun.YAML.parse(readFileSync(specPath, "utf8"))),
      written,
    );
    if (missing.length > 0) {
      throw new Error(
        [
          `CHANGELOG.md for ${version} would not list these deprecations with their sunset:`,
          ...missing.map(
            (element) => `- \`${element.key}\`: Sunset ${element.sunset}`,
          ),
          "Add each, in backticks with its sunset, to the note of the pull request that deprecated it, under **Before upgrading.**, then run Create release PR again.",
        ].join("\n"),
      );
    }
  }

  pkg.version = version;
  writeFileSync(packagePath, `${JSON.stringify(pkg, null, 2)}\n`);

  const sync = Bun.spawnSync(
    [
      process.execPath,
      join(root, "desktop/scripts/desktop-version.ts"),
      "sync",
    ],
    { cwd: root },
  );
  if (sync.exitCode !== 0) {
    throw new Error(`desktop-version sync failed: ${sync.stderr.toString()}`);
  }

  carryReleasePolicy(root, version);
  pinReleaseImages(root, version);

  // The final release must bundle the CLI its candidate bundled. A candidate or beta whose
  // CLI names an npm dist-tag ("latest", "next", "alpha") would let the final pick up a newer
  // one, so they fix the tag to the exact version now. An exact version, a pkg.pr.new URL
  // (cli-bundle.ts builds only the form that names a commit) and a file with its SHA-256 already
  // cannot move. Stable and final never touch the file.
  if (kind === "rc" || kind === "beta") {
    const cliPath = join(root, "desktop/intelligence-cli.json");
    if (existsSync(cliPath)) {
      const cliConfig = JSON.parse(readFileSync(cliPath, "utf8"));
      const current = cliConfig.cli;
      const immutable =
        typeof current !== "string" ||
        exactVersion.test(current) ||
        current.startsWith("https://pkg.pr.new/") ||
        current.startsWith("file:");
      if (!immutable) {
        const view = options.npmView ?? npmViewVersion;
        const cli = view(`copilotkit@${current}`);
        if (!exactVersion.test(cli)) {
          throw new Error(`copilotkit@${current} is not a version: '${cli}'.`);
        }
        // Only the `cli` string is replaced in the text, so the rest of the file, the pinned Node
        // version and its hashes, stays byte for byte as it was reviewed.
        const text = readFileSync(cliPath, "utf8");
        const updated = text.replace(
          /("cli"\s*:\s*)"(?:[^"\\]|\\.)*"/,
          (_, key: string) => key + JSON.stringify(cli),
        );
        const expected = JSON.stringify({ ...cliConfig, cli });
        if (JSON.stringify(JSON.parse(updated)) !== expected) {
          throw new Error(`Could not rewrite the cli field of ${cliPath}.`);
        }
        writeFileSync(cliPath, updated);
      }
    }
  }

  writeFileSync(changelogPath, written);

  return {
    version,
    // Every release PR goes into its own release branch, a stable release's too: nothing is ever
    // released from main (docs/releasing.md, "Release branches").
    base: releaseBranch(version),
    notes,
    collected,
  };
}

// release-policy.json is written by a person for one release: the versions it upgrades from, its
// database transition, downtime and recovery. Publish refuses a policy that does not name the
// version being released. The candidates, betas and final of one release share that policy, so
// within one release (v0.3.0, v0.3.0-rc.1, v0.3.0-rc.2, ...) only its `version` moves, and only
// that field is rewritten in the text. A policy written for another release is left as it is, so
// publishing still asks for this release's own.
export function carryReleasePolicy(root: string, version: string): boolean {
  const policyPath = join(root, "release-policy.json");
  if (!existsSync(policyPath)) return false;
  const text = readFileSync(policyPath, "utf8");
  const policy = JSON.parse(text);
  const current = policy.version;
  const next = `v${version}`;
  const release = (v: string) => v.replace(/^v/, "").split(/[-+]/)[0];
  if (typeof current !== "string" || current === next) return false;
  if (release(current) !== release(next)) return false;
  const updated = text.replace(
    /("version"\s*:\s*)"(?:[^"\\]|\\.)*"/,
    (_, key: string) => key + JSON.stringify(next),
  );
  if (
    JSON.stringify(JSON.parse(updated)) !==
    JSON.stringify({ ...policy, version: next })
  ) {
    throw new Error(`Could not rewrite the version field of ${policyPath}.`);
  }
  writeFileSync(policyPath, updated);
  return true;
}

// A checkout of a release runs the OpenBot server, computer and supervisor images of that release,
// so the release PR pins backend-images.env to its version: `v0.3.1`, `v0.4.0-rc.1`. main pins
// `main`, the images built from main, and after a stable release the publish workflow opens the PR
// that puts main's line back. Only the tag line is rewritten, so the rest of the file stays as it
// was reviewed.
export function pinReleaseImages(root: string, version: string): void {
  const path = join(root, "backend-images.env");
  const text = readFileSync(path, "utf8");
  const lines = text.match(/^OPENBOT_BACKEND_TAG=.*$/gm) ?? [];
  if (lines.length !== 1) {
    throw new Error(
      `${path} must set OPENBOT_BACKEND_TAG on exactly one line, not ${lines.length}.`,
    );
  }
  writeFileSync(
    path,
    text.replace(
      /^OPENBOT_BACKEND_TAG=.*$/m,
      `OPENBOT_BACKEND_TAG=v${version}`,
    ),
  );
}

const exactVersion = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/;

const bumps: Bump[] = ["patch", "minor", "major"];
const kinds: Kind[] = ["stable", "rc", "beta", "final"];

/** Which pull requests the notes came from, for the run's log and step summary. */
function sources(collected: Collected): string {
  const list = (pulls: { number: number }[]) =>
    pulls.length > 0
      ? pulls.map((pull) => `#${pull.number}`).join(", ")
      : "none";
  return [
    `Notes since ${collected.previousTag ?? "the start"}:`,
    `- with a note: ${list(collected.notes.map((note) => note.pull))}`,
    `- no note needed: ${list(collected.none)}`,
    `- the release's own: ${list(collected.skipped)}`,
    `- merged before notes moved into descriptions: ${list(collected.before)}`,
    ...(collected.withoutPull.length > 0
      ? [`- commits with no pull request: ${collected.withoutPull.join(", ")}`]
      : []),
  ].join("\n");
}

// Runs from the release workflow: `bun scripts/release-prepare.ts <bump> <kind>`.
// The result goes to $GITHUB_OUTPUT so later steps can read it, or to stdout when
// run by hand. The notes go to a file and only its path is an output: a step that took them
// through an environment variable would fail once they pass 128 KB, the most Linux allows for
// one string. Returns the exit code.
export function main(
  args: string[],
  root: string,
  env: NodeJS.ProcessEnv,
  options: PrepareOptions = {},
): number {
  const [bump, kind] = args;
  if (!bumps.includes(bump as Bump) || !kinds.includes(kind as Kind)) {
    console.error(
      `Usage: bun scripts/release-prepare.ts <${bumps.join("|")}> <${kinds.join("|")}>`,
    );
    return 1;
  }
  try {
    const { version, base, notes, collected } = prepareRelease(
      root,
      bump as Bump,
      kind as Kind,
      options,
    );
    const notesFile = join(
      env.RUNNER_TEMP || mkdtempSync(join(tmpdir(), "release-")),
      "release-notes.md",
    );
    writeFileSync(notesFile, notes);
    const text = `version=${version}\nbase=${base}\nnotes_file=${notesFile}\n`;
    if (env.GITHUB_OUTPUT) {
      appendFileSync(env.GITHUB_OUTPUT, text);
    } else {
      process.stdout.write(text);
    }
    const summary = sources(collected);
    console.error(summary);
    if (env.GITHUB_STEP_SUMMARY) {
      appendFileSync(env.GITHUB_STEP_SUMMARY, `${summary}\n`);
    }
    return 0;
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    return 1;
  }
}

if (import.meta.main) {
  process.exit(
    main(process.argv.slice(2), resolve(import.meta.dir, ".."), process.env),
  );
}
