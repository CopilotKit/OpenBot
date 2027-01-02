import { expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";

// It reads every file under app/src: slower than bun's default on a loaded machine.
setDefaultTimeout(15_000);

/**
 * A MODEL SPEND REACHES THE SCREEN ONLY THROUGH WORDS THAT KNOW "NOT PRICED".
 *
 * A Bot that ran only on models with no known price (an organization's own model, a self-hosted one)
 * has an estimated spend of 0 and some unpriced requests. Shown through `usd` alone, it reads $0.00,
 * as if it were free: Bot Admin home's Bot list and the usage card's Bots that ran both did. So no
 * screen formats a spend with `usd` itself. It goes through `spendWords` or the summary's tile
 * (lib/bot-usage/words.ts), `spendLine` (lib/bot-spend/words.ts), or a run trace's chips, whose total
 * is null where nothing had a price (lib/bot-audit/words.ts). Those words are the only files that may
 * import `usd`.
 */

const SRC = join(import.meta.dir, "..", "src");
const ALLOWED = new Set([
  "lib/bot-usage/words.ts",
  "lib/bot-spend/words.ts",
  "lib/bot-audit/words.ts",
]);
const IMPORTS_USD =
  /import\s*\{[^}]*\busd\b[^}]*\}\s*from\s*["']@\/lib\/bot-usage\/words["']/;

test("no screen formats a model spend without the Not priced rule", async () => {
  const offenders: string[] = [];
  const glob = new Bun.Glob("**/*.{ts,tsx}");
  for await (const path of glob.scan(SRC)) {
    if (ALLOWED.has(path)) continue;
    const text = await Bun.file(join(SRC, path)).text();
    if (IMPORTS_USD.test(text)) offenders.push(path);
  }
  expect(offenders).toEqual([]);
});
