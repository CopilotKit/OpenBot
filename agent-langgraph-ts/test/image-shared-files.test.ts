/**
 * Every file of `shared/` the engine loads is in its image.
 *
 * FOUND ON MAIN, 10 Dec 2026: the engine began to import three new files from `shared/`
 * (context-overflow.ts, context-summary.ts, learned-window.ts), its tests passed, and its image,
 * which copies `shared/` file by file, held none of them: the engine stopped at its first import,
 * and the end-to-end run's engine never answered its health check. The image's COPY line is held
 * here to what the source imports, followed through `shared/` itself.
 *
 * Every folder, both sides: the engine's own (src/models/ holds each provider's model setup) and
 * shared/'s (shared/harness-profile/). Reading only the top of each let a file in a subfolder import
 * something the image never copied, with this test green.
 */
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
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

/** A relative import's file, as the engine's resolve hook finds it (json-modules.ts). */
function resolved(from: string, target: string): string {
  const path = resolve(dirname(from), target);
  return /\.(ts|json)$/.test(path) ? path : `${path}.ts`;
}

/** Every `.ts` file under a folder, its subfolders included (src/models/, for one). */
function sources(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts"))
    .map((file) => join(folder, file));
}

test("the image copies every file of shared/ the engine loads", () => {
  const needed = new Set<string>();
  const visit = (path: string) => {
    const name = relative(SHARED, path);
    if (needed.has(name)) return;
    needed.add(name);
    if (!name.endsWith(".ts")) return;
    for (const target of loads(readFileSync(path, "utf8")))
      if (target.startsWith(".")) visit(resolved(path, target));
  };
  for (const file of sources(join(ENGINE, "src")))
    for (const target of loads(readFileSync(file, "utf8"))) {
      if (!target.startsWith(".")) continue;
      const path = resolved(file, target);
      if (path.startsWith(`${SHARED}/`)) visit(path);
    }
  const dockerfile = readFileSync(join(ENGINE, "Dockerfile"), "utf8");
  // Each file a COPY names under shared/, by its path there (shared/harness-profile/index.ts too).
  const copied = new Set(
    [...dockerfile.matchAll(/(?<![\w/])shared\/([\w./-]+)/g)].map(
      (found) => found[1],
    ),
  );
  const missing = [...needed].filter((name) => !copied.has(name)).sort();
  assert.deepEqual(
    missing,
    [],
    "add these to the Dockerfile's COPY of shared/",
  );
});
