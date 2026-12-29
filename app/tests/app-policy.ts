import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The Content-Security-Policy `<meta>` in the app's `index.html`, as written: Trusted Types, as the
 * app ships them. A test's own page carries it so what the app would refuse is refused there too,
 * and reads it from the file so the two can't drift. The page's fixture imports `@/lib/trusted-types`
 * first, as `main.tsx` does: without its policies the browser refuses every string.
 *
 * FOUND ON MAIN, 22 December 2026: a script written into a Bot's page passed its own test and broke
 * Admin's Playground, because the test's page was served without this.
 */
export function appPolicyMeta(): string {
  const html = readFileSync(join(import.meta.dir, "..", "index.html"), "utf8");
  const meta = /<meta\s+http-equiv="Content-Security-Policy"[^>]*>/i.exec(
    html,
  )?.[0];
  if (!meta) throw new Error("index.html has no Content-Security-Policy");
  return meta;
}
