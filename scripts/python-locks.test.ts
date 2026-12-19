import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * EVERY PYTHON PACKAGE A BOT RUNS IS ONE WE CHOSE. On 2026-12-04 at 17:20 UTC opentelemetry-api
 * 1.46.0 came out. FastAPI 0.165's built-in telemetry calls its logs API the old way, so from that
 * minute every request to a Python Bot answered 500 ("get_logger() takes 1 positional argument but
 * 3 ... were given"): every image and CI run that resolved the Bots' requirements afresh broke, with
 * no line of ours changed. The same had happened with litellm 1.106.0, google-genai 3.0.0 and
 * anthropic 2.0.0, each held back by hand after it broke something.
 *
 * So each Python Bot's image and CI install only its compiled lock (scripts/python-locks.sh), every
 * package at one version with its hashes, with `pip install --require-hashes --no-deps`. These tests
 * fail when something installs outside a lock, or when a lock has drifted from what the Bot asks for.
 */

const ROOT = join(import.meta.dir, "..");

/** Python Bots: a folder `agent-*` whose image is built from a Python base. */
const pythonBots = readdirSync(ROOT)
  .filter((name) => name.startsWith("agent-"))
  .filter((name) => {
    const dockerfile = join(ROOT, name, "Dockerfile");
    return (
      existsSync(dockerfile) &&
      /^FROM\s+python:/m.test(readFileSync(dockerfile, "utf8"))
    );
  })
  .sort();

const normalize = (name: string) => name.toLowerCase().replace(/[-_.]+/g, "-");

type Locked = { name: string; version: string; hashes: number; line: string };

/** A compiled lock's entries, continuation lines joined, comments dropped. */
function readLock(path: string): Locked[] {
  const entries: Locked[] = [];
  const logical = readFileSync(path, "utf8")
    .replace(/\\\n/g, " ")
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, "").trim())
    .filter(Boolean);
  for (const line of logical) {
    const match = /^([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*==\s*([^\s;]+)/.exec(
      line,
    );
    entries.push({
      name: normalize(match?.[1] ?? line),
      version: match?.[2] ?? "",
      hashes: (line.match(/--hash=sha256:[0-9a-f]{64}/g) ?? []).length,
      line,
    });
  }
  return entries;
}

/** What a `.in` file asks for: each package's name and, when it pins one, its exact version. */
function readInput(path: string): { name: string; pinned?: string }[] {
  return readFileSync(path, "utf8")
    .split("\n")
    .map((line) => line.replace(/(^|\s)#.*$/, "").trim())
    .filter((line) => line && !line.startsWith("-"))
    .map((line) => {
      const match =
        /^([A-Za-z0-9_.-]+)(?:\[[^\]]*\])?\s*(?:==\s*([^\s;,]+)\s*$)?/.exec(
          line,
        );
      return { name: normalize(match?.[1] ?? line), pinned: match?.[2] };
    });
}

test("there are Python Bots to check", () => {
  expect(pythonBots).toContain("agent-langgraph-agui");
  expect(pythonBots.length).toBeGreaterThan(10);
});

test("every Python Bot's lock pins each package to one version, with its hashes", () => {
  for (const bot of pythonBots) {
    for (const file of ["requirements.txt", "requirements-test.txt"]) {
      const path = join(ROOT, bot, file);
      if (file === "requirements.txt")
        expect(existsSync(path), `${bot}/${file}`).toBe(true);
      if (!existsSync(path)) continue;
      const entries = readLock(path);
      expect(entries.length, `${bot}/${file}`).toBeGreaterThan(0);
      for (const entry of entries) {
        expect(entry.version, `${bot}/${file}: ${entry.line}`).not.toBe("");
        expect(entry.hashes, `${bot}/${file}: ${entry.line}`).toBeGreaterThan(
          0,
        );
      }
    }
  }
});

test("every package a Python Bot asks for is in its lock, at the version it pins", () => {
  for (const bot of pythonBots) {
    expect(existsSync(join(ROOT, bot, "requirements.in")), bot).toBe(true);
    const lock = readLock(join(ROOT, bot, "requirements.txt"));
    const testLock = existsSync(join(ROOT, bot, "requirements-test.txt"))
      ? readLock(join(ROOT, bot, "requirements-test.txt"))
      : [];
    const pairs: [string, Locked[]][] = [["requirements.in", lock]];
    if (existsSync(join(ROOT, bot, "requirements-test.in")))
      pairs.push(["requirements-test.in", [...lock, ...testLock]]);
    for (const [input, locked] of pairs) {
      for (const wanted of readInput(join(ROOT, bot, input))) {
        const versions = locked
          .filter((entry) => entry.name === wanted.name)
          .map((entry) => entry.version);
        // Compile the lock again (scripts/python-locks.sh) after changing what the Bot asks for.
        expect(
          versions.length,
          `${bot}/${input}: ${wanted.name}`,
        ).toBeGreaterThan(0);
        if (wanted.pinned)
          expect(versions, `${bot}/${input}: ${wanted.name}`).toContain(
            wanted.pinned,
          );
      }
    }
  }
});

test("every pip install in an image or a workflow installs a hashed lock and nothing else", () => {
  const files = [
    ...pythonBots.map((bot) => join(bot, "Dockerfile")),
    ...readdirSync(join(ROOT, ".github/workflows"))
      .filter((name) => /\.ya?ml$/.test(name))
      .map((name) => join(".github/workflows", name)),
  ];
  let installs = 0;
  for (const file of files) {
    const lines = readFileSync(join(ROOT, file), "utf8").split("\n");
    lines.forEach((line, index) => {
      if (line.trim().startsWith("#") || !/\bpip3? install\b/.test(line))
        return;
      installs++;
      const where = `${file}:${index + 1}: ${line.trim()}`;
      expect(line, where).toContain("--require-hashes");
      expect(line, where).toContain("--no-deps");
    });
  }
  // The thirteen images and the harness tests' install, at least: a pattern that matched nothing
  // would pass anything.
  expect(installs).toBeGreaterThan(pythonBots.length);
});

test("every Python example has a uv.lock beside its pyproject.toml", () => {
  const examples = readdirSync(join(ROOT, "examples")).filter((name) =>
    existsSync(join(ROOT, "examples", name, "pyproject.toml")),
  );
  expect(examples).toContain("pydantic-ai-bot");
  for (const example of examples)
    expect(
      existsSync(join(ROOT, "examples", example, "uv.lock")),
      example,
    ).toBe(true);
});
