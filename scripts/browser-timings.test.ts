import { afterEach, describe, expect, test, setDefaultTimeout } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  browserTimingsFile,
  ENGINES,
  engineRecord,
  JOB_BUDGET_MINUTES,
  LONG_BY_DESIGN,
  ONE_TEST_AT_A_TIME,
  longestShardMinutes,
  MAX_FILE_MINUTES,
  recordMinutes,
} from "./browser-timings";
import { WEBKIT_SHARDS } from "./ci-changes";

// It starts real processes (scripts/test-timeouts.ts): 5x its slowest test (2 ms on a laptop), at least 15 s, not bun's default 5 s.
setDefaultTimeout(15_000);

const ROOT = join(import.meta.dir, "..");

let folder: string | undefined;
afterEach(() => {
  if (folder) rmSync(folder, { recursive: true, force: true });
  folder = undefined;
});

/** A run's artifacts as `gh run download` leaves them: what each shard's `--update-timings` wrote. */
function downloaded(shards: Record<string, Record<string, number>>) {
  folder = mkdtempSync(join(tmpdir(), "browser-timings-test-"));
  for (const [name, files] of Object.entries(shards)) {
    const engine = name.split("-")[2] as string;
    mkdirSync(join(folder, name));
    // Bun's own --update-timings output, as it writes it.
    writeFileSync(
      join(folder, name, `${engine}.json`),
      JSON.stringify({ version: 1, files }, null, 2),
    );
  }
  return folder;
}

describe("refreshing an engine's record from a run", () => {
  test("every shard's own files, merged and sorted", () => {
    const at = downloaded({
      "browser-timings-webkit-1": { "app/tests/b.test.tsx": 2000 },
      "browser-timings-webkit-2": {
        "app/tests/c.test.tsx": 3000,
        "app/tests/a.test.tsx": 1000,
      },
      "browser-timings-webkit-3": { "app/tests/d.test.tsx": 4000 },
      // Another engine's shards are not this record's.
      "browser-timings-chromium-1": { "app/tests/a.test.tsx": 9 },
    });
    expect(JSON.parse(engineRecord(at, "webkit", 3))).toEqual({
      version: 1,
      files: {
        "app/tests/a.test.tsx": 1000,
        "app/tests/b.test.tsx": 2000,
        "app/tests/c.test.tsx": 3000,
        "app/tests/d.test.tsx": 4000,
      },
    });
  });

  test("a run missing a shard refreshes nothing: its files would leave the record", () => {
    const at = downloaded({
      "browser-timings-chromium-1": { "app/tests/a.test.tsx": 1000 },
      "browser-timings-chromium-3": { "app/tests/c.test.tsx": 3000 },
    });
    expect(() => engineRecord(at, "chromium", 3)).toThrow(
      "not one from each of its 3 shards",
    );
  });

  test("a run with as many shards as WEBKIT_SHARDS refreshes by default, and one with fewer is refused", () => {
    const at = downloaded(
      Object.fromEntries(
        Array.from({ length: WEBKIT_SHARDS }, (_, index) => [
          `browser-timings-chromium-${index + 1}`,
          { [`app/tests/${index}.test.tsx`]: 1000 },
        ]),
      ),
    );
    expect(
      Object.keys(JSON.parse(engineRecord(at, "chromium")).files),
    ).toHaveLength(WEBKIT_SHARDS);
    expect(() => engineRecord(at, "chromium", WEBKIT_SHARDS + 1)).toThrow(
      `not one from each of its ${WEBKIT_SHARDS + 1} shards`,
    );
  });
});

/** A GitHub Actions expression as ci.yml writes it, `${{ inner }}`. */
const expression = (inner: string) => `${"$"}{{ ${inner} }}`;

