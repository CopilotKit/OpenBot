import { afterEach, describe, expect, test } from "bun:test";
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
import { browserTimingsFile, ENGINES, engineRecord } from "./browser-timings";
import { WEBKIT_SHARDS } from "./ci-changes";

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
    expect(JSON.parse(engineRecord(at, "webkit"))).toEqual({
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
    expect(() => engineRecord(at, "chromium")).toThrow(
      `not one from each of its ${WEBKIT_SHARDS} shards`,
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
