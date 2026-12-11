/**
 * The afterAll hooks in the app's and the extension's tests that close something (a browser, a
 * server) with no time of their own: those take the run's test timeout, 5 s in CI's browser jobs,
 * where closing WebKit on a loaded runner took longer and failed a job whose every test had passed
 * (CI run 48636293759). Each must give BROWSER_TEARDOWN_MS (app/tests/browser-teardown.ts) as its
 * second argument.
 *
 *   bun scripts/browser-teardown.ts         lists the hooks that don't
 *   bun scripts/browser-teardown.ts --fix   gives each of them BROWSER_TEARDOWN_MS, importing it
 */
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import ts from "typescript";

const ROOT = join(import.meta.dir, "..");
const SHARED = join(ROOT, "app/tests/browser-teardown.ts");
const NAME = "BROWSER_TEARDOWN_MS";

/** The test files the browser jobs run: the app's and the extension's. */
export function testFiles(root = ROOT): string[] {
  const glob = new Bun.Glob("{app,extension}/tests/**/*.{ts,tsx}");
  return [...glob.scanSync(root)]
    .filter((file) => !file.endsWith(".d.ts"))
    .sort();
}

/** Each afterAll call in `text` that closes something and gives no timeout: where its `)` is. */
export function unbounded(text: string, file = "file.tsx"): number[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: number[] = [];
  const visit = (node: ts.Node) => {
    if (
      ts.isCallExpression(node) &&
      ts.isIdentifier(node.expression) &&
      node.expression.text === "afterAll" &&
      node.arguments.length === 1 &&
      /\.close\(/.test(node.arguments[0]?.getText(source) ?? "")
    ) {
      found.push(node.arguments[0]?.getEnd() ?? 0);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return found;
}

/** `text` with each such hook given BROWSER_TEARDOWN_MS, imported from `from`. */
export function bounded(text: string, file: string, from: string): string {
  const ends = unbounded(text, file).sort((a, b) => b - a);
  if (!ends.length) return text;
  let out = text;
  for (const end of ends)
    out = `${out.slice(0, end)}, ${NAME}${out.slice(end)}`;
  const importLine = [
    "import { ",
    NAME,
    " } from ",
    JSON.stringify(from),
    ";\n",
  ].join("");
  if (!out.includes(importLine)) {
    // After the file's last import, so the import order a formatter keeps is left to it.
    const source = ts.createSourceFile(file, out, ts.ScriptTarget.Latest, true);
    const imports = source.statements.filter(ts.isImportDeclaration);
    const at = imports.at(-1)?.getEnd() ?? 0;
    out = `${out.slice(0, at)}${at ? "\n" : ""}${importLine}${out.slice(at ? at + 1 : 0)}`;
  }
  return out;
}

if (import.meta.main) {
  const fix = process.argv.includes("--fix");
  const left: string[] = [];
  for (const file of testFiles()) {
    const path = join(ROOT, file);
    if (path === SHARED) continue;
    const text = readFileSync(path, "utf8");
    if (!unbounded(text, file).length) continue;
    if (!fix) {
      left.push(file);
      continue;
    }
    let from = relative(dirname(path), SHARED).replace(/\.ts$/, "");
    if (!from.startsWith(".")) from = `./${from}`;
    writeFileSync(path, bounded(text, file, from));
    console.log(`${file}: bounded`);
  }
  if (left.length) {
    console.error(
      `${left.length} afterAll hook(s) close something with no time of their own; run bun scripts/browser-teardown.ts --fix:\n${left.join("\n")}`,
    );
    process.exit(1);
  }
}
