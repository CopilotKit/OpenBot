/**
 * EVERY RETRY IN OPENBOT'S TYPESCRIPT WAITS A RANDOM TIME: the web app, OpenBot Mobile, OpenBot
 * Desktop's window, the management agent, shared code and CI scripts.
 *
 * The backend has held its TypeScript to this since 12 Dec 2026 (its server/tests/retry-jitter-guard
 * .test.ts); OpenBot had no such guard until 14 Dec 2026, and its clients are the ones that come back
 * together: every open page and phone reconnects to the same server after the same outage. A wait
 * that doubles on a fixed beat (1, 2, 4 s), or steps through a fixed table, sends them all back in
 * the same second. The leaders draw each wait at random (scripts/retry-jitter-scan.ts names them).
 *
 * Flagged, unless the function it is in (or, for a callback, the function that passed it) draws at random
 * (`Math.random()`, `crypto.getRandomValues`, or a call or parameter named for jitter, a spread or a
 * random draw):
 * - `exponential`: `2 ** n` or `Math.pow(2, n)`;
 * - `doubling-wait`: a wait doubled by hand (`wait = Math.min(wait * 2, cap)`, `delay *= 2`);
 * - `fixed-retry-wait`: a wait read from a constant named for a retry or backoff (`RETRY_MS`,
 *   `NEWS_RETRY_DELAYS_MS[failures]`, `BACKOFF_MAX_MS`) inside a wait call or a table of waits.
 *
 * A wait that must stay exact says so on one of the three lines before it, as a comment:
 * `exact-wait: <why, four words or more>`; one drawn at random elsewhere says
 * `jittered: <where, four words or more>`. Exponentials that are not waits (a unit table, a binary
 * format) say `not-a-wait: <what, four words or more>`.
 *
 * Not read: tests, declaration files, and the browser Recorder extension (out of scope for OpenBot,
 * David, 8 Dec 2026).
 *
 * ci-reads: ** (every tracked TypeScript file, found by git ls-files)
 */
import { readFileSync } from "node:fs";
import ts from "typescript";
import type { Finding } from "./retry-jitter-scan";

const MARKER = /\/\/\s*(?:exact-wait|jittered|not-a-wait):\s*(.*)$/;
const WAIT_NAME =
  /wait|delay|backoff|sleep|pause|interval|retry|ceiling|gap|nap/i;
