// No shell script that runs under `pipefail` pipes into `grep -q`.
//
// `grep -q` exits at its first match and closes the pipe. A writer that still has output to give
// (Compose's `ps --quiet` writes one line per container, curl a body in chunks, `security` a list of
// certificates) then dies of SIGPIPE or fails its write, and `pipefail` makes the whole test false:
// a match reads as no match, at random, more often on a loaded machine. That left a stack's database
// running after stop.sh said "compose services: not running" (the two-stack test, in CI's guards).
// Plain `grep ... >/dev/null` reads to the end, so the writer finishes and only grep's answer counts.
import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");

// A pipe (not `||`) into grep with -q, --quiet or --silent among its flags.
const pipedQuietGrep =
  /(?<!\|)\|(?!\|)\s*grep\s+(?:-[A-Za-z]*\s+)*(?:-[A-Za-z]*q[A-Za-z]*|--quiet|--silent)\b/;

// Each logical line: a line ending in `\` joined to the next, comments dropped.
function logicalLines(text: string): { line: number; code: string }[] {
  const out: { line: number; code: string }[] = [];
  const lines = text.split("\n");
  for (let i = 0; i < lines.length; i++) {
    const start = i;
    let code = lines[i];
    while (code.endsWith("\\") && i + 1 < lines.length) {
      i++;
      code = `${code.slice(0, -1)} ${lines[i]}`;
    }
    if (!code.trimStart().startsWith("#")) out.push({ line: start + 1, code });
  }
  return out;
}

test("the rule catches the pipelines it is for, and leaves the safe forms alone", () => {
  const caught = [
    "if docker compose ps --quiet 2>/dev/null | grep -q .; then",
    "curl -fsS x \\\n  | grep -qi '<title>'",
    'platforms | grep -qxF "$p"',
    "foo | grep -E -q bar",
    "foo | grep --quiet bar",
  ];
  const safe = [
    'if [ -n "$(docker compose ps --quiet)" ]; then',
    "curl -fsS x | grep -i '<title>' >/dev/null",
    'grep -q x <<<"$details"',
    "grep -q x file",
    "true || grep -q x file",
  ];
  for (const c of caught) {
    expect(
      logicalLines(c).some((l) => pipedQuietGrep.test(l.code)),
      c,
    ).toBe(true);
  }
  for (const s of safe) {
    expect(
      logicalLines(s).some((l) => pipedQuietGrep.test(l.code)),
      s,
    ).toBe(false);
  }
});

test("no script or workflow under pipefail pipes into grep -q", async () => {
  const listed = Bun.spawnSync(
    [
      "git",
      "ls-files",
      "--",
      "*.sh",
      "scripts/fixtures/**",
      ".github/**/*.yml",
      ".github/**/*.yaml",
    ],
    { cwd: root },
  );
  const files = listed.stdout.toString().split("\n").filter(Boolean);
  expect(files.length).toBeGreaterThan(0);
  const found: string[] = [];
  for (const file of files) {
    const text = await Bun.file(join(root, file)).text();
    // Every workflow's bash steps run as `bash -eo pipefail` (each names `shell: bash`;
    // scripts/shell-parse.test.ts), so a workflow always counts.
    const workflow = file.startsWith(".github/");
    if (!workflow && !/\bpipefail\b/.test(text)) continue;
    for (const { line, code } of logicalLines(text)) {
      if (pipedQuietGrep.test(code))
        found.push(`${file}:${line}: ${code.trim()}`);
    }
  }
  expect(
    found,
    "pipe into `grep ... >/dev/null` instead, or read the output whole first",
  ).toEqual([]);
});
