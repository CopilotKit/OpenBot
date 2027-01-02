import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: in the new design's frame, whatever opens a page is a link, with the page's address.
 *
 * FOUND IN THE 1.5 SWEEP of what the new design dropped: a conversation or a Bot could no longer be
 * opened in a new tab. Cmd-click, Ctrl-click, a middle click, "Open link in new tab" and "Copy link"
 * did nothing, because the list's rows and the rail's Bots were buttons whose click went to the page
 * (`navigate(...)`, or the Bot's main chat), with no address a browser could open. Today's sidebar
 * drew them as links. Every row that opens a page is now one (`subthread-list/row.tsx`,
 * `bot-link.tsx`), keeping its one click, its keys and its focus.
 *
 * Read: every .tsx of the frame (components/redesign-shell) and Explore Bots' rows. Found: a
 * `button` or `Button` whose click opens a page, by calling `navigate(`, the Bot's main chat
 * (`openMain`, `openMainChat`), a row's `onOpen` or the list's `actions.open`. Each must be a link,
 * or be listed in `NOT_A_PAGE` with why it is an action, not a place.
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOTS = [
  "app/src/components/redesign-shell",
  "app/src/components/bot-settings/explore-bots.tsx",
];
const IS_TEST = /\.(test|spec|probe|fixture)\.tsx$/;
const BUTTONS = new Set(["button", "Button"]);
/** A click that goes to a page. */
const OPENS_A_PAGE =
  /\bnavigate\(|\bopenMain(Chat)?\b|\bonOpen\b|\bactions\.open\(/;

/**
 * Buttons whose click goes somewhere but that are actions, not places, each with why. Keyed by file
 * and the button's name (its `aria-label`, or its `id`, or `data-*` that names it).
 */
const NOT_A_PAGE: Record<string, string> = {
  "app/src/components/redesign-shell/rails-toggle.tsx label":
    "The rails toggle: its `navigate` (useNavigation) shows or hides the rails in place, on no address.",
};

function* sourceFiles(path: string): Generator<string> {
  const full = join(REPO, path);
  const stat = statSync(full, { throwIfNoEntry: false });
  if (!stat) return;
  if (!stat.isDirectory()) {
    yield path;
    return;
  }
  for (const name of readdirSync(full)) {
    const child = join(path, name);
    if (statSync(join(REPO, child)).isDirectory()) yield* sourceFiles(child);
    else if (name.endsWith(".tsx") && !IS_TEST.test(name)) yield child;
  }
}

type Found = { file: string; line: number; name: string; click: string };

/** The buttons in one file whose click opens a page. */
export function pagesOpenedByButtons(file: string, source: string): Found[] {
  const tree = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TSX,
  );
  const found: Found[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) &&
      BUTTONS.has(node.tagName.getText(tree))
    ) {
      const attributes = new Map<string, string>();
      for (const attribute of node.attributes.properties)
        if (ts.isJsxAttribute(attribute))
          attributes.set(
            attribute.name.getText(tree),
            attribute.initializer?.getText(tree) ?? "",
          );
      const click = attributes.get("onClick") ?? "";
      if (OPENS_A_PAGE.test(click)) {
        const name =
          attributes.get("aria-label") ??
          attributes.get("id") ??
          [...attributes.keys()].find((key) => key.startsWith("data-")) ??
          "";
        found.push({
          file,
          line:
            tree.getLineAndCharacterOfPosition(node.getStart(tree)).line + 1,
          name: name.replace(/^["{]|["}]$/g, ""),
          click: click.replace(/\s+/g, " "),
        });
      }
    }
    node.forEachChild(visit);
  };
  visit(tree);
  return found;
}

test("finds a button that opens a page, and passes a link or an action", () => {
  const names = (jsx: string) =>
    pagesOpenedByButtons("row.tsx", `const a = (${jsx});`).map(
      (one) => one.name,
    );
  // Each way a button opens a page.
  expect(
    names(
      `<button aria-label="Sales" onClick={() => navigate({ to: "/channel/$channelId" })} />`,
    ),
  ).toEqual(["Sales"]);
  expect(names(`<button id="botConversation" onClick={openMain} />`)).toEqual([
    "botConversation",
  ]);
  expect(
    names(`<Button data-bot-press="" onClick={() => onOpen(botId)} />`),
  ).toEqual(["data-bot-press"]);
  expect(
    names(`<button data-topic={i} onClick={() => actions.open(row)} />`),
  ).toEqual(["data-topic"]);
  // A link, and a button that acts in place.
  expect(names(`<Link to="/channel/$channelId" onClick={leave} />`)).toEqual(
    [],
  );
  expect(names(`<button aria-label="Pin" onClick={togglePin} />`)).toEqual([]);
});

test("every row in the new design's frame that opens a page is a link", () => {
  const found: Found[] = [];
  for (const root of ROOTS)
    for (const file of sourceFiles(root))
      found.push(
        ...pagesOpenedByButtons(file, readFileSync(join(REPO, file), "utf8")),
      );
  expect(
    found
      .filter((one) => !NOT_A_PAGE[`${one.file} ${one.name}`])
      .map((one) => `${one.file}:${one.line} ${one.name}: ${one.click}`),
  ).toEqual([]);
});