const RETRY_CONSTANT = /^[A-Z0-9_]*(RETRY|BACKOFF|RECONNECT|REOPEN)[A-Z0-9_]*$/;
const RANDOM =
  /Math\.random\(|getRandomValues|randomInt|\bjitter|Jitter|\bspread\b|\brandom\b/;
const WAITS = new Set([
  "setTimeout",
  "setInterval",
  "sleep",
  "pause",
  "wait",
  "delay",
  "waitMs",
]);

export function isTypeScriptRead(file: string): boolean {
  if (!/\.(ts|tsx|mts)$/.test(file) || /\.d\.ts$/.test(file)) return false;
  if (/(^|\/)(node_modules|dist|build|vendor|fixtures)\//.test(file))
    return false;
  if (/^extension\//.test(file)) return false;
  if (/(^|\/)(tests?|__tests__|e2e|test-support|support)\//.test(file))
    return false;
  return !/\.(test|spec|e2e)\.(ts|tsx|mts)$/.test(file);
}

function isTwo(node: ts.Node): boolean {
  return ts.isNumericLiteral(node) && Number(node.text) === 2;
}

export function scanTypeScript(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines = text.split("\n");
  const found: Finding[] = [];
  const lineOf = (node: ts.Node) =>
    source.getLineAndCharacterOfPosition(node.getStart(source)).line;
  /** Whether any function around `node` (or the file, outside any function) draws at random. */
  // Only the innermost named function counts, with any callbacks inside it (a setTimeout's arrow
  // reads the function that scheduled it): one jitter call anywhere in a large component must not
  // excuse every other wait in it.
  const drawsAtRandom = (node: ts.Node): boolean => {
    for (let at: ts.Node | undefined = node.parent; at; at = at.parent)
      if (ts.isFunctionLike(at) || ts.isClassLike(at)) {
        if (RANDOM.test(at.getText(source))) return true;
        const isCallback =
          (ts.isArrowFunction(at) || ts.isFunctionExpression(at)) &&
          ts.isCallExpression(at.parent);
        if (!isCallback) return false;
      }
    return RANDOM.test(text);
  };
  const statementLine = (node: ts.Node): number => {
    let at: ts.Node = node;
    while (at.parent && !ts.isSourceFile(at.parent)) {
      if (ts.isStatement(at) && !ts.isBlock(at)) break;
      at = at.parent;
    }
    return lineOf(at);
  };
  const add = (node: ts.Node, kind: string) => {
    if (drawsAtRandom(node)) return;
    const line = lineOf(node);
    for (const from of new Set([line, statementLine(node)]))
      for (let at = from; at >= Math.max(0, from - 3); at--) {
        const match = MARKER.exec(lines[at] ?? "");
        if (!match) continue;
        if ((match[1] ?? "").trim().split(/\s+/).filter(Boolean).length >= 4)
          return;
        found.push({
          file,
          line: at + 1,
          kind: "exact-wait-without-a-reason",
          text: (lines[at] ?? "").trim().slice(0, 100),
        });
        return;
      }
    found.push({
      file,
      line: line + 1,
      kind,
      text: (lines[line] ?? "").trim().slice(0, 100),
    });
  };
  const seen = new Set<ts.Node>();
  const visit = (node: ts.Node): void => {
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.AsteriskAsteriskToken &&
      isTwo(node.left)
    )
      add(node, "exponential");
    if (
      ts.isCallExpression(node) &&
      ts.isPropertyAccessExpression(node.expression) &&
      node.expression.getText(source) === "Math.pow" &&
      node.arguments[0] &&
      isTwo(node.arguments[0])
    )
      add(node, "exponential");
    if (
      ts.isBinaryExpression(node) &&
      ts.isIdentifier(node.left) &&
      WAIT_NAME.test(node.left.text)
    ) {
      const name = node.left.text;
      const doubles =
        (node.operatorToken.kind === ts.SyntaxKind.AsteriskEqualsToken &&
          isTwo(node.right)) ||
        (node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
          new RegExp(
            `\\b${name}\\s*\\*\\s*2\\b|\\b2\\s*\\*\\s*${name}\\b`,
          ).test(node.right.getText(source)));
      if (doubles) add(node, "doubling-wait");
    }
    // A retry constant read inside a wait call, or indexed as a table of waits.
    if (
      ts.isIdentifier(node) &&
      RETRY_CONSTANT.test(node.text) &&
      !seen.has(node) &&
      !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)
    ) {
      const indexed =
        ts.isElementAccessExpression(node.parent) &&
        node.parent.expression === node;
      let inWait = false;
      for (let at: ts.Node | undefined = node.parent; at; at = at.parent) {
        if (ts.isFunctionLike(at)) break;
        if (ts.isCallExpression(at)) {
          const callee = at.expression;
          const name = ts.isIdentifier(callee)
            ? callee.text
            : ts.isPropertyAccessExpression(callee)
              ? callee.name.text
              : "";
          if (WAITS.has(name)) {
            inWait = true;
            break;
          }
        }
      }
      if (indexed || inWait) {
        seen.add(node);
        add(node, "fixed-retry-wait");
      }
    }
    node.forEachChild(visit);
  };
  visit(source);
  return found.sort((a, b) => a.line - b.line);
}

/** Every finding in the tracked TypeScript of a checkout. */
export function scanTypeScriptRepository(root: string): Finding[] {
  const listed = Bun.spawnSync(["git", "-C", root, "ls-files", "-z"]);
  if (listed.exitCode !== 0)
    throw new Error(`git ls-files failed in ${root}: ${listed.stderr}`);
  const found: Finding[] = [];
  for (const file of listed.stdout.toString().split("\0").filter(Boolean)) {
    if (!isTypeScriptRead(file)) continue;
    let text: string;
    try {
      text = readFileSync(`${root}/${file}`, "utf8");
    } catch {
      continue;
    }
    found.push(...scanTypeScript(file, text));
  }
  return found;
}

if (import.meta.main) {
  const root = new URL("..", import.meta.url).pathname;
  const found = scanTypeScriptRepository(root);
  for (const { file, line, kind, text } of found)
    console.log(`${file}:${line} ${kind}: ${text}`);
  console.log(`${found.length} unjittered wait(s).`);
  process.exit(found.length > 0 ? 1 : 0);
}
