import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * EVERY TOP BANNER IS DRAWN AS ONE. The new design's banner strip (`TopBanners`) lists every banner
 * the frame shows, and each of them, with every bar it hands over to (the update bar's new-version
 * and Desktop download bars, the licence's bars), draws through the shared `TopBanner`: that is what
 * puts it in the design's banner (top-banner.css). A banner drawn as a bare `<aside>` would come out
 * in today's look inside the new frame, so a thirteenth banner, or a new bar one of these hands over
 * to, fails here until it uses `TopBanner`.
 *
 * Read from the source, as app/tests/screen-guide-routes.test.ts reads the routes: the banners show
 * only for states a test can't reach all at once (a support session, a payment that failed, a
 * licence about to end), and the browser test (edges-frame-states.test.tsx) holds the look of the
 * two it can bring up.
 */
const SRC = join(import.meta.dir, "..", "src");
const STRIP = join(SRC, "components", "layout", "top-banners.tsx");

/** The file an `@/` import names. */
function fileOf(specifier: string): string | undefined {
  const base = join(SRC, specifier.slice(2));
  return [`${base}.tsx`, `${base}.ts`, join(base, "index.tsx")].find(
    existsSync,
  );
}

/** The `@/components/...` modules a file imports, by the names it imports from each. */
function imports(file: string): Map<string, string[]> {
  const text = readFileSync(file, "utf8");
  const found = new Map<string, string[]>();
  for (const match of text.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*"(@\/components\/[^"]+)"/g,
  )) {
    const names = match[1]
      .split(",")
      .map((name) => name.replace(/^type\s+/, "").trim())
      .filter(Boolean);
    found.set(match[2], names);
  }
  return found;
}

const banners = [...imports(STRIP).entries()];

test("the strip lists the twelve global banners the new frame draws", () => {
  const names = banners.flatMap(([, names]) => names);
  expect(names.length).toBe(12);
  const text = readFileSync(STRIP, "utf8");
  for (const name of names) expect(text).toContain(`<${name} />`);
});

test("the new frame draws its banners through the strip alone", () => {
  const frame = readFileSync(
    join(SRC, "components", "redesign-shell", "frame.tsx"),
    "utf8",
  );
  expect(frame).toContain("<TopBanners>");
  for (const [, names] of banners)
    for (const name of names) expect(frame).not.toContain(`<${name}`);
});

test("every banner, and every bar it hands over to, draws through TopBanner", () => {
  const seen = new Set<string>();
  const queue = banners.map(([specifier]) => specifier);
  while (queue.length > 0) {
    const specifier = queue.shift() as string;
    if (seen.has(specifier)) continue;
    seen.add(specifier);
    const file = fileOf(specifier);
    if (!file) throw new Error(`no file for ${specifier}`);
    const text = readFileSync(file, "utf8");
    // No bar of its own drawn as a bare landmark: a banner is a TopBanner.
    expect({ file, aside: /<aside[\s>]/.test(text) }).toEqual({
      file,
      aside: false,
    });
    expect({ file, shared: text.includes("<TopBanner") }).toEqual({
      file,
      shared: true,
    });
    // A bar it hands over to is a banner too (the update bar's new-version and download bars).
    for (const next of imports(file).keys())
      if (/-banner$/.test(next) && !next.endsWith("/top-banner"))
        queue.push(next);
  }
  expect(seen.size).toBeGreaterThanOrEqual(12);
});
