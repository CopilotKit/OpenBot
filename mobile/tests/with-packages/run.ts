/**
 * The phone's tests that load what only its own install has (React, TanStack Query, Expo's modules): run from mobile/,
 * after `npm ci`, by CI's native types job and by `npm run test:packages`. The root's `bun test` runs every other test
 * in mobile/tests, without those packages, so these are named `.check.ts`, which it doesn't pick up.
 *
 * Each file runs in a `bun test` of its own. Bun keeps one module registry for every test file it runs together, and
 * these stand in for the phone's sign-in, secure store and push library in different ways, so run together, whichever
 * loaded last would decide what the others see.
 */
import { readdirSync } from "node:fs";
import { join } from "node:path";

const here = import.meta.dir;
const mobile = join(here, "../..");
const checks = readdirSync(here)
  .filter((file) => file.endsWith(".check.ts"))
  .sort();
let failed = 0;
for (const file of checks) {
  const run = Bun.spawnSync(
    [process.execPath, "test", `./tests/with-packages/${file}`],
    { cwd: mobile, stdout: "inherit", stderr: "inherit" },
  );
  if (run.exitCode !== 0) failed += 1;
}
if (checks.length === 0) {
  console.error("No checks found in tests/with-packages.");
  process.exit(1);
}
if (failed > 0) {
  console.error(`${failed} of ${checks.length} files failed.`);
  process.exit(1);
}
console.log(`${checks.length} files passed.`);
