import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/*
 * A menu is the app's `Select` (components/ui/select.tsx), never a native `<select>`. Found on Bot
 * settings' Sharing in Safari: each role menu, "Share as", "Assign to" and the conversation menus
 * were native selects, which Safari draws about 22px tall whatever their height and padding say,
 * beside 44px rows, and whose list is the system's, not the design's. Nothing checked for one: the
 * look guards read classes and colours, and a native select takes neither.
 *
 * So no `<select` in a component under app/src, outside the files listed below. A settings row's
 * menu is `SelectRow` (components/bot-settings/rows.tsx); anything else uses `Select` directly.
 */

const SRC = new URL("../src/", import.meta.url).pathname;

/*
 * The components that drew a native select before this rule, with how many and why. The list only
 * gets shorter: move a file's menus to `Select`, lower its number, and take it off at none. Nothing
 * is added to it, and no number goes up.
 */
const NOT_YET_ON_SELECT: Readonly<Record<string, number>> = {
  // A form a Bot draws in a conversation, in today's design and the new one alike: it changes with
  // both at once, not under the redesign switch.
  "components/gallery/form.tsx": 1,
};

/** Every native select a component's source draws: in JSX, or made by `createElement`. */
export function nativeSelects(source: string): string[] {
  const code = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/(^|[^:"'`])\/\/.*$/gm, "$1");
  return [
    ...(code.match(/<select(?=[\s>/])/g) ?? []),
    ...(code.match(/createElement\(\s*["']select["']/g) ?? []),
  ];
}

function components(dir = SRC): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return components(path);
    return /\.(tsx|ts)$/.test(name) && !/\.(test|spec)\.tsx?$/.test(name)
      ? [relative(SRC, path)]
      : [];
  });
}

const found = new Map<string, string[]>();
for (const file of components()) {
  const selects = nativeSelects(readFileSync(join(SRC, file), "utf8"));
  if (selects.length) found.set(file, selects);
}

describe("no native select in a component", () => {
  test("the rule reads a native select, and not the app's Select", () => {
    expect(
      nativeSelects(`
        <select aria-label="Role" value={role}>
        <select
          value={kind}>
        createElement("select", { value })
        <Select items={ROLES}><SelectTrigger /></Select>
        <selectedcontent />
        // a <select here is a comment
        /* so is <select> here */
      `),
    ).toEqual(["<select", "<select", 'createElement("select"']);
  });

  test("no component starts drawing a native select, and none draws more", () => {
    const over = [...found]
      .filter(
        ([file, selects]) => selects.length > (NOT_YET_ON_SELECT[file] ?? 0),
      )
      .map(
        ([file, selects]) =>
          `${file}: ${selects.length} (allowed ${NOT_YET_ON_SELECT[file] ?? 0})`,
      );
    expect(over).toEqual([]);
  });

  test("a component that draws fewer comes down on the list", () => {
    const under = Object.entries(NOT_YET_ON_SELECT)
      .filter(([file, allowed]) => (found.get(file)?.length ?? 0) < allowed)
      .map(
        ([file, allowed]) =>
          `${file}: ${found.get(file)?.length ?? 0} (listed ${allowed})`,
      );
    expect(under).toEqual([]);
  });
});
