/**
 * Every file of `shared/` the engine loads is in its image.
 *
 * FOUND ON MAIN, 10 Dec 2026: the engine began to import three new files from `shared/`
 * (context-overflow.ts, context-summary.ts, learned-window.ts), its tests passed, and its image,
 * which copies `shared/` file by file, held none of them: the engine stopped at its first import,
 * and the end-to-end run's engine never answered its health check. The image's COPY line is held
 * here to what the source imports, followed through `shared/` itself.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const ENGINE = join(import.meta.dirname, "..");
const SHARED = join(ENGINE, "..", "shared");

/** The files a module loads at run time: imports that are not types alone. */
function loads(source: string): string[] {
  const out: string[] = [];
  for (const found of source.matchAll(
    /^import\s+(?!type\s)[^;]*?from\s+"([^"]+)"/gms,
  ))
    out.push(found[1] as string);
  for (const found of source.matchAll(/^export\s+[^;]*?from\s+"([^"]+)"/gms))
    out.push(found[1] as string);
  return out;
}

test("the image copies every file of shared/ the engine loads", () => {
  const needed = new Set<string>();
  const visit = (file: string) => {
    const name = file.replace(/^.*\/shared\//, "");
    if (needed.has(name)) return;
    needed.add(name);
    if (!name.endsWith(".ts")) return;
    for (const target of loads(readFileSync(join(SHARED, name), "utf8"))) {
      if (!target.startsWith("./")) continue;
      const sibling = target.slice(2);
      visit(
        `/shared/${/\.(ts|json)$/.test(sibling) ? sibling : `${sibling}.ts`}`,
      );
    }
  };
  for (const file of readdirSync(join(ENGINE, "src")))
    if (file.endsWith(".ts"))
      for (const target of loads(
        readFileSync(join(ENGINE, "src", file), "utf8"),
      ))
        if (target.startsWith("../../shared/")) visit(target);
  const dockerfile = readFileSync(join(ENGINE, "Dockerfile"), "utf8");
  const copied = new Set(
    [...dockerfile.matchAll(/\bshared\/([\w.-]+)/g)].map((found) => found[1]),
  );
  const missing = [...needed].filter((name) => !copied.has(name)).sort();
  assert.deepEqual(
    missing,
    [],
    "add these to the Dockerfile's COPY of shared/",
  );
});
