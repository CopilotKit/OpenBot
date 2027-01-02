import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// It reads the app's source tree, which grows (scripts/test-timeouts.ts).
setDefaultTimeout(30_000);

/**
 * GUARD: A GATE READS A QUERY THROUGH `readSettled`, AND NEVER ASKS AGAIN BECAUSE IT IS NOT READY.
 *
 * Found on the 1.5 branch, 2 January 2027: a failed read of the coordinator hid the Routines list and
 * the page asked the server for it, and for the reads beside it, about every 10 ms for as long as it
 * failed (tests/failed-read-no-storm.test.tsx). A gate read the query's `isPending`; asking a failed
 * read again with nothing to show turns it back to `pending` ("a query can be in pending state
 * without actually fetching data", and `status` is about the data while `fetchStatus` is about the
 * queryFn: https://tanstack.com/query/v5/docs/framework/react/guides/queries, read 2 January 2027),
 * so the gate closed, its reader went, the read failed again, the gate opened, a new reader asked on
 * mount (`retryOnMount`), and round again.
 *
 * So a gate, a guard or a "ready" helper reads the query through `readSettled` / `readFailed`
 * (lib/settled-read.ts): once answered or failed it stays so while the read is asked again. Two
 * rules, over app/src and mobile/src:
 *
 * 1. A gate's answer (a variable or property named ready, settled, loaded, decided, answered or
 *    known, or ending so) or a hook's "not yet" (`if (…) return`, `return undefined` or
 *    `return null` inside a `use…` function) never reads `.isPending` or compares `.status` with
 *    "pending" on a read the file binds from `useQuery` / `useInfiniteQuery` (and their Suspense
 *    kin). A mutation's `isPending` is "saving", not readiness, and isn't read. A page's own
 *    placeholder, which shows its failure from `.error` (TanStack clears `error` while it asks a
 *    failed read again, so on `readSettled` such a page would draw neither placeholder nor failure
 *    for that moment), says so beside it: `// not a gate: <why>`.
 * 2. An effect that asks the server again (`refetch`, `refetchQueries`, `invalidateQueries`,
 *    `fetchQuery`, `prefetchQuery`, `ensureQueryData`, `resetQueries`) never runs on a read's
 *    readiness (`isPending`, `status`, `isError`, `error`, `ready`, `settled` …) unless it is the
 *    read's own planned retry, said beside it: `// planned retry: <why>`.
 *
 * WHAT IT CAN'T CATCH. A component's own render branch or `pending` placeholder
 * (`if (read.isPending) return <Skeleton/>`, the pattern TanStack's docs show, which at worst blinks
 * while a failed read is asked again, and which the shared `retryOnMount` rule keeps from looping); a
 * read handed through a parameter, a `useQueries` list or another hook, or kept under another name
 * (`{ pending: q.isPending }` under a name outside the list); readiness worked out in another file
 * and passed in; a gate that reads `fetchStatus` or `isLoading` alone; and an effect whose deps
 * name none of the readiness words. The shared `retryOnMount` rule (query-client.ts) is what stops the loop those leave, and
 * tests/failed-read-no-storm.test.tsx counts the reads of a real page.
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOTS = ["app/src", "mobile/src"];
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "generated",
  "dist",
  "tests",
  "__tests__",
]);
const IS_SOURCE = /\.tsx?$/;
const IS_TEST = /\.(test|spec|probe)\.tsx?$/;
const MARKER = "planned retry:";

/*
 * A gate's answer: whether what it guards may be drawn or acted on. Not `pending`: that is a page's
 * placeholder, drawn until its read is in, beside its own failure from `.error` (see the note on
 * render branches below).
 */
const READINESS_NAME =
  /^(ready|settled|loaded|decided|answered|known)$|(Ready|Settled|Loaded|Decided|Answered|Known)$/;
const NOT_A_GATE = "not a gate:";
/*
 * What turns over as a failed read is asked again. Not `isFetching` (an effect that waits while a
 * request is in flight is not asking because of it) and not `known` (often "the organization is
 * known", not a read's state).
 */
const READINESS_DEP =
  /^(isPending|status|isError|isSuccess|isLoading|error|errorUpdatedAt|fetchStatus|ready|settled|loaded|decided|answered|pending)$/;
const ASKS_AGAIN = new Set([
  "refetch",
  "refetchQueries",
  "invalidateQueries",
  "fetchQuery",
  "prefetchQuery",
  "ensureQueryData",
  "resetQueries",
]);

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

