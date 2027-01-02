import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: in OpenBot 1.5 the Inbox's states have the design's words. needs_you reads For review,
 * being_handled In progress and done Done today, and a row waiting on the person says Needs your
 * input (handoff: "Map needs_you to For review, being_handled to In progress and done to Done
 * today"). The old words stayed in the docs, the cards and the labels the new design shows, so a
 * person read Needs you on one screen and For review on the next.
 *
 * Read are the words a person sees: the docs, and in the web app and the shared copy, JSX text, the
 * label, aria-label and title attributes, and a short string that is a label on its own. Not read:
 * comments, code names (`needsYou`, `needs_you`, `being_handled`, which the API keeps), tests, and
 * the files of the old design below, which render only while the redesign switch is off and go
 * with it. OpenBot Mobile is read the same way (mobile/src, mobile/app), with its own old-design files listed
 * below, and its words come from the same place as the web app's (shared/inbox-words.ts, copied into
 * mobile/src/shared-copy/).
 *
 * The same holds for the Chief of Staff's schedule: what the Chief of Staff did across the Bots is
 * Checks across Bots, so a Bot that reports to them looks "on your checks across Bots' schedule"
 * (lib/inbox/design-words.ts). Any string the web app or the shared copy shows that still says
 * "Chief of Staff's schedule" fails, outside the same old-design files.
 */
const REPO = join(import.meta.dir, "..");
const OLD_WORDS = /\b(Needs you|Being handled)\b/;
/** A string that is a label on its own: it starts with the words and is short, as a label is. */
const LABEL = /^(needs you|being handled)\b.{0,40}$/i;
const LABEL_ATTRIBUTES = new Set(["label", "aria-label", "title", "spoken"]);
/** The Chief of Staff's schedule, said anywhere in a string a person reads. */
const OLD_SCHEDULE = /Chief of Staff['’]s schedule/i;
/** In the docs: the words as a label, capitalised or in bold. */
const DOCS_LABEL =
  /\b(Needs you|Being handled)\b|\*\*(needs you|being handled)\*\*/;

/**
 * The old design's files: each renders only while the redesign switch is off (useRedesign() is
 * false), so its words go when the switch does, in 1.5. A file here that the new design also
 * shows is a bug: take it off the list and change its words.
 */
export const OLD_DESIGN: Record<string, string> = {
  "app/src/lib/inbox/old-design-words.ts":
    "the old words a shared card shows only while the switch is off (usePlaceWords)",
  "shared/old-design-words.ts":
    "the old words both apps show only while the switch is off, the one source of them",
  "mobile/src/shared-copy/old-design-words.ts":
    "the phone's copy of shared/old-design-words.ts, written by scripts/generate-mobile-shared.ts",
  "mobile/src/old-design-words.ts":
    "the phone's old names, picked through checksWords(false) only while the switch is off (mobile/tests/inbox-words.test.ts exempts it too)",
  "app/src/components/app-sidebar/chief-of-staff-row.tsx":
    "the old sidebar's Needs you and Chief of Staff rows (app-sidebar's conversations panel); the new design's rail has Inbox",
  "app/src/components/chief-of-staff/tasks-tab.tsx":
    "the Chief of Staff's All tasks; the new design redirects its route to Inbox",
  "app/src/components/needs-you/strip.tsx":
    "the old Needs you strip over the conversation list; the new design has Inbox",
};

/** Whole folders of the old design, each with why. */
export const OLD_DESIGN_FOLDERS: Record<string, string> = {
  "app/src/skins/":
    "the old shell's skins: _app.tsx draws RedesignFrame, never a skin, while the switch is on",
};

const oldDesign = (path: string) =>
  path in OLD_DESIGN ||
  Object.keys(OLD_DESIGN_FOLDERS).some((folder) => path.startsWith(folder));

/** Where the words a person reads are written: the web app, the shared copy and the phone. */
const SOURCE_ROOTS = ["app/src", "shared", "mobile/src", "mobile/app"];

function* files(directory: string, pattern: RegExp): Generator<string> {
  for (const name of readdirSync(directory)) {
    if (["node_modules", "dist", "generated", "tests"].includes(name)) continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) yield* files(path, pattern);
    else if (pattern.test(name) && !/\.test\.tsx?$/.test(name)) yield path;
  }
}

