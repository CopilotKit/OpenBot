import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

// It reads every file under app/src: slower than bun's default on a loaded machine.
setDefaultTimeout(15_000);

/**
 * EVERY BOT RUN IS STARTED THROUGH `startRun` (lib/copilot/start-run.ts).
 *
 * A run carries the person's words over the SDK's own request, past lib/client.ts. `startRun` is
 * what holds it while a renewal finds out whose the session is, and drops it once the page is another
 * person's (lib/page-person.ts). A run started any other way would carry one person's words under the
 * next one's session, so no file under app/src may call `runAgent` on the SDK itself.
 */

const SRC = join(import.meta.dir, "..", "src");
const ALLOWED = new Set(["lib/copilot/start-run.ts"]);

test("no file starts a Bot's run except through startRun", async () => {
  const offenders: string[] = [];
  const glob = new Bun.Glob("**/*.{ts,tsx}");
  for await (const path of glob.scan(SRC)) {
    if (ALLOWED.has(path) || /\.test\.tsx?$/.test(path)) continue;
    const text = await Bun.file(join(SRC, path)).text();
    const code = text
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/(^|[^:])\/\/.*$/gm, "$1");
    if (/\.runAgent\s*\(/.test(code)) offenders.push(path);
  }
  expect(offenders).toEqual([]);
});