export type Finding = {
  file: string;
  line: number;
  rule: "pending" | "effect";
};

/** The name of the function a node sits in, if it has one. */
function enclosingFunctionName(node: ts.Node): string | undefined {
  for (let at = node.parent; at; at = at.parent) {
    if (ts.isFunctionDeclaration(at)) return at.name?.text;
    if (
      (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) &&
      ts.isVariableDeclaration(at.parent) &&
      ts.isIdentifier(at.parent.name)
    )
      return at.parent.name.text;
    if (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) return undefined;
  }
  return undefined;
}

/** The name a readiness value is given, where the node is (part of) one. */
function readinessHolder(node: ts.Node): boolean {
  for (let at: ts.Node = node; at.parent; at = at.parent) {
    const parent = at.parent;
    if (
      (ts.isVariableDeclaration(parent) || ts.isPropertyAssignment(parent)) &&
      parent.initializer === at
    )
      return (
        (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name)) &&
        READINESS_NAME.test(parent.name.text)
      );
    if (
      ts.isBlock(parent) ||
      ts.isSourceFile(parent) ||
      ts.isArrowFunction(parent) ||
      ts.isFunctionExpression(parent)
    )
      return false;
  }
  return false;
}

/** Whether the node is in the condition of an `if` that returns nothing: a hook saying "not yet". */
function notYetReturn(node: ts.Node): boolean {
  for (let at: ts.Node = node; at.parent; at = at.parent) {
    const parent = at.parent;
    if (ts.isIfStatement(parent) && parent.expression === at) {
      const then = ts.isBlock(parent.thenStatement)
        ? parent.thenStatement.statements[0]
        : parent.thenStatement;
      if (!then || !ts.isReturnStatement(then)) return false;
      // A hook that answers "not yet": nothing, undefined or null.
      if (!/^use[A-Z]/.test(enclosingFunctionName(parent) ?? "")) return false;
      const value = then.expression;
      return (
        !value ||
        (ts.isIdentifier(value) && value.text === "undefined") ||
        value.kind === ts.SyntaxKind.NullKeyword
      );
    }
    if (ts.isBlock(parent) || ts.isSourceFile(parent)) return false;
  }
  return false;
}

/** The names a file binds to a read: `useQuery(…)`, `useInfiniteQuery(…)` and their kin. */
function queryNames(source: ts.SourceFile): Set<string> {
  const names = new Set<string>();
  const visit = (node: ts.Node) => {
    if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      ts.isCallExpression(node.initializer) &&
      ts.isIdentifier(node.initializer.expression) &&
      /^use(Suspense)?(Infinite)?Query$/.test(node.initializer.expression.text)
    )
      names.add(node.name.text);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return names;
}

/** What a `.isPending` / `.status` is read on: `read` in `read.isPending`, `a.b` in `a.b.isPending`. */
function subject(node: ts.PropertyAccessExpression): string {
  return node.expression.getText();
}

