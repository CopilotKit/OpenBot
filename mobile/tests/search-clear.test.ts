/**
 * Every search and filter field on the phone has the same clear button: shown once something is typed,
 * a button named "Clear search", and a press empties the field (so the list shows everything again) and
 * leaves the field focused. That button is built once, in src/components/search-field.tsx and
 * src/components/search-bar.tsx; a screen may also use the header's own search, whose clear button is the
 * system's. A search field typed out by hand on a screen had no clear button at all, so this reads the
 * source and fails on any search field drawn outside those two files. The screens need a phone, so their
 * source is read.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

const mobile = join(import.meta.dir, "..");

/** The files that draw a search field, with its clear button, for every screen. */
const PRIMITIVES = [
  "src/components/search-field.tsx",
  "src/components/search-bar.tsx",
];

function sourceFiles(dir: string): string[] {
  const out: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) {
      if (name === "node_modules" || name === "generated") continue;
      out.push(...sourceFiles(path));
    } else if (/\.tsx?$/.test(name) && !name.endsWith(".d.ts")) {
      out.push(path);
    }
  }
  return out;
}

/** The text of each JSX opening tag of `name` in `source`, from `<` to its closing `>`. */
export function openingTags(source: string, name: string): string[] {
  const tags: string[] = [];
  const start = new RegExp(`<${name.replace(".", "\\.")}(?=[\\s/>])`, "g");
  for (const match of source.matchAll(start)) {
    let depth = 0;
    let quote: string | null = null;
    let i = match.index + match[0].length;
    for (; i < source.length; i++) {
      const c = source[i];
      if (quote) {
        if (c === quote && source[i - 1] !== "\\") quote = null;
      } else if (c === '"' || c === "'" || c === "`") {
        quote = c;
      } else if (c === "{") {
        depth++;
      } else if (c === "}") {
        depth--;
      } else if (c === ">" && depth === 0) {
        break;
      }
    }
    tags.push(source.slice(match.index, i + 1));
  }
  return tags;
}

/** The elements a person types into. */
const TEXT_ENTRY = ["TextInput", "Input", "TextArea", "SearchField.Input"];

/** Whether an opening tag is a field that searches or filters what is listed. */
export function isSearchField(tag: string): boolean {
  if (tag.startsWith("<SearchField.Input")) return true;
  if (/returnKeyType=\{?["']search["']/.test(tag)) return true;
  return /(placeholder|accessibilityLabel)=\{?["'`]\s*(search|find|filter)\b/i.test(
    tag,
  );
}

type Found = { file: string; line: number; tag: string };

function searchFieldsIn(files: string[]): Found[] {
  const found: Found[] = [];
  for (const path of files) {
    const source = readFileSync(path, "utf8");
    for (const name of TEXT_ENTRY) {
      for (const tag of openingTags(source, name)) {
        if (!isSearchField(tag)) continue;
        const line = source.slice(0, source.indexOf(tag)).split("\n").length;
        found.push({ file: relative(mobile, path), line, tag });
      }
    }
  }
  return found;
}

const files = [
  ...sourceFiles(join(mobile, "app")),
  ...sourceFiles(join(mobile, "src")),
];

test("every search field on the phone is the shared one, with its clear button", () => {
  const found = searchFieldsIn(files);
  // The scan finds the shared fields themselves, so a change that hides them from it fails here too.
  expect(found.map((f) => f.file).sort()).toEqual(
    expect.arrayContaining(PRIMITIVES),
  );
  const outside = found
    .filter((f) => !PRIMITIVES.includes(f.file))
    .map((f) => `${f.file}:${f.line} ${f.tag.split("\n")[0]}`);
  expect(outside).toEqual([]);
});

test("HeroUI's search field is drawn only by SearchBar", () => {
  const importing = files
    .filter((path) =>
      readFileSync(path, "utf8").includes('"heroui-native/search-field"'),
    )
    .map((path) => relative(mobile, path));
  expect(importing).toEqual(["src/components/search-bar.tsx"]);
});

test("a screen that uses the header's own search shows everything again once it is cleared", () => {
  for (const path of files) {
    const source = readFileSync(path, "utf8");
    const at = source.indexOf("headerSearchBarOptions:");
    if (at < 0) continue;
    const options = source.slice(at, source.indexOf("},", at));
    expect(options).toContain("onChangeText:");
    // Cancel empties the query, alone or first in a block that also closes the search.
    expect(options).toMatch(/onCancelButtonPress: \(\) => (?:\{\s*)?\w+\(""\)/);
  }
});

test("the shared clear button is named Clear search, empties the field and keeps it focused", () => {
  const field = readFileSync(join(mobile, PRIMITIVES[0]), "utf8");
  const [clear] = openingTags(field, "Pressable");
  expect(clear).toContain('accessibilityRole="button"');
  expect(clear).toContain('accessibilityLabel="Clear search"');
  expect(clear).toContain('onChangeText("")');
  expect(clear).toContain("input.current?.focus()");
  expect(field).toMatch(/\{value \? \(\s*<Pressable/);

  const bar = readFileSync(join(mobile, PRIMITIVES[1]), "utf8");
  const [heroClear] = openingTags(bar, "SearchField.ClearButton");
  expect(heroClear).toContain('accessibilityLabel="Clear search"');
  expect(heroClear).toContain("input.current?.focus()");
  // HeroUI's own clear button calls onChange("") and draws nothing while the field is empty
  // (node_modules/heroui-native/src/components/search-field/search-field.tsx).
  expect(openingTags(bar, "SearchField.Input")[0]).toContain("ref={input}");
});

test("the scan finds a search field typed out by hand", () => {
  const raw = `<TextInput
        value={query}
        onChangeText={(t) => setQuery(t.trim())}
        placeholder="Search Bots"
      />`;
  const [tag] = openingTags(raw, "TextInput");
  expect(tag).toBe(raw);
  expect(isSearchField(tag)).toBe(true);
  expect(isSearchField('<TextInput returnKeyType="search" />')).toBe(true);
  expect(isSearchField('<Input placeholder="Filter by name" />')).toBe(true);
  expect(isSearchField('<TextArea accessibilityLabel="Find a team" />')).toBe(
    true,
  );
  expect(isSearchField('<Input placeholder="Research" />')).toBe(false);
  expect(isSearchField('<TextInput placeholder="Your name" />')).toBe(false);
});
