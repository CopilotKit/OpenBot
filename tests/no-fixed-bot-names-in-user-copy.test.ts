import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: no text a person reads names a Bot by a fixed name. A placeholder, an example or a preview
 * that says "@Assistant", "General Assistant" or "the Sales Bot" names a Bot the person may not
 * have, or one of several with that name, so they can't tell which it means. Such text names one of
 * the person's own Bots (`useExampleBot`, or the roster a screen already has), or no Bot at all
 * ("a Bot"). See .claude/skills/openbot-copy.
 *
 * Read are the string literals, template text and JSX text of the app, the desktop window, OpenBot
 * Mobile and the shared modules. Not read: comments, types, imports, log calls, tests, the code
 * generated from the API spec, and OpenBot Mobile's development-only gallery.
 */
const REPO = join(import.meta.dir, "..");

/**
 * An `@` mention of a fixed name ("@Assistant"; "@Name", which stands for any name, is not one),
 * the name OpenBot gives each person's first Bot, or a made-up Bot named in a sentence ("the Sales
 * Bot").
 */
const FIXED_BOT =
  /@(?!Name\b)[A-Z][A-Za-z]*\b|\bGeneral Assistant\b|\bthe [A-Z]\w+ Bot\b/;

/** Calls whose arguments are written to a log, never shown. */
const LOGGING =
  /^(console\.\w+|log|logger\.\w+|this\.log|options\.log|note|once)$/;

/**
 * Never shown to a person: the client and mocks generated from the API spec (its descriptions are
 * the spec's, for developers), and a gallery only a development build opens.
 */
const UNSHOWN_FILE =
  /\/api\/generated\/|^mobile\/app\/gallery\.tsx$|^mobile\/src\/gallery/;

function* files(directory: string): Generator<string> {
  for (const name of readdirSync(directory)) {
    if (["node_modules", "dist", "target", "tests", "gen"].includes(name))
      continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (/\.tsx?$/.test(name) && !/\.test\.tsx?$/.test(name)) yield path;
  }
}

/** Written to a log, or part of a type or an import: never shown. */
function unshown(node: ts.Node): boolean {
  for (let at = node.parent; at && !ts.isSourceFile(at); at = at.parent) {
    if (ts.isCallExpression(at) && LOGGING.test(at.expression.getText()))
      return true;
    if (ts.isImportDeclaration(at) || ts.isExportDeclaration(at)) return true;
    if (ts.isTypeNode(at)) return true;
  }
  return false;
}

/** Every piece of text in a TypeScript file that names a Bot by a fixed name, as `file:line  text`. */
function fixedNames(path: string): string[] {
  const text = readFileSync(path, "utf8");
  const file = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const said =
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node) ||
      ts.isJsxText(node)
        ? node.text
        : null;
    if (said !== null && FIXED_BOT.test(said) && !unshown(node)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
      found.push(`${relative(REPO, path)}:${line + 1}  ${said.trim()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function shown(): string[] {
  return ["app/src", "desktop/src", "mobile/src", "mobile/app", "shared"]
    .flatMap((root) => [...files(join(REPO, root))])
    .filter((path) => !UNSHOWN_FILE.test(relative(REPO, path)))
    .flatMap(fixedNames);
}

test("no text a person reads names a Bot by a fixed name", () => {
  expect(shown()).toEqual([]);
});

test("the scan finds what it is for", () => {
  // A scanner that finds nothing passes every tree. These are shown, so each must be caught.
  const sample = join(import.meta.dir, "fixtures", "fixed-bot-names");
  expect(fixedNames(join(sample, "shown.tsx"))).toHaveLength(4);
  expect(fixedNames(join(sample, "unshown.ts"))).toEqual([]);
});
