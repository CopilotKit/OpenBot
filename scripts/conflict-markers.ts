/**
 * No tracked file carries a merge's conflict markers.
 *
 * A merge that commits its conflict markers into a file nothing parses (a recorded model answer, a
 * Markdown page, a file a formatter leaves out) breaks nothing at once: the file is read later, or
 * skipped with a warning, and the failure shows up far from its cause. Git's markers for a rename
 * conflict are eight characters wide, so a check for exactly seven misses them.
 *
 * The same check as pre-commit's `check-merge-conflict` (github.com/pre-commit/pre-commit-hooks): a
 * line that starts with a run of seven or more `<` or `>` and a space. `=======` alone is left out,
 * since a Markdown heading's underline looks the same. Run in `bun run lint`, over every tracked file
 * that is text.
 *
 * Usage: bun scripts/conflict-markers.ts  (prints each finding, exits 1 if any)
 */
import path from "node:path";

const ROOT = path.resolve(import.meta.dir, "..");

/** A line a merge left: `<<<<<<< ours`, `>>>>>>> theirs`, at any marker width from git's seven. */
const MARKER = /^(<{7,}|>{7,}) /;

/** The 1-based line numbers of `text` that are conflict markers. */
export function conflictMarkerLines(text: string): number[] {
  const lines: number[] = [];
  text.split("\n").forEach((line, index) => {
    if (MARKER.test(line)) lines.push(index + 1);
  });
  return lines;
}

/** Every tracked text file under `root` with a conflict marker, as `file:line`. */
export async function conflictMarkersIn(
  root: string = ROOT,
): Promise<string[]> {
  const listed = Bun.spawnSync(["git", "-C", root, "ls-files", "-z"], {
    stdout: "pipe",
    stderr: "pipe",
  });
  if (listed.exitCode !== 0)
    throw new Error(`git ls-files failed: ${listed.stderr.toString()}`);
  const files = listed.stdout.toString().split("\0").filter(Boolean);
  const found: string[] = [];
  for (const file of files) {
    const handle = Bun.file(path.join(root, file));
    // A submodule, or a file deleted but not yet staged.
    if (!(await handle.exists())) continue;
    const bytes = new Uint8Array(await handle.arrayBuffer());
    // Binary (a NUL byte in its first 8 KB, as git decides): never a merge's text.
    if (bytes.subarray(0, 8192).includes(0)) continue;
    const text = new TextDecoder().decode(bytes);
    if (!text.includes("<<<<<<<") && !text.includes(">>>>>>>")) continue;
    for (const line of conflictMarkerLines(text)) found.push(`${file}:${line}`);
  }
  return found;
}

if (import.meta.main) {
  const found = await conflictMarkersIn();
  if (found.length > 0) {
    console.error(
      `A merge's conflict markers are committed in ${found.length} place(s). Resolve them (for a recording, take one side whole: git checkout <branch> -- <file>):`,
    );
    for (const each of found) console.error(`  ${each}`);
    process.exit(1);
  }
}
