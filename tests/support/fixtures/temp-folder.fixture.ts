/**
 * Run by tests/support/test-temp-folder.test.ts through `bun test`, with the suite's real preloads; never
 * by the suite on its own (not a `.test.ts`). It makes temporary folders every way a test does and
 * deletes none of them, then does what TEMP_FOLDER_FIXTURE says.
 */
import { expect, test } from "bun:test";
import { spawnSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitUntil } from "../wait-until";

const then = process.env.TEMP_FOLDER_FIXTURE;
const base = process.env.TEMP_FOLDER_FIXTURE_BASE as string;
const signals = process.env.TEMP_FOLDER_FIXTURE_SIGNALS as string;

/** One made by this process, and one by a child started each way, with no `env` of its own. */
function leaveFolders() {
  const child = [
    process.execPath,
    "-e",
    'console.log(require("node:fs").mkdtempSync(require("node:path").join(require("node:os").tmpdir(), "child-")))',
  ];
  const made = [
    mkdtempSync(join(tmpdir(), "test-")),
    Bun.spawnSync(child).stdout.toString().trim(),
    spawnSync(child[0] as string, child.slice(1))
      .stdout.toString()
      .trim(),
  ];
  for (const folder of made) {
    expect(folder.startsWith(base)).toBe(true);
    mkdirSync(join(folder, "deeper"));
    writeFileSync(join(folder, "deeper", "file"), "left behind");
  }
  return made;
}

test(
  "leaves its temporary folders behind",
  async () => {
    const made = leaveFolders();
    writeFileSync(join(signals, `made-${process.pid}`), "");
    if (then === "fail") expect("this test").toBe("failing");
    if (then === "exit") process.exit(3);
    if (then === "wait for the kill") await Bun.sleep(120_000);
    if (then === "outlast the other file") {
      // The other file (temp-folder-other.fixture.ts) has ended and its folder is gone: this one's is not.
      await waitUntil(
        () =>
          existsSync(join(signals, "other-ended")) &&
          readdirSync(base).length === 1,
        "the other file's folder deleted",
      );
      for (const folder of made)
        expect(existsSync(join(folder, "deeper", "file"))).toBe(true);
    }
    // The run to be killed waits for it; any other never waits longer than 30 s.
  },
  then === "wait for the kill" ? 120_000 : 30_000,
);