/** Every label in a source file that says the old words, as `file:line  text`. */
export function sayingOldWords(path: string, text: string): string[] {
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
    if (ts.isJsxText(node) && OLD_WORDS.test(node.text)) {
      note(node, node.text);
    } else if (
      ts.isJsxAttribute(node) &&
      LABEL_ATTRIBUTES.has(node.name.getText(file)) &&
      node.initializer &&
      ts.isStringLiteral(node.initializer) &&
      OLD_WORDS.test(node.initializer.text)
    ) {
      note(node, node.initializer.text);
      return;
    } else if (
      (ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node)) &&
      LABEL.test(node.text.trim())
    ) {
      note(node, node.text);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Every string or JSX text in a source file that says the Chief of Staff's schedule. */
export function sayingOldSchedule(path: string, text: string): string[] {
  const file = ts.createSourceFile(
    path,
    text,
    ts.ScriptTarget.Latest,
    true,
    path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    if (
      (ts.isJsxText(node) ||
        ts.isStringLiteral(node) ||
        ts.isNoSubstitutionTemplateLiteral(node) ||
        ts.isTemplateHead(node) ||
        ts.isTemplateMiddle(node) ||
        ts.isTemplateTail(node)) &&
      OLD_SCHEDULE.test(node.text)
    ) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
      found.push(
        `${relative(REPO, path)}:${line + 1}  ${node.text.replace(/\s+/g, " ").trim()}`,
      );
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/** Every line of a doc that says the old words as a label, as `file:line  text`. */
export function docsSayingOldWords(path: string, text: string): string[] {
  return text
    .split("\n")
    .flatMap((line, index) =>
      DOCS_LABEL.test(line)
        ? [`${relative(REPO, path)}:${index + 1}  ${line.trim()}`]
        : [],
    );
}

test("no label a person reads in the docs, the web app, the phone or the shared copy says Needs you or Being handled", () => {
  const source = SOURCE_ROOTS.flatMap((root) =>
    [...files(join(REPO, root), /\.tsx?$/)]
      .filter((path) => !oldDesign(relative(REPO, path)))
      .flatMap((path) => sayingOldWords(path, readFileSync(path, "utf8"))),
  );
  const docs = [...files(join(REPO, "docs"), /\.md$/)].flatMap((path) =>
    docsSayingOldWords(path, readFileSync(path, "utf8")),
  );
  expect([...docs, ...source]).toEqual([]);
});

test("no string the web app, the phone, the shared copy or the docs show says the Chief of Staff's schedule", () => {
  const source = SOURCE_ROOTS.flatMap((root) =>
    [...files(join(REPO, root), /\.tsx?$/)]
      .filter((path) => !oldDesign(relative(REPO, path)))
      .flatMap((path) => sayingOldSchedule(path, readFileSync(path, "utf8"))),
  );
  const docs = [...files(join(REPO, "docs"), /\.md$/)].flatMap((path) =>
    readFileSync(path, "utf8")
      .split("\n")
      .flatMap((line, index) =>
        OLD_SCHEDULE.test(line)
          ? [`${relative(REPO, path)}:${index + 1}  ${line.trim()}`]
          : [],
      ),
  );
  expect([...docs, ...source]).toEqual([]);
});

test("every old-design file on the list is still there, so the list only shrinks", () => {
  const gone = [
    ...Object.keys(OLD_DESIGN),
    ...Object.keys(OLD_DESIGN_FOLDERS),
  ].filter((path) => {
    try {
      return !statSync(join(REPO, path)).isFile() && !path.endsWith("/");
    } catch {
      return true;
    }
  });
  expect(gone).toEqual([]);
});

test("the scan finds a label, an attribute, a short label string and a doc's label, and passes over the rest", () => {
  const sample = [
    "const a = <h2>",
    "  Needs you",
    "</h2>;",
    'const b = <Badge aria-label="Being handled" />;',
    'const c = item.needsYou ? "needs you" : item.status;',
    // A template literal in the sampled source, written in two parts so this file holds none.
    "const d = `Needs you: $" + "{count}`;",
    "// Needs you in a comment is not shown.",
    'const e = "Tell the person when something needs you, and only then.";',
    "const f = needsYou && being_handled;",
    'const g = <Section title="For review" />;',
  ].join("\n");
  expect(sayingOldWords(join(REPO, "sample.tsx"), sample)).toEqual([
    "sample.tsx:2  Needs you",
    "sample.tsx:4  Being handled",
    "sample.tsx:5  needs you",
    "sample.tsx:6  Needs you:",
  ]);
  const schedule = [
    'const a = "On your Chief of Staff\'s schedule";',
    "const b = `Looks on your Chief of Staff's schedule $" + "{when}`;",
    "const c = <p>Checks on your Chief of Staff's schedule</p>;",
    "// The Chief of Staff's schedule, in a comment, is not shown.",
    'const d = "On your checks across Bots\' schedule";',
  ].join("\n");
  expect(sayingOldSchedule(join(REPO, "sample.tsx"), schedule)).toEqual([
    "sample.tsx:1  On your Chief of Staff's schedule",
    "sample.tsx:2  Looks on your Chief of Staff's schedule",
    "sample.tsx:3  Checks on your Chief of Staff's schedule",
  ]);
  const doc = [
    "Open **Needs you** at the top.",
    "A card, **needs you**, under the step.",
    "It tells you when something needs you.",
    "Your Inbox, under **For review**.",
  ].join("\n");
  expect(docsSayingOldWords(join(REPO, "doc.md"), doc)).toEqual([
    "doc.md:1  Open **Needs you** at the top.",
    "doc.md:2  A card, **needs you**, under the step.",
  ]);
});
