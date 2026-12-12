import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: every virtualized list keeps the rows around the one with keyboard focus drawn
 * (`useFocusBand`, app/src/hooks/use-focus-band.ts).
 *
 * FOUND AS A FLAKY TEST (sidebar-long-roster, #3512): a virtualized list draws the rows the scroll
 * position says are in sight, and the browser says it scrolled only on its next frame. Tab pressed
 * faster than frames came reached the last row drawn, and the next press left the list for the
 * button after it. A list that keeps only the focused row drawn, or none, does the same, so each
 * virtualizer passes the band's `rangeExtractor` and its list takes the band's `focusProps`.
 *
 * Read: every .ts and .tsx under the apps' sources. Found as a virtualized list: a call to
 * TanStack Virtual's `useVirtualizer` or `useWindowVirtualizer`.
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOTS = ["app/src", "desktop/src", "mobile/src", "extension/src"];
const SKIPPED = new Set(["node_modules", "generated", "dist", "tests"]);
const IS_TEST = /\.(test|spec|probe|fixture)\.tsx?$/;
const VIRTUALIZERS = new Set(["useVirtualizer", "useWindowVirtualizer"]);

function* sourceFiles(path: string): Generator<string> {
  const full = join(REPO, path);
  if (!statSync(full, { throwIfNoEntry: false })) return;
  for (const name of readdirSync(full)) {
    if (SKIPPED.has(name)) continue;
    const child = join(path, name);
    if (statSync(join(REPO, child)).isDirectory()) yield* sourceFiles(child);
    else if (/\.tsx?$/.test(name) && !IS_TEST.test(name)) yield child;
  }
}

/** The virtualizers in one file that don't keep the focused rows drawn: each one's line and why. */
export function unbanded(file: string, source: string): string[] {
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const calls: ts.CallExpression[] = [];
  let band = false;
  let spread = false;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(tree);
      if (VIRTUALIZERS.has(name)) calls.push(node);
      if (name === "useFocusBand") band = true;
    }
    if (
      ts.isJsxSpreadAttribute(node) &&
      /(^|\.)focusProps$/.test(node.expression.getText(tree))
    )
      spread = true;
    node.forEachChild(visit);
  };
  visit(tree);
  return calls.flatMap((call) => {
    const line = tree.getLineAndCharacterOfPosition(call.getStart(tree)).line;
    const at = `${file}:${line + 1}`;
    const options = call.arguments[0];
    const extractor =
      options && ts.isObjectLiteralExpression(options)
        ? options.properties.find(
            (property) => property.name?.getText(tree) === "rangeExtractor",
          )
        : undefined;
    const value = extractor
      ? ts.isShorthandPropertyAssignment(extractor)
        ? "rangeExtractor"
        : ts.isPropertyAssignment(extractor)
          ? extractor.initializer.getText(tree)
          : ""
      : "";
    if (!band) return [`${at} has no useFocusBand`];
    if (!/(^|\.)rangeExtractor$/.test(value))
      return [`${at} does not pass the band's rangeExtractor`];
    if (!spread) return [`${at} draws its list without the band's focusProps`];
    return [];
  });
}

test("finds a virtualized list that drops keyboard focus, and passes one that keeps it", () => {
  const list = (body: string) => unbanded("list.tsx", body);
  expect(
    list(
      "const v = useVirtualizer({ count, overscan: 8 }); const a = <div />;",
    ),
  ).toEqual(["list.tsx:1 has no useFocusBand"]);
  expect(
    list(
      "const { rangeExtractor, focusProps } = useFocusBand(8); const v = useVirtualizer({ count }); const a = <div {...focusProps} />;",
    ),
  ).toEqual(["list.tsx:1 does not pass the band's rangeExtractor"]);
  expect(
    list(
      "const { rangeExtractor } = useFocusBand(8); const v = useWindowVirtualizer({ count, rangeExtractor }); const a = <div />;",
    ),
  ).toEqual(["list.tsx:1 draws its list without the band's focusProps"]);
  expect(
    list(
      "const { rangeExtractor, focusProps } = useFocusBand(8); const v = useVirtualizer({ count, rangeExtractor }); const a = <div {...focusProps} />;",
    ),
  ).toEqual([]);
  expect(
    list(
      "const band = useFocusBand(8); const v = useVirtualizer({ count, rangeExtractor: band.rangeExtractor }); const a = <div {...band.focusProps} />;",
    ),
  ).toEqual([]);
});

test("every virtualized list keeps the rows around keyboard focus drawn", () => {
  const found: string[] = [];
  let lists = 0;
  for (const root of ROOTS)
    for (const file of sourceFiles(root)) {
      const source = readFileSync(join(REPO, file), "utf8");
      if (!/use(Window)?Virtualizer\(/.test(source)) continue;
      lists++;
      found.push(...unbanded(file, source));
    }
  expect(found).toEqual([]);
  // The sidebar's roster and Memory's long list, at least: a guard that reads nothing proves nothing.
  expect(lists).toBeGreaterThanOrEqual(2);
});
