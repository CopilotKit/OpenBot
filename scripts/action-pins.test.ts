/**
 * Every action pinned to a commit names, in its comment, the fixed release that commit is.
 *
 * zizmor's online `ref-version-mismatch` audit looks the comment up as a ref and fails the run when
 * it no longer points at the pinned commit. A comment naming a ref that moves (`# v1`, `# v4.2`,
 * `# master`, `# main`, `# stable`) matches on the day it is written and fails CI for every pull
 * request the day upstream moves it: `dtolnay/rust-toolchain@… # v1` did exactly that on
 * 2026-12-10, when the Rust release moved `v1`. A full release (`# v7.0.1`, `# 9.0.2`) never moves,
 * so this holds every pin to one, and the next pin that names a moving ref goes red here, before
 * zizmor fails every pull request. An action with no fixed release to name is replaced by the tool
 * the runner already has, as zizmor's `superfluous-actions` audit advises (Rust: rustup).
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");

/** A fixed release: major, minor and patch, with an optional pre-release or build suffix. */
const FIXED_RELEASE = /^v?\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/;

/** The comment's ref, with the `tag=`, `version:` and `ver=` prefixes zizmor also reads. */
function commentRef(comment: string): string {
  return comment
    .replace(/^#\s*/, "")
    .replace(/^(?:tag|version|ver)\s*[:=]\s*/, "")
    .trim();
}

function namesFixedRelease(comment: string): boolean {
  return FIXED_RELEASE.test(commentRef(comment));
}

function files(): string[] {
  const workflows = join(root, ".github/workflows");
  const actions = join(root, ".github/actions");
  const found = readdirSync(workflows)
    .filter((file) => /\.ya?ml$/.test(file))
    .map((file) => join(workflows, file));
  if (existsSync(actions))
    for (const action of readdirSync(actions))
      for (const name of ["action.yml", "action.yaml"]) {
        const path = join(actions, action, name);
        if (existsSync(path)) found.push(path);
      }
  return found.sort();
}

type Pin = { where: string; action: string; comment: string };

function pins(): Pin[] {
  const found: Pin[] = [];
  for (const path of files()) {
    readFileSync(path, "utf8")
      .split("\n")
      .forEach((line, index) => {
        const match = line.match(
          /^\s*(?:-\s+)?uses:\s*["']?([^@\s"']+)@([0-9a-f]{40})["']?\s*(#.*)?$/,
        );
        if (!match) return;
        found.push({
          where: `${relative(root, path)}:${index + 1}`,
          action: match[1] as string,
          comment: (match[3] ?? "").trim(),
        });
      });
  }
  return found;
}

describe("action pins", () => {
  test("the rule rejects refs that move and accepts fixed releases", () => {
    for (const moving of [
      "# v1",
      "# v4",
      "# 2",
      "# v4.2",
      "# master",
      "# main",
      "# stable",
      "# nightly",
      "# latest",
      "# tag=v1",
      "# ratchet:actions/checkout@v4",
      "",
    ])
      expect({ comment: moving, fixed: namesFixedRelease(moving) }).toEqual({
        comment: moving,
        fixed: false,
      });
    for (const fixed of [
      "# v7.0.1",
      "# 9.0.2",
      "# v0.9.2",
      "# tag=v2.8.0",
      "# version: 1.2.3",
      "# v1.2.3-rc.1",
    ])
      expect({ comment: fixed, fixed: namesFixedRelease(fixed) }).toEqual({
        comment: fixed,
        fixed: true,
      });
  });

  test("every commit pin names the fixed release it is", () => {
    const all = pins();
    // The scan reads the files it should: the repository pins dozens of actions.
    expect(all.length).toBeGreaterThan(50);
    const moving = all
      .filter((pin) => !namesFixedRelease(pin.comment))
      .map(
        (pin) => `${pin.where} ${pin.action} ${pin.comment || "(no comment)"}`,
      );
    expect(moving).toEqual([]);
  });
});
