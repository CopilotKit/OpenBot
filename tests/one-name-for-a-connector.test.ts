import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: a connector has one name on every screen. The glossary (.claude/skills/openbot-copy)
 * calls access to a service a Bot uses a connector. "Plugins" is the design's navigation label for
 * where a Bot's connectors are listed, so it may title a page, a panel or a row, but only as that
 * whole label: the rows, sections, empty states and buttons inside it say connector ("Add
 * connector", "All connectors"). A shown string that says "plugin" any other way ("Add plugin",
 * "No plugins yet", "this plugin") names a connector a second way, and so does "integration".
 *
 * Read are the string literals, template text and JSX text under app/src that read as words to a
 * person: JSX text, and any literal with a space in it or a capital first letter. Not read: code
 * identifiers, addresses and query keys (`/admin/plugins`, `plugin:openbot-desktop`), type-level
 * strings, imports, comparisons, patterns (`new RegExp(…)`), log calls and comments.
 */
const REPO = join(import.meta.dir, "..");
const APP = join(REPO, "app/src");

/** The one way "plugin" may be shown: the whole navigation label. */
const LABEL = "Plugins";
const PLUGIN = /\bplugins?\b/i;
const INTEGRATION = /\bintegrations?\b/i;

/**
 * Shown strings that may keep a second name, each with why. This list may only shrink: a new entry
 * fails the size check below, and an entry that no longer matches fails until it is removed.
 */
const ALLOWED: readonly { file: string; says: string; why: string }[] = [
  {
    file: "app/src/components/responsibilities/triggers.tsx",
    says: "In a Sentry internal integration",
    why: "Sentry's own name for the setting the person opens in Sentry.",
  },
  {
    file: "app/src/components/responsibilities/triggers.tsx",
    says: "Integrations → Generic Webhooks (v3)",
    why: "PagerDuty's own menu path, read off PagerDuty's screen.",
  },
  {
    file: "app/src/components/settings-frame/places.ts",
    says: "mcp custom app integration arcade composio",
    why: "Words a person may type in search to find Connectors, never drawn.",
  },
];
const ALLOWED_AT_MOST = 3;

/** Calls whose arguments are written to a log, never shown. */
const LOGGING =
  /^(console\.\w+|log|logger\.\w+|this\.log|options\.log|note|once|reportError|captureException)$/;

function* files(directory: string): Generator<string> {
  for (const name of readdirSync(directory)) {
    if (["node_modules", "dist", "generated"].includes(name)) continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) yield* files(path);
    else if (
      /\.tsx?$/.test(name) &&
      !/\.test\.tsx?$|\.gen\.ts$|\.d\.ts$/.test(name)
    )
      yield path;
  }
}

/**
 * Written to a log, compared, used as a key, a pattern, or part of a type or an import: never
 * shown.
 */
function unshown(node: ts.Node): boolean {
  for (let at = node.parent; at && !ts.isSourceFile(at); at = at.parent) {
    if (ts.isCallExpression(at) && LOGGING.test(at.expression.getText()))
      return true;
    if (ts.isImportDeclaration(at) || ts.isExportDeclaration(at)) return true;
    if (ts.isTypeNode(at)) return true;
    if (ts.isElementAccessExpression(at)) return true;
    // A pattern to match, such as the browser noise error reporting drops.
    if (ts.isNewExpression(at) && at.expression.getText() === "RegExp")
      return true;
    if (
      ts.isBinaryExpression(at) &&
      /^[!=]==?$/.test(at.operatorToken.getText())
    )
      return true;
  }
  return false;
}

/** Whether a literal reads as words to a person, not as an id, a path or a key. */
function words(text: string, jsx: boolean): boolean {
  const said = text.trim();
  return jsx ? said.length > 0 : /\s/.test(said) || /^[A-Z]/.test(said);
}

/** Every shown string in one file that names a connector a second way, as `file:line  text`. */
function secondNames(path: string): string[] {
  const text = readFileSync(path, "utf8");
  const file = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const name = relative(REPO, path).split("\\").join("/");
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const jsx = ts.isJsxText(node);
    const said =
      jsx ||
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isTemplateHead(node) ||
      ts.isTemplateMiddle(node) ||
      ts.isTemplateTail(node)
        ? node.text
        : null;
    if (
      said !== null &&
      words(said, jsx) &&
      ((PLUGIN.test(said) && said.trim() !== LABEL) ||
        INTEGRATION.test(said)) &&
      !unshown(node) &&
      !ALLOWED.some((entry) => entry.file === name && said.includes(entry.says))
    ) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
      found.push(`${name}:${line + 1}  ${said.trim()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

test("every shown string calls a connector a connector, and Plugins is only the whole label", () => {
  expect([...files(APP)].flatMap(secondNames)).toEqual([]);
});

test("the allow-list only shrinks, and each entry is still needed", () => {
  expect(ALLOWED.length).toBeLessThanOrEqual(ALLOWED_AT_MOST);
  for (const entry of ALLOWED) {
    const text = readFileSync(join(REPO, entry.file), "utf8");
    expect({ entry: entry.says, present: text.includes(entry.says) }).toEqual({
      entry: entry.says,
      present: true,
    });
  }
});

test("the scan finds what it is for", () => {
  // A scanner that finds nothing passes every tree.
  const sample = join(import.meta.dir, "fixtures/connector-words/panel.tsx");
  const found = secondNames(sample).map((hit) =>
    hit.replace(/^.*?:\d+ {2}/, ""),
  );
  expect(found).toEqual([
    "Add plugin",
    "All plugins",
    "No plugins yet",
    "This Bot uses 2 plugins.",
    "Pick an integration for this Bot.",
  ]);
});
