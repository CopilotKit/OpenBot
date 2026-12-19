/**
 * Finds a CI script that stops what it started by a process group made with job control
 * (tests/no-job-control-kills.test.ts holds the repository to it, and says why).
 *
 * `set -m` gives a background command a process group of its own only in a shell that has a
 * terminal; a CI step has none. So `set -m`, and a signal to a group (`kill -- -<pid>`,
 * `kill -TERM -$pid`, `pkill -g`), are found in every workflow and composite action and every CI
 * script, Desktop's build scripts included, shell a TypeScript test writes included. A comment
 * naming them is not a use. What a script does instead: find the process's tree by parent and stop
 * that (TERM, then KILL after a grace, and a bounded wait that reports what is left).
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const SCANNED =
  /^(\.github\/.+\.(ya?ml|sh|ts)|scripts\/.+\.(sh|ts)|desktop\/scripts\/.+\.(sh|ts))$/;

/** This module, which names the shapes it looks for. */
const SELF = "scripts/job-control-kills.ts";

/** A line that is a comment in shell, YAML or TypeScript. */
const COMMENT = /^\s*(#|\/\/|\*|\/\*)/;

const SHAPES: [RegExp, string][] = [
  [
    /(?<![\w-])set\s+(-[a-zA-Z]*m[a-zA-Z]*|-o\s+monitor)\b/,
    "job control (`set -m`): a CI shell has no terminal, so it makes no process group",
  ],
  [
    // `--` ends kill's options so that a negative pid that follows is not read as one: it is there
    // for a group, whether the pid is written out or put in a name first (`target="-$pid"`).
    /(?<![\w-])kill\s[^\n#]*\s--\s/,
    "a signal to a process group (`kill -- -<pid>`)",
  ],
  [
    /(?<![\w-])kill\s+-[A-Za-z0-9]+\s+["']?-(\$|\d{3,})/,
    "a signal to a process group (`kill -TERM -$pid`)",
  ],
  [
    /\bp(kill|grep)\b[^\n#]*\s-g\s/,
    "a process group picked by `pkill -g` / `pgrep -g`",
  ],
];

export type Use = { file: string; line: number; what: string; text: string };

/** Each use of job control or a process-group signal in a file's text, comments left out. */
export function jobControlKills(file: string, text: string): Use[] {
  const found: Use[] = [];
  const lines = text.split("\n");
  for (const [index, line] of lines.entries()) {
    if (COMMENT.test(line)) continue;
    const shape = SHAPES.find(([pattern]) => pattern.test(line));
    if (shape)
      found.push({ file, line: index + 1, what: shape[1], text: line.trim() });
  }
  return found;
}

/** The files held to it: git's, in .github/, scripts/ and desktop/scripts/. */
export function scannedFiles(root: string): string[] {
  const listed = Bun.spawnSync(["git", "ls-files"], {
    cwd: root,
    stdout: "pipe",
  });
  return listed.stdout
    .toString()
    .split("\n")
    .filter((file) => SCANNED.test(file) && file !== SELF);
}

/** Every use in a repository. */
export function scan(root: string): Use[] {
  return scannedFiles(root).flatMap((file) =>
    jobControlKills(file, readFileSync(join(root, file), "utf8")),
  );
}
