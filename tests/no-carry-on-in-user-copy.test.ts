import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: the way on from a stopped turn is called Continue everywhere a person reads it, one word
 * for one action, as Claude and ChatGPT name it. It was "Carry on" on a cut-off turn and on a
 * hand-back card while OpenBot's note at a limit said Continue, so the same press had two names.
 *
 * Read are the controls and labels a person sees in the web app (also OpenBot Desktop's window),
 * OpenBot Mobile and OpenBot Desktop's own windows: JSX text, the label, aria-label and title
 * attributes, and a short string that is a label on its own. Not read: comments, code names
 * (`carryOn`, `CARRY_ON`), tests, and sentences written for the model, such as "Plan updated.
 * Carry on." and the hand-back message, which tell a Bot what to do and are not shown as controls.
 */
const REPO = join(import.meta.dir, "..");
const SAYS_CARRY_ON = /\bCarry on\b/;
/** A string that is a label on its own: it starts with the words and is short, as a button is. */
const LABEL = /^Carry on\b.{0,30}$/;
const LABEL_ATTRIBUTES = new Set(["label", "aria-label", "title", "spoken"]);

function* files(directory: string): Generator<string> {
  for (const name of readdirSync(directory)) {
    if (["node_modules", "dist", "generated"].includes(name)) continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) yield path;
  }
}

/** Every control or label in a file that says Carry on, as `file:line  text`. */
export function sayingCarryOn(path: string, text: string): string[] {
  const file = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: string[] = [];
  const note = (node: ts.Node, said: string) => {
    const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
    found.push(
      `${relative(REPO, path)}:${line + 1}  ${said.replace(/\s+/g, " ").trim()}`,
    );
  };
  const visit = (node: ts.Node) => {
    if (ts.isJsxText(node) && SAYS_CARRY_ON.test(node.text)) {
      note(node, node.text);
    } else if (
      ts.isJsxAttribute(node) &&
      LABEL_ATTRIBUTES.has(node.name.getText(file)) &&
      node.initializer &&
      ts.isStringLiteral(node.initializer) &&
      SAYS_CARRY_ON.test(node.initializer.text)
    ) {
      note(node, node.initializer.text);
      return;
    } else if (
      (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) &&
      LABEL.test(node.text.trim())
    ) {
      note(node, node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

test("no control or label a person reads says Carry on: it is Continue", () => {
  const found = ["app/src", "mobile/src", "desktop/src"].flatMap((root) =>
    [...files(join(REPO, root))].flatMap((path) =>
      sayingCarryOn(path, readFileSync(path, "utf8")),
    ),
  );
  expect(found).toEqual([]);
});

test("the scan finds a button, a label and a short label string, and passes over text for the model", () => {
  const sample = [
    "const a = <Button onClick={go}>",
    "  Carry on",
    "</Button>;",
    'const b = <Capsule label="Carry on without it" />;',
    'const c = "Carry on without it";',
    "// Carry on in a comment is not shown.",
    'const d = "Plan updated. Carry on.";',
    'const e = "They handed control back to you. Carry on with the task now, and say what you do next.";',
    "const f = <Button onClick={go}>Continue</Button>;",
  ].join("\n");
  expect(sayingCarryOn(join(REPO, "sample.tsx"), sample)).toEqual([
    "sample.tsx:2  Carry on",
    "sample.tsx:4  Carry on without it",
    "sample.tsx:5  Carry on without it",
  ]);
});
