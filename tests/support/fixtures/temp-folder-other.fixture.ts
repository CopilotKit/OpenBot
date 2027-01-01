/**
 * The second file of tests/support/test-temp-folder.test.ts's run of two workers: it ends while
 * temp-folder.fixture.ts is still using its own temporary folder.
 */
import { test } from "bun:test";
import { mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { waitUntil } from "../wait-until";

const signals = process.env.TEMP_FOLDER_FIXTURE_SIGNALS as string;

test("ends first, once the other file has made its folders", async () => {
  mkdtempSync(join(tmpdir(), "other-"));
  await waitUntil(
    () => readdirSync(signals).some((name) => name.startsWith("made-")),
    "the other file's folders",
  );
  writeFileSync(join(signals, "other-ended"), "");
}, 30_000);
