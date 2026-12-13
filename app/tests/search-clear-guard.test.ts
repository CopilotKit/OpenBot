import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: every search or filter box in the web app, OpenBot Desktop and the skins clears with one
 * press of its ×, and with Escape.
 *
 * FOUND BY A PERSON ASKING TWICE: no search box in OpenBot could be cleared but by deleting what was
 * typed. Each screen drew its own from `Input` or `InputGroupInput`, so none had the clear button a
 * search box has in every other app. The clear is now built once, in `SearchInput`
 * (components/ui/search-input.tsx), and `ComboboxInput`'s `search` for the pickers, and this test
 * holds every search box to them.
 *
 * Read: every .tsx under app/src and desktop/src, but the primitives in components/ui, which are
 * where the clear is built. Found as a search box: a text field (`input`, `Input`, `InputGroupInput`
 * or `ComboboxInput`) that is `type="search"` or `role="searchbox"`, or whose `aria-label` or
 * `placeholder` says Search, Find or Filter, or whose value is a search, a query or a filter. Each
 * must be a `SearchInput`, or a `ComboboxInput` with `search`.
 *
 * Not search boxes, and so not read: the address bar of the Bot's browser ("Search or type an
 * address", which goes to a page as a browser's does) and the To: field of a new conversation.
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOTS = ["app/src", "desktop/src"];
const SKIPPED = new Set(["node_modules", "generated", "dist", "tests"]);
const PRIMITIVES = "app/src/components/ui/";
const IS_TEST = /\.(test|spec|probe|fixture)\.tsx$/;

/** Text fields a screen draws a search box with. */
const FIELDS = new Set(["input", "Input", "InputGroupInput", "ComboboxInput"]);
const SAYS_SEARCH = /^\s*(search|find|filter)\b/i;
const HOLDS_SEARCH = /(search|query|filter)/i;
/**
 * Fields that look like a search but aren't one: the browser's address bar goes to a page, and the
 * To: field of a new conversation picks who it goes to, as a mail's To: does.
 */
const NOT_A_FILTER = /type an address|go to a site|^choose a bot/i;

function* sourceFiles(path: string): Generator<string> {
  const full = join(REPO, path);
  if (!statSync(full, { throwIfNoEntry: false })) return;
  for (const name of readdirSync(full)) {
    if (SKIPPED.has(name)) continue;
    const child = join(path, name);
    if (statSync(join(REPO, child)).isDirectory()) yield* sourceFiles(child);
    else if (name.endsWith(".tsx") && !IS_TEST.test(name)) yield child;
  }
}

/** Every string an attribute's value can be: each literal in it, a ternary's branches included. */
function strings(node: ts.Node | undefined): string[] {
  if (!node) return [];
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return [node.text];
  if (ts.isTemplateExpression(node)) return [node.head.text];
  const found: string[] = [];
  node.forEachChild((child) => {
    found.push(...strings(child));
  });
  return found;
}

/** The tags drawn in the same field as a text field: those inside the `InputGroup` holding it. */
function beside(node: ts.Node, tree: ts.SourceFile): string[] {
  let group: ts.Node | undefined = node.parent;
  while (group && !ts.isJsxElement(group)) group = group.parent;
  if (
    !group ||
    !ts.isJsxElement(group) ||
    group.openingElement.tagName.getText(tree) !== "InputGroup"
  )
    return [];
  const tags: string[] = [];
  const visit = (child: ts.Node) => {
    if (ts.isJsxSelfClosingElement(child) || ts.isJsxOpeningElement(child))
      tags.push(child.tagName.getText(tree));
    child.forEachChild(visit);
  };
  visit(group);
  return tags;
}

type Field = { file: string; line: number; tag: string; why: string };

/** The search boxes in one file that don't clear: each one's line, its tag and why it is one. */
export function unclearable(file: string, source: string): Field[] {
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: Field[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
      const tag = node.tagName.getText(tree);
      if (FIELDS.has(tag)) {
        const attributes = new Map<string, ts.Node | undefined>();
        for (const attribute of node.attributes.properties)
          if (ts.isJsxAttribute(attribute))
            attributes.set(
              attribute.name.getText(tree),
              attribute.initializer &&
                (ts.isJsxExpression(attribute.initializer)
                  ? attribute.initializer.expression
                  : attribute.initializer),
            );
        const said = [
          ...strings(attributes.get("aria-label")),
          ...strings(attributes.get("placeholder")),
        ];
        const value = attributes.get("value")?.getText(tree) ?? "";
        const why = beside(node, tree).includes("IconSearch")
          ? "has the search icon beside it"
          : strings(attributes.get("type")).includes("search")
            ? 'type="search"'
            : strings(attributes.get("role")).includes("searchbox")
              ? 'role="searchbox"'
              : said.find((text) => SAYS_SEARCH.test(text))
                ? `says "${said.find((text) => SAYS_SEARCH.test(text))}"`
                : HOLDS_SEARCH.test(value)
                  ? `holds ${value}`
                  : null;
        const goesSomewhere = said.some((text) => NOT_A_FILTER.test(text));
        const clears = tag === "ComboboxInput" && attributes.has("search");
        if (why && !goesSomewhere && !clears)
          found.push({
            file,
            line:
              tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
            tag,
            why,
          });
      }
    }
    node.forEachChild(visit);
  };
  visit(tree);
  return found;
}

test("finds a search box drawn without the clear, and passes one drawn with it", () => {
  const offences = (jsx: string) =>
    unclearable("screen.tsx", `const a = (${jsx});`).map((one) => one.why);
  // Each way a search box is told apart.
  expect(offences(`<Input aria-label="Search Bots" />`)).toEqual([
    'says "Search Bots"',
  ]);
  expect(
    offences(
      `<InputGroupInput placeholder={wide ? "Find a conversation…" : "Find"} />`,
    ),
  ).toEqual(['says "Find a conversation…"']);
  expect(offences(`<input type="search" />`)).toEqual(['type="search"']);
  expect(
    offences(
      `<InputGroup><InputGroupAddon><IconSearch /></InputGroupAddon><InputGroupInput placeholder={placeholder} /></InputGroup>`,
    ),
  ).toEqual(["has the search icon beside it"]);
  expect(offences(`<Input role="searchbox" />`)).toEqual(['role="searchbox"']);
  expect(offences(`<Input value={query} onChange={set} />`)).toEqual([
    "holds query",
  ]);
  expect(
    offences(
      `<ComboboxInput placeholder="Search teams" showTrigger={false} />`,
    ),
  ).toEqual(['says "Search teams"']);
  // Drawn with the clear.
  expect(offences(`<SearchInput aria-label="Search Bots" />`)).toEqual([]);
  expect(
    offences(`<ComboboxInput search placeholder="Search teams" />`),
  ).toEqual([]);
  // Not search boxes.
  expect(offences(`<Input aria-label="Name" value={name} />`)).toEqual([]);
  expect(
    offences(`<Input aria-label="Search or go to a site" value={search} />`),
  ).toEqual([]);
  expect(
    offences(`<InputGroupInput aria-label="Choose a Bot" value={search} />`),
  ).toEqual([]);
});

test("every search and filter box in the app clears with its × and with Escape", () => {
  const found: Field[] = [];
  for (const root of ROOTS)
    for (const file of sourceFiles(root)) {
      if (file.startsWith(PRIMITIVES)) continue;
      found.push(...unclearable(file, readFileSync(join(REPO, file), "utf8")));
    }
  expect(
    found.map(
      (field) => `${field.file}:${field.line} <${field.tag}> ${field.why}`,
    ),
  ).toEqual([]);
});
