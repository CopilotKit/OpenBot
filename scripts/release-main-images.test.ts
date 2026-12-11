/**
 * scripts/release-main-images.sh: what the post-release PR writes into backend-images.env.
 *
 * After 1.2.4's own post-release PR went unmerged, the job copied the line from the commit each
 * release merged onto, which still said v1.2.4, so 1.2.5 and 1.2.6 put main back on v1.2.4's images.
 * The line is now always `main`, from the release's own copy, with the rest of the file kept.
 */
import { expect, test, setDefaultTimeout } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (75 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const root = join(import.meta.dir, "..");
const script = join(root, "scripts/release-main-images.sh");

function run(input: string): { code: number; out: string; err: string } {
  const result = Bun.spawnSync(["bash", script], {
    stdin: new TextEncoder().encode(input),
  });
  return {
    code: result.exitCode,
    out: result.stdout.toString(),
    err: result.stderr.toString(),
  };
}

/** backend-images.env as this tree has it, with its tag line set to `tag`. */
function withTag(tag: string): string {
  const text = readFileSync(join(root, "backend-images.env"), "utf8");
  return text.replace(
    /^OPENBOT_BACKEND_TAG=.*$/m,
    `OPENBOT_BACKEND_TAG=${tag}`,
  );
}

test("a release's copy goes back to main, and only its tag line changes", () => {
  const release = withTag("v1.2.6");
  const { code, out } = run(release);
  expect(code).toBe(0);
  expect(out).toBe(withTag("main"));
  expect(
    out.split("\n").filter((l) => l.startsWith("OPENBOT_BACKEND_TAG=")),
  ).toEqual(["OPENBOT_BACKEND_TAG=main"]);
  // Every comment line the file carries is kept as it was.
  const comments = (text: string) =>
    text.split("\n").filter((l) => l.startsWith("#"));
  expect(comments(out)).toEqual(comments(release));
});

test("it writes main whatever version the line held, never an older release's", () => {
  for (const tag of [
    "v1.2.4",
    "v1.2.5",
    "v1.2.6",
    "v1.3.0-rc.1",
    "sha-0590f626",
  ]) {
    expect(run(withTag(tag)).out).toBe(withTag("main"));
  }
});

test("a copy already on main is left exactly as it is", () => {
  const main = withTag("main");
  expect(run(main)).toEqual({ code: 0, out: main, err: "" });
});

test("a file without exactly one tag line is refused, and nothing is written", () => {
  const twice = "OPENBOT_BACKEND_TAG=v1.2.6\nOPENBOT_BACKEND_TAG=main\n";
  const none = "# The OpenBot images.\n";
  for (const input of [twice, none]) {
    const { code, out, err } = run(input);
    expect(code).toBe(1);
    expect(out).toBe("");
    expect(err).toContain("exactly one line");
  }
});