/** Every place a file breaks either rule. */
export function gateFindings(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines = text.split("\n");
  const lineOf = (node: ts.Node) =>
    source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
  const markedAt = (node: ts.Node, marker = MARKER): boolean => {
    const start = lineOf(node) - 1;
    const near = lines.slice(Math.max(0, start - 3), start + 1).join("\n");
    return near.includes(marker);
  };
  const queries = queryNames(source);
  const findings: Finding[] = [];

  const pendingRead = (node: ts.Node): boolean => {
    if (
      ts.isPropertyAccessExpression(node) &&
      node.name.text === "isPending" &&
      queries.has(subject(node))
    )
      return true;
    if (
      ts.isBinaryExpression(node) &&
      (node.operatorToken.kind === ts.SyntaxKind.EqualsEqualsEqualsToken ||
        node.operatorToken.kind === ts.SyntaxKind.ExclamationEqualsEqualsToken)
    ) {
      const [left, right] = [node.left, node.right];
      const status = ts.isPropertyAccessExpression(left)
        ? left
        : ts.isPropertyAccessExpression(right)
          ? right
          : undefined;
      const literal = ts.isStringLiteral(left)
        ? left
        : ts.isStringLiteral(right)
          ? right
          : undefined;
      return (
        status !== undefined &&
        status.name.text === "status" &&
        literal?.text === "pending" &&
        queries.has(subject(status))
      );
    }
    return false;
  };

  const depNames = (deps: ts.Expression): string[] =>
    ts.isArrayLiteralExpression(deps)
      ? deps.elements.map((element) =>
          ts.isPropertyAccessExpression(element)
            ? element.name.text
            : ts.isIdentifier(element)
              ? element.text
              : "",
        )
      : [];

  const asksAgain = (body: ts.Node): boolean => {
    let found = false;
    const visit = (node: ts.Node) => {
      if (found) return;
      if (ts.isCallExpression(node)) {
        const callee = node.expression;
        const name = ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : ts.isIdentifier(callee)
            ? callee.text
            : "";
        if (ASKS_AGAIN.has(name)) {
          found = true;
          return;
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(body);
    return found;
  };

  const visit = (node: ts.Node) => {
    if (
      pendingRead(node) &&
      (readinessHolder(node) || notYetReturn(node)) &&
      !markedAt(node, NOT_A_GATE)
    )
      findings.push({ file, line: lineOf(node), rule: "pending" });
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      /^use(Layout)?Effect$/.test(node.expression.text) &&
      node.arguments.length >= 2
    ) {
      const [body, deps] = node.arguments;
      if (
        body &&
        deps &&
        depNames(deps).some((name) => READINESS_DEP.test(name)) &&
        asksAgain(body) &&
        !markedAt(node)
      )
        findings.push({ file, line: lineOf(node), rule: "effect" });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return findings;
}

/**
 * Gates outside the change that brought this guard, by file and how many. The list only shrinks: a
 * file with more fails, and so does one with fewer until its count here is lowered.
 */
const NOT_YET: Record<string, number> = {};

test("every gate reads its query through readSettled, and no effect asks again because a read is not ready", () => {
  const files = ROOTS.flatMap((root) => [...sourceFiles(root)]);
  // The guard reads what it guards.
  expect(files.length).toBeGreaterThanOrEqual(500);
  const found: Record<string, number> = {};
  const where: string[] = [];
  for (const file of files)
    for (const finding of gateFindings(
      file,
      readFileSync(join(REPO, file), "utf8"),
    )) {
      found[file] = (found[file] ?? 0) + 1;
      where.push(`${finding.file}:${finding.line} ${finding.rule}`);
    }
  // Read the query through `readSettled` / `readFailed` (lib/settled-read.ts); an effect that is
  // the read's own retry says so beside it: `// planned retry: <why>`.
  expect({ found, where }).toEqual({ found: NOT_YET, where: [] });
});

test("the scan tells a settled gate from one that reads isPending", () => {
  const findings = gateFindings(
    "app/src/example.tsx",
    [
      // 1: the reads.
      "const read = useQuery(options); const others = useInfiniteQuery(more);",
      // 2: a ready value from isPending.
      "const ready = !read.isPending;",
      // 3: the same through readSettled.
      "const settled = readSettled(read);",
      // 4: a mutation's isPending is saving, not readiness.
      "const save = useMutation(options); const loaded = save.isPending;",
      // 5-7: a hook that says "not yet" from status.
      "function useThing() {",
      '  if (read.status === "pending") return null;',
      "}",
      // 8: a component's own render branch is not read.
      "function Thing() { if (read.isPending) return <Skeleton />; }",
      // 9: an effect that asks again on readiness.
      "useEffect(() => { if (!ready) void read.refetch(); }, [ready]);",
      // 10-11: the read's own planned retry, said beside it.
      "// planned retry: doubles after each failure.",
      "useEffect(() => { void read.refetch(); }, [status]);",
      // 12: an effect on something else.
      "useEffect(() => { void read.refetch(); }, [agentId]);",
      // 13: a gate's answer, returned.
      "return { ready: !others.isPending };",
      // 14: a page's placeholder is not a gate.
      "return { pending: others.isPending };",
      // 15: a status that is not a read's.
      'const decided = person.status === "pending";',
      // 16-17: a page's own, said beside it.
      "// not a gate: the page shows its failure from `.error`.",
      "const loaded = !read.isPending;",
      // 18-20: a hook whose effect waits for the read says "not yet" from isPending.
      "function useOnce() {",
      "  if (read.isPending) return;",
      "}",
    ].join("\n"),
  );
  expect(findings.map((finding) => `${finding.line}: ${finding.rule}`)).toEqual(
    ["2: pending", "6: pending", "9: effect", "13: pending", "19: pending"],
  );
});
