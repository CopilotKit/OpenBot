/**
 * Every glyph the phone's icons file exports, each drawn as `stand`. Tabler's glyphs draw with react-native-svg, which
 * needs a phone, so a check that renders a screen fakes the icons file. The names are read from the file itself, so an
 * icon a screen starts to use never breaks a check over a hand-kept list.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

export function iconFakes<T>(stand: T): Record<string, T> {
  const source = readFileSync(
    join(import.meta.dir, "..", "..", "src", "icons.ts"),
    "utf8",
  );
  const names = new Set<string>();
  // Glyphs only: the type export has no value to fake.
  for (const match of source.matchAll(/^export \{ (?:default as )?(\w+) \}/gm))
    names.add(match[1] as string);
  return Object.fromEntries([...names].map((name) => [name, stand]));
}
