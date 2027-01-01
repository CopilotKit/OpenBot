import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: every virtualized list takes its scroll element from `useScrollParent`
 * (app/src/hooks/use-scroll-parent.ts), never from a ref's `.current`.
 *
 * FOUND ON STAGING (the 1.5 redesign, build 293): a phone's list showed For review and nothing
 * under Subthreads, while a computer listed the same five subthreads from the same read. The rows'
 * virtualizer read its scroller from the list's ref, which React sets only after the layout effects
 * of what is inside it. Opened with its rows already read, the list bound to no scroller, measured a
 * 0px window and drew no rows, scrolled or not. The sidebar's roster here reads it the same way.
 *
 * Read: every .ts and .tsx under the apps' sources. Found as a virtualized list: a call to
 * TanStack Virtual's `useVirtualizer`.
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOTS = ["app/src", "desktop/src", "mobile/src", "extension/src"];
const SKIPPED = new Set(["node_modules", "generated", "dist", "tests"]);
const IS_TEST = /\.(test|spec|probe|fixture)\.tsx?$/;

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

/** The virtualizers in one file that take their scroller from a ref: each one's line and why. */
export function refScrollers(file: string, source: string): string[] {
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const calls: ts.CallExpression[] = [];
  let found = false;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const name = node.expression.getText(tree);
      if (name === "useVirtualizer") calls.push(node);
      if (name === "useScrollParent") found = true;
    }
    node.forEachChild(visit);
  };
  visit(tree);
  return calls.flatMap((call) => {
    const line = tree.getLineAndCharacterOfPosition(call.getStart(tree)).line;
    const at = `${file}:${line + 1}`;
    const options = call.arguments[0];
    const property =
      options && ts.isObjectLiteralExpression(options)
        ? options.properties.find(
            (one) => one.name?.getText(tree) === "getScrollElement",
          )
        : undefined;
    const value =
      property && ts.isPropertyAssignment(property)
        ? property.initializer.getText(tree)
        : "";
    if (/\.current\b/.test(value))
      return [`${at} reads its scroller from a ref`];
    if (!found) return [`${at} has no useScrollParent`];
    return [];
  });
}

test("finds a virtualized list that reads its scroller from a ref, and passes one that finds it", () => {
  const list = (body: string) => refScrollers("list.tsx", body);
  expect(
    list(
      "const v = useVirtualizer({ count, getScrollElement: () => scroller.current });",
    ),
  ).toEqual(["list.tsx:1 reads its scroller from a ref"]);
  expect(
    list(
      "const s = useScrollParent(box); const v = useVirtualizer({ count, getScrollElement: () => props.root.current });",
    ),
  ).toEqual(["list.tsx:1 reads its scroller from a ref"]);
  expect(
    list(
      "const s = useOther(box); const v = useVirtualizer({ count, getScrollElement: () => s });",
    ),
  ).toEqual(["list.tsx:1 has no useScrollParent"]);
  expect(
    list(
      "const scroller = useScrollParent(box); const v = useVirtualizer({ count, getScrollElement: () => scroller });",
    ),
  ).toEqual([]);
});

test("every virtualized list finds its scroller from its own rows", () => {
  const found: string[] = [];
  let lists = 0;
  for (const root of ROOTS)
    for (const file of sourceFiles(root)) {
      const source = readFileSync(join(REPO, file), "utf8");
      if (!/useVirtualizer\(/.test(source)) continue;
      lists++;
      found.push(...refScrollers(file, source));
    }
  expect(found).toEqual([]);
  // The sidebar's roster and Memory's long list, at least: a guard that reads nothing proves nothing.
  expect(lists).toBeGreaterThanOrEqual(2);
});
