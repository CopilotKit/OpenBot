/**
 * Every path an area file defines is in the bundle, and every path the bundle lists is defined.
 *
 * `api/openapi/common.yaml` lists each path once, as a `$ref` into its area file, and the bundle
 * (`bun run api:bundle`) follows that list and nothing else. A path written in an area file and
 * never listed there is dropped without a word: no error from the bundler or the linter, no
 * operation in `api/openapi.yaml`, no generated client, no server contract. It happened to a new
 * computers operation, found only when the server tried to import its contract. This holds the two
 * lists the same, in both directions, so the next one fails here instead.
 */
import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { parse } from "yaml";

// Reads and parses every area file of the spec.
setDefaultTimeout(15_000);

const dir = join(import.meta.dir, "openapi");
const ROOT = "common.yaml";

type Spec = { paths?: Record<string, unknown> };

const read = (file: string): Spec =>
  (parse(readFileSync(join(dir, file), "utf8")) ?? {}) as Spec;

/** A JSON pointer segment as written in a `$ref`: `~1` is `/`, `~0` is `~`. */
const fromPointer = (segment: string) =>
  segment.replaceAll("~1", "/").replaceAll("~0", "~");

/** The paths each area file defines, as `<file>#<path>`. */
function defined(): Set<string> {
  const found = new Set<string>();
  for (const file of readdirSync(dir)) {
    if (!file.endsWith(".yaml") || file === ROOT) continue;
    for (const path of Object.keys(read(file).paths ?? {}))
      found.add(`${file}#${path}`);
  }
  return found;
}

/** The paths the root lists, as `<file>#<path>` they point at, and any listed under another name. */
function listed(): { refs: Set<string>; misnamed: string[] } {
  const refs = new Set<string>();
  const misnamed: string[] = [];
  for (const [path, item] of Object.entries(read(ROOT).paths ?? {})) {
    const ref = (item as { $ref?: unknown } | null)?.$ref;
    if (typeof ref !== "string") continue; // A path the root defines itself is defined and listed.
    const match = /^\.\/([^#]+)#\/paths\/(.+)$/.exec(ref);
    if (!match) {
      misnamed.push(`${path}: ${ref}`);
      continue;
    }
    const [, file, pointer] = match;
    const target = fromPointer(pointer as string);
    refs.add(`${file}#${target}`);
    if (target !== path) misnamed.push(`${path} points at ${target}`);
  }
  return { refs, misnamed };
}

describe("the spec's paths list", () => {
  test("lists every path an area file defines", () => {
    const { refs } = listed();
    const missing = [...defined()].filter((one) => !refs.has(one)).sort();
    expect(missing).toEqual([]);
  });

  test("lists only paths an area file defines, each under its own name", () => {
    const { refs, misnamed } = listed();
    const all = defined();
    const dangling = [...refs].filter((one) => !all.has(one)).sort();
    expect(dangling).toEqual([]);
    expect(misnamed).toEqual([]);
  });
});
