/**
 * EVERY FILE IN src/shared-copy/ IS WHAT THE GENERATOR WRITES FROM shared/ TODAY.
 *
 * The phone reads shared/'s rules and words from copies that scripts/generate-mobile-shared.ts writes. A change to
 * shared/ that didn't run the generator left the phone on the old words with nothing to say so (the bundled
 * tool-name.js fell behind its sources). This runs the generator fresh, writing nothing, and fails on any copy that
 * differs, any copy never written, and any file in the folder that nothing writes and isn't kept by hand. The same check
 * runs on its own as `bun run mobile:shared:check`.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { staleCopies } from "../../scripts/generate-mobile-shared";

setDefaultTimeout(15_000);

test("the phone's copies of shared/ are what the generator writes now", async () => {
  expect(await staleCopies()).toEqual([]);
});
