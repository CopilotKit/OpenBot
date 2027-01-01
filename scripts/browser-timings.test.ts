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
  longestShardMinutes,
  lostFromRecord,
  MAX_FILE_MINUTES,
  REFRESHED,
  recordMinutes,
  recordsFromRun,
  refreshedFiles,
} from "./browser-timings";
import { browserFilesAt, discoveryLine } from "./browser-files";
import { browserEngines, WEBKIT_SHARDS } from "./ci-changes";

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

  test("a refresh names its run and every file it ran; a file lost since fails, one added since waits", () => {
    const at = downloaded({
      "browser-timings-chromium-1": { "scripts/browser-timings.ts": 2000 },
      "browser-timings-chromium-2": { "scripts/ci-changes.ts": 3000 },
      "browser-timings-webkit-1": { "scripts/browser-timings.ts": 2500 },
      "browser-timings-webkit-2": { "scripts/ci-changes.ts": 3500 },
    });
    const records = new Map(recordsFromRun(at, "53161895038", 2, ROOT));
    const refreshed = JSON.parse(records.get(REFRESHED) ?? "{}") as {
      run: string;
      files: string[];
    };
    expect(refreshed).toEqual({
      run: "53161895038",
      files: ["scripts/browser-timings.ts", "scripts/ci-changes.ts"],
    });
    const chromium = JSON.parse(
      records.get(browserTimingsFile("chromium")) ?? "{}",
    ) as { files: Record<string, number> };
    expect(chromium.files["scripts/ci-changes.ts"]).toBe(3000);
    // The refresh's own record loses nothing it ran.
    const record = new Map(
      Object.entries(chromium.files).map(([file, ms]) => [file, ms / 60000]),
    );
    const ran = new Set(refreshed.files);
    const list = [...refreshed.files, "app/tests/added-since.test.tsx"];
    expect(lostFromRecord(list, record, ran)).toEqual([]);
    // A file that run ran, gone from the record since, fails; the one added since waits.
    record.delete("scripts/ci-changes.ts");
    expect(lostFromRecord(list, record, ran)).toEqual([
      "scripts/ci-changes.ts",
    ]);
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
    const list = job?.steps?.find((step) =>
      step.run?.includes(discoveryLine("app-browser-webkit")),
    );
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

  // The list as the job finds it in the tree (scripts/browser-files.ts).
  const list = browserFilesAt("app-browser-webkit", ROOT);

  test("the matrix runs shard 1 to WEBKIT_SHARDS of WEBKIT_SHARDS in each engine, so every file runs exactly once", () => {
    // `bun test --shard=i/n` with one record splits the list into n runs that hold every file once,
    // when every i from 1 to n runs and all of them name the same n.
    const workflow = job as unknown as {
      name: string;
      strategy: { matrix: { engine: string; shard: number[] } };
      env: Record<string, string>;
    };
    // The engines come from `changes` (scripts/ci-changes.ts, browserEngines): each of them runs
    // every shard.
    expect(workflow.strategy.matrix.engine).toBe(
      expression("fromJSON(needs.changes.outputs.browser_engines)"),
    );
    expect(browserEngines(undefined)).toEqual(["Chromium", "WebKit"]);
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
    const soakJob = (
      Bun.YAML.parse(
        readFileSync(join(ROOT, ".github/workflows/ci.yml"), "utf8"),
      ) as { jobs: Record<string, { steps?: Step[] }> }
    ).jobs["app-browser-soak"];
    expect(
      soakJob?.steps?.some((step) =>
        step.run?.includes(discoveryLine("app-browser-soak")),
      ),
    ).toBe(true);
    const soak = browserFilesAt("app-browser-soak", ROOT);
    expect(soak.length).toBeGreaterThan(0);
    for (const file of Object.keys(LONG_BY_DESIGN)) {
      expect(list).not.toContain(file);
      expect(soak).toContain(file);
      const longest = Math.max(
        ...ENGINES.map((engine) => recordMinutes(engine, ROOT).get(file) ?? 0),
      );
      expect(longest).toBeGreaterThan(MAX_FILE_MINUTES);
    }
  });

  for (const engine of ENGINES)
    test(`${engine}'s record names every listed file the run it was refreshed from ran`, () => {
      // A file the record does not name is cut as the median. A file added since the last refresh's
      // run has had no run to be measured in and waits on the median for the next refresh; one that
      // run ran was measured, and missing now it was lost. Refresh from a recent run:
      // bun scripts/browser-timings.ts <run id>. Before, this allowed a tenth of the list missing,
      // however new: redesign-1.5, whose browser files run in no CI job, went red at 80 of 415.
      const record = recordMinutes(engine, ROOT);
      expect(lostFromRecord(list, record, refreshedFiles(ROOT))).toEqual([]);
    });

  test("the last refresh's run is named, with the files it ran, once a refresh has written it", () => {
    // Written by every refresh (recordsFromRun); absent only before the first one.
    if (!existsSync(join(ROOT, REFRESHED))) return;
    const refreshed = JSON.parse(
      readFileSync(join(ROOT, REFRESHED), "utf8"),
    ) as { run: string; files: string[] };
    expect(refreshed.run).toMatch(/^\d+$/);
    expect(refreshed.files.length).toBeGreaterThan(100);
    expect([...refreshed.files].sort()).toEqual(refreshed.files);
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
