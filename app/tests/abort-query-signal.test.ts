import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// It reads the app's source tree, which grows (scripts/test-timeouts.ts).
setDefaultTimeout(30_000);

/**
 * GUARD: EVERY READ HANDS ITS SIGNAL TO THE REQUEST IT MAKES, OR SAYS WHY NOT.
 *
 * TanStack Query gives every read an AbortSignal and aborts it when the read is no longer wanted:
 * its screen closed, its key changed, or it was asked again while loading. "if you consume the
 * `AbortSignal`, the Promise will be cancelled"; a read that doesn't runs on after its screen has
 * gone (https://tanstack.com/query/latest/docs/framework/react/guides/query-cancellation, read 1
 * January 2027). Each request it makes holds one of the page's places (`REQUESTS_AT_ONCE` in
 * lib/client.ts) until answered, so a page left while its reads load keeps the next page's reads
 * waiting behind them; and a read that ends as the page goes ends in a network failure, not as the
 * cancellation the app knows not to report (lib/cancelled-reads.ts).
 *
 * Found on staging, 1 January 2027, in WebKit: the Bots' attention and the Tasks list's reads took no
 * signal, and leaving /settings/teams while they loaded raised errors.
 *
 * So every `queryFn` in the app takes its context's `signal` and uses it (passes it to the generated
 * client, to `client`, or to a helper that does), or passes its whole context on, or says beside it
 * why not: `// no request: <why>` for a read that asks no server (OpenBot Desktop's own state, a value
 * kept in the page), or `// signal not taken: <why>`.
 *
 * Not read: the generated clients (whose own `get*QueryOptions` no screen uses), tests, comments.
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOTS = ["app/src"];
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "generated",
  "dist",
  "tests",
  "__tests__",
]);
const IS_SOURCE = /\.tsx?$/;
const IS_TEST = /\.(test|spec|probe)\.tsx?$/;
const MARKERS = ["no request:", "signal not taken:"];

function* sourceFiles(path: string): Generator<string> {
  const full = join(REPO, path);
  const found = statSync(full, { throwIfNoEntry: false });
  if (!found) return;
  if (!found.isDirectory()) {
    if (IS_SOURCE.test(path) && !IS_TEST.test(path)) yield path;
    return;
  }
  for (const name of readdirSync(full)) {
    if (SKIPPED_DIRECTORIES.has(name)) continue;
    yield* sourceFiles(join(path, name));
  }
}

export type Read = { file: string; line: number; passes: boolean };

/** Whether `name` is read anywhere in `body` (not where it is declared). */
function used(body: ts.Node, name: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (
      ts.isIdentifier(node) &&
      node.text === name &&
      !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

/** Whether the context `name` stands for is used for its signal: `.signal`, or handed on whole. */
function contextUsed(body: ts.Node, name: string): boolean {
  let found = false;
  const visit = (node: ts.Node) => {
    if (found) return;
    if (
      ts.isPropertyAccessExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === name &&
      node.name.text === "signal"
    ) {
      found = true;
      return;
    }
    // Handed on whole: an argument, or spread into one.
    if (
      ts.isIdentifier(node) &&
      node.text === name &&
      (ts.isCallExpression(node.parent) ||
        ts.isSpreadAssignment(node.parent) ||
        ts.isSpreadElement(node.parent))
    ) {
      found = true;
      return;
    }
    ts.forEachChild(node, visit);
  };
  visit(body);
  return found;
}

/** Whether a read's function takes its context's signal and uses it. */
function takesSignal(
  fn: ts.SignatureDeclaration & { body?: ts.Node },
): boolean {
  const first = fn.parameters[0];
  if (!first || !fn.body) return false;
  if (ts.isIdentifier(first.name)) return contextUsed(fn.body, first.name.text);
  if (ts.isObjectBindingPattern(first.name))
    return first.name.elements.some((element) => {
      const property = element.propertyName ?? element.name;
      return (
        ts.isIdentifier(property) &&
        property.text === "signal" &&
        ts.isIdentifier(element.name) &&
        used(fn.body as ts.Node, element.name.text)
      );
    });
  return false;
}

/** Every `queryFn` a file writes, and whether each takes its signal or says why not. */
export function queryReads(file: string, text: string): Read[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines = text.split("\n");
  const markedAt = (node: ts.Node): boolean => {
    const start = source.getLineAndCharacterOfPosition(
      node.getStart(source),
    ).line;
    const near = lines.slice(Math.max(0, start - 3), start + 1).join("\n");
    return MARKERS.some((marker) => near.includes(marker));
  };
  /** A function the file declares by this name: `function f(…)` or `const f = (…) =>`. */
  const declared = (name: string): ts.SignatureDeclaration | undefined => {
    let found: ts.SignatureDeclaration | undefined;
    const visit = (node: ts.Node) => {
      if (found) return;
      if (ts.isFunctionDeclaration(node) && node.name?.text === name)
        found = node;
      else if (
        ts.isVariableDeclaration(node) &&
        ts.isIdentifier(node.name) &&
        node.name.text === name &&
        node.initializer &&
        (ts.isArrowFunction(node.initializer) ||
          ts.isFunctionExpression(node.initializer))
      )
        found = node.initializer;
      else ts.forEachChild(node, visit);
    };
    visit(source);
    return found;
  };
  const reads: Read[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isPropertyAssignment(node) || ts.isMethodDeclaration(node)) &&
      ts.isIdentifier(node.name) &&
      node.name.text === "queryFn"
    ) {
      const value = ts.isPropertyAssignment(node) ? node.initializer : node;
      let passes = false;
      if (
        ts.isArrowFunction(value) ||
        ts.isFunctionExpression(value) ||
        ts.isMethodDeclaration(value)
      )
        passes = takesSignal(value);
      else if (ts.isIdentifier(value)) {
        const fn = declared(value.text);
        passes = fn !== undefined && takesSignal(fn);
      }
      // `queryFn: skipToken` and the like ask nothing.
      if (ts.isIdentifier(value) && value.text === "skipToken") passes = true;
      reads.push({
        file,
        line:
          source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
        passes: passes || markedAt(node),
      });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reads;
}

/**
 * Reads that still drop their signal, by file, and how many: files outside the change that brought
 * this guard. The list only shrinks: a file with more fails, and so does one with fewer until its
 * count here is lowered.
 */
const NOT_YET: Record<string, number> = {
  "app/src/components/channels/conversation-gone.tsx": 1,
  "app/src/components/manage/plugin-page.tsx": 1,
  "app/src/components/plugins/account-mode-dialog.tsx": 1,
  "app/src/lib/recorder/queries.ts": 3,
  "app/src/routes/_authed/_app/bot.tsx": 1,
};

test("every read in the app hands its signal to the request it makes, or says why not", () => {
  const reads = ROOTS.flatMap((root) =>
    [...sourceFiles(root)].flatMap((file) =>
      queryReads(file, readFileSync(join(REPO, file), "utf8")),
    ),
  );
  // The guard reads what it guards: the app's reads are all found.
  expect(reads.length).toBeGreaterThanOrEqual(200);
  const dropped: Record<string, number> = {};
  for (const read of reads)
    if (!read.passes) dropped[read.file] = (dropped[read.file] ?? 0) + 1;
  // Each entry is a file and how many of its reads drop their signal. Take `{ signal }` and pass it
  // on (`{ signal, fallback }` to the generated client or `client`), or say beside it
  // `// no request: <why>`.
  expect(dropped).toEqual(NOT_YET);
});

test("the scan tells a read that passes its signal on from one that drops it", () => {
  const reads = queryReads(
    "app/src/example.ts",
    [
      // 1: passes it on.
      "queryOptions({ queryFn: ({ signal }) => getBot(o, id, { signal }) });",
      // 2: takes none.
      "queryOptions({ queryFn: () => getBot(o, id, {}) });",
      // 3: takes it and drops it.
      "queryOptions({ queryFn: ({ signal }) => getBot(o, id, {}) });",
      // 4: the whole context, its signal read.
      "queryOptions({ queryFn: (context) => getBot(o, id, { signal: context.signal }) });",
      // 5: the whole context, handed on.
      "queryOptions({ queryFn: (context) => everyBot(context) });",
      // 6: the context, only its key read.
      "queryOptions({ queryFn: (context) => getBot(o, context.queryKey[1], {}) });",
      // 7-8: no request, said beside it.
      "// no request: OpenBot Desktop's own state.",
      'queryOptions({ queryFn: () => invokeDesktop("status") });',
      // 9-10: a named function that takes the context, and one that takes nothing.
      "async function loads(context) { return getBot(o, id, { signal: context.signal }); }",
      "queryOptions({ queryFn: loads });",
      "async function bare() { return getBot(o, id, {}); }",
      "queryOptions({ queryFn: bare });",
    ].join("\n"),
  );
  expect(reads.map((read) => `${read.line}: ${read.passes}`)).toEqual([
    "1: true",
    "2: false",
    "3: false",
    "4: true",
    "5: true",
    "6: false",
    "8: true",
    "10: true",
    "12: false",
  ]);
});