describe("ci.yml's cross-browser shards", () => {
  type Step = { run?: string; uses?: string; with?: Record<string, unknown> };
  const job = (
    Bun.YAML.parse(
      readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
    ) as {
      jobs: Record<string, { env?: Record<string, string>; steps?: Step[] }>;
    }
  ).jobs["app-browser-webkit"];

  test("are cut by their engine's record, and each writes and keeps its own", () => {
    // Without the record, `--shard` deals the sorted list out in turn, and the slow files pile up
    // on one runner: on 4 December one WebKit shard took 15.6 minutes and another 9.4.
    const list = job?.steps?.find((step) => step.run?.includes("files=("));
    expect(list?.run).toContain(
      '--shard="$TEST_SHARD" --timings="scripts/browser-timings/$BROWSER_ENGINE.json" --update-timings',
    );
    expect(job?.env?.BROWSER_ENGINE).toBe(
      expression("matrix.engine == 'WebKit' && 'webkit' || 'chromium'"),
    );
    const upload = job?.steps?.find((step) =>
      step.uses?.startsWith("actions/upload-artifact@"),
    );
    expect(upload?.with?.name).toBe(
      `browser-timings-${expression("env.BROWSER_ENGINE")}-${expression("matrix.shard")}`,
    );
    expect(upload?.with?.path).toBe(
      `scripts/browser-timings/${expression("env.BROWSER_ENGINE")}.json`,
    );
  });

  // The list as the job runs it, one file per line between `files=(` and `)`.
  const list = (() => {
    const run =
      job?.steps?.find((step) => step.run?.includes("files=("))?.run ?? "";
    const body = /files=\(\n([\s\S]*?)\n\s*\)/.exec(run)?.[1] ?? "";
    return body
      .split("\n")
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
  })();

  test("the matrix runs shard 1 to WEBKIT_SHARDS of WEBKIT_SHARDS in each engine, so every file runs exactly once", () => {
    // `bun test --shard=i/n` with one record splits the list into n runs that hold every file once,
    // when every i from 1 to n runs and all of them name the same n.
    const workflow = job as unknown as {
      name: string;
      strategy: { matrix: { engine: string[]; shard: number[] } };
      env: Record<string, string>;
    };
    expect(workflow.strategy.matrix.engine).toEqual(["Chromium", "WebKit"]);
    expect(workflow.strategy.matrix.shard).toEqual(
      Array.from({ length: WEBKIT_SHARDS }, (_, index) => index + 1),
    );
    expect(workflow.env.TEST_SHARD).toBe(
      `${expression("matrix.shard")}/${WEBKIT_SHARDS}`,
    );
    expect(workflow.name).toEndWith(`of ${WEBKIT_SHARDS})`);
    expect(list.length).toBeGreaterThan(100);
    expect(new Set(list).size).toBe(list.length);
    for (const file of list) expect(existsSync(join(ROOT, file))).toBe(true);
  });

  for (const engine of ENGINES)
    test(`no ${engine} shard runs past the ${JOB_BUDGET_MINUTES}-minute job budget by its record`, () => {
      // With three shards Chromium's took 9 to 10 minutes on CI (merge group run 48569718562).
      const longest = longestShardMinutes(
        list,
        recordMinutes(engine, ROOT),
        WEBKIT_SHARDS,
      );
      expect(longest).toBeLessThanOrEqual(JOB_BUDGET_MINUTES);
    });

  for (const engine of ENGINES)
    test(`no file in ${engine}'s record takes longer than ${MAX_FILE_MINUTES} minutes`, () => {
      // A shard ends no sooner than its longest file: on 11 December every shard was done in under
      // three minutes but for one or two files of three to four, running on alone.
      const record = recordMinutes(engine, ROOT);
      const long = list
        .filter((file) => (record.get(file) ?? 0) > MAX_FILE_MINUTES)
        .filter((file) => !(file in LONG_BY_DESIGN))
        .map((file) => `${file}: ${record.get(file)?.toFixed(1)} min`);
      expect(long).toEqual([]);
    });

  test("every file long by design runs in a job of its own, not a shard, and is still long", () => {
    // In a shard, the memory soak set that shard's length on its own, a minute and more past the
    // rest. A file that is no longer long leaves LONG_BY_DESIGN, so it never hides a new long one.
    const soak =
      (
        Bun.YAML.parse(
          readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
        ) as { jobs: Record<string, { steps?: Step[] }> }
      ).jobs["app-browser-soak"]?.steps?.find((step) =>
        step.run?.includes("files=("),
      )?.run ?? "";
    for (const file of Object.keys(LONG_BY_DESIGN)) {
      expect(list).not.toContain(file);
      expect(soak).toContain(`\n  ${file}\n`);
      const longest = Math.max(
        ...ENGINES.map((engine) => recordMinutes(engine, ROOT).get(file) ?? 0),
      );
      expect(longest).toBeGreaterThan(MAX_FILE_MINUTES);
    }
  });

  for (const engine of ENGINES)
    test(`${engine}'s record names at least nine in ten of the list's files`, () => {
      // A file the record does not name is cut as the median, so a record that misses many cuts the
      // shards by guesses and no prediction above holds: on 10 December it missed 99 of 242. Refresh
      // it from a recent run: bun scripts/browser-timings.ts <run id>.
      const record = recordMinutes(engine, ROOT);
      const missing = list.filter((file) => !record.has(file));
      expect(missing.length).toBeLessThanOrEqual(Math.floor(list.length / 10));
    });

  test("the prediction errs long against what CI measured with six shards", () => {
    // Run 48866454335 (11 December), six shards, a long file's tests side by side: WebKit's
    // longest job took 2.8 minutes, start to end. A prediction under what CI took would let a
    // shard cut pass here and run over its budget there.
    expect(
      longestShardMinutes(list, recordMinutes("webkit", ROOT), 6),
    ).toBeGreaterThanOrEqual(2.8);
  });

  for (const engine of ENGINES)
    test(`${engine}'s record is there, in bun's format`, () => {
      const path = join(ROOT, browserTimingsFile(engine));
      expect(existsSync(path)).toBe(true);
      const record = JSON.parse(readFileSync(path, "utf8")) as {
        version: number;
        files: Record<string, number>;
      };
      expect(record.version).toBe(1);
      expect(Object.keys(record.files).length).toBeGreaterThan(50);
      expect(
        Object.values(record.files).every(
          (ms) => Number.isInteger(ms) && ms >= 0,
        ),
      ).toBe(true);
    });
});

test("a browser file whose tests run side by side adds its stylesheet without a handle", () => {
  // page.addStyleTag hands back a handle that Playwright updates on its own a moment later, and with
  // a file's tests side by side its client threw on such an update outside any test, failing the run
  // (app/tests/page-style.ts). addStyle there adds the same stylesheet with nothing coming back.
  const glob = new Bun.Glob("{app/tests,desktop/src}/**/*.{ts,tsx}");
  const offenders = [...glob.scanSync({ cwd: ROOT })].filter((file) => {
    const text = readFileSync(join(ROOT, file), "utf8");
    return (
      text.includes("describe.concurrent") && text.includes(".addStyleTag(")
    );
  });
  expect(offenders).toEqual([]);
});

test("a file that runs one test at a time says so, and never runs its tests side by side", () => {
  // ONE_TEST_AT_A_TIME says why each one does: side by side, Playwright's client lost objects in them.
  for (const file of Object.keys(ONE_TEST_AT_A_TIME)) {
    const text = readFileSync(join(ROOT, file), "utf8");
    expect({ file, concurrent: text.includes("describe.concurrent") }).toEqual({
      file,
      concurrent: false,
    });
  }
});
