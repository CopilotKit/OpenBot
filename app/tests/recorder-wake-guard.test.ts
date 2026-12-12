import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: no page of the app asks the Recorder in this browser on a timer.
 *
 * Every message a page sends the Recorder (`externally_connectable`, src/lib/recorder/bridge.ts) is an event that
 * starts its service worker, and Chrome stops an idle one after 30 s. A page that asks every 30 s or more often keeps it
 * running all day, in every browser with OpenBot open, recording or not. `recorderHereQueryOptions` did that: its idle
 * poll was 30 s. It was never wired up, and is gone. The Browser button reads what the Recorder is doing from the
 * server, which the Recorder reports to itself.
 *
 * Read is the app's own code (app/src, not the generated client). Found is each timer whose work calls something the
 * file imports from the bridge: a query's `refetchInterval` beside a `queryFn` that does, and a `setInterval` or
 * `setTimeout` whose callback does. {@link EXPECTED} lists the ones that are right, with their reason; one no longer
 * found fails too, so the list stays what the code does.
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOT = "app/src";
const SKIPPED = new Set(["node_modules", "generated", "dist", "tests"]);

type Hit = { file: string; name: string };

const EXPECTED: (Hit & { why: string })[] = [
  {
    file: "app/src/lib/recorder/queries.ts",
    name: "recorderConnectWaitQueryOptions",
    why: "asks every second only while a connect waits for the person on the Recorder's Connect page, at most CONFIRM_WINDOW_MS",
  },
];

function* sources(path: string): Generator<string> {
  for (const name of readdirSync(join(REPO, path))) {
    if (SKIPPED.has(name)) continue;
    const child = join(path, name);
    if (statSync(join(REPO, child)).isDirectory()) yield* sources(child);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) yield child;
  }
}

/** The values a file imports from the Recorder bridge. */
function bridgeNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement)) continue;
    const from = (statement.moduleSpecifier as ts.StringLiteral).text;
    if (!/(^|\/)recorder\/bridge$|^\.\/bridge$/.test(from)) continue;
    if (statement.importClause?.isTypeOnly) continue;
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements)
      if (!element.isTypeOnly) names.add(element.name.text);
  }
  return names;
}

function mentions(node: ts.Node, names: Set<string>): boolean {
  let found = false;
  const visit = (child: ts.Node) => {
    if (found) return;
    if (ts.isIdentifier(child) && names.has(child.text)) found = true;
    else ts.forEachChild(child, visit);
  };
  visit(node);
  return found;
}

/** The exported or declared name a node sits in, for the report. */
function enclosingName(node: ts.Node): string {
  for (let at: ts.Node | undefined = node; at; at = at.parent) {
    if (ts.isVariableDeclaration(at) && ts.isIdentifier(at.name))
      return at.name.text;
    if (ts.isFunctionDeclaration(at) && at.name) return at.name.text;
  }
  return "(top level)";
}

export function timedRecorderAsks(file: string, text: string): Hit[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const names = bridgeNames(source);
  if (names.size === 0) return [];
  const hits: Hit[] = [];
  const property = (object: ts.ObjectLiteralExpression, key: string) =>
    object.properties.find(
      (p) =>
        (ts.isPropertyAssignment(p) || ts.isMethodDeclaration(p)) &&
        p.name.getText(source) === key,
    );
  const visit = (node: ts.Node) => {
    if (ts.isObjectLiteralExpression(node)) {
      const interval = property(node, "refetchInterval");
      const work = property(node, "queryFn");
      const never =
        interval &&
        ts.isPropertyAssignment(interval) &&
        interval.initializer.kind === ts.SyntaxKind.FalseKeyword;
      if (interval && work && !never && mentions(work, names))
        hits.push({ file, name: enclosingName(node) });
    }
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      (node.expression.text === "setInterval" ||
        node.expression.text === "setTimeout") &&
      node.arguments[0] &&
      mentions(node.arguments[0], names)
    )
      hits.push({ file, name: enclosingName(node) });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

test("only a connect waiting on the Recorder's own page asks the Recorder on a timer", () => {
  const found: Hit[] = [];
  for (const file of sources(ROOT))
    found.push(
      ...timedRecorderAsks(
        relative(REPO, join(REPO, file)),
        readFileSync(join(REPO, file), "utf8"),
      ),
    );
  expect(found).toEqual(EXPECTED.map(({ file, name }) => ({ file, name })));
});

test("the guard finds a Browser button that polls the Recorder, as the idle 30 s poll did", () => {
  const polling = `
    import { queryOptions } from "@tanstack/react-query";
    import { findRecorderHere } from "./bridge";
    export const recorderHereQueryOptions = (ids: string[]) =>
      queryOptions({
        queryKey: ["recorder", "here"],
        queryFn: () => findRecorderHere(ids),
        refetchInterval: () => 30_000,
      });
    export const looped = () => setInterval(() => void findRecorderHere([]), 30_000);
  `;
  expect(timedRecorderAsks("app/src/lib/recorder/queries.ts", polling)).toEqual(
    [
      {
        file: "app/src/lib/recorder/queries.ts",
        name: "recorderHereQueryOptions",
      },
      { file: "app/src/lib/recorder/queries.ts", name: "looped" },
    ],
  );
  // A server read in the same file is not the Recorder's.
  const server = `
    import { askConnectWait } from "./bridge";
    export const list = queryOptions({ queryFn: () => listRecordings(), refetchInterval: 10_000 });
  `;
  expect(timedRecorderAsks("app/src/lib/recorder/queries.ts", server)).toEqual(
    [],
  );
});
