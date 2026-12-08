import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import ts from "typescript";

/**
 * Guard: no text a person reads names Intelligence. To a person it is all OpenBot, and the part of
 * OpenBot they mean is the backend (see .claude/skills/openbot-copy), one word.
 *
 * Read are the string literals, template text and JSX text of the desktop window, the app, the
 * Recorder extension and the shared Recorder disclosure, and the string literals of the desktop's
 * native side, whose problems, notices, progress lines and menu items reach the window and the tray.
 * Not read: code identifiers and env names (`intelligenceStack`, `INTELLIGENCE_API_URL`; the check
 * is for the capitalised word), comments, tests, log calls, and docs/, which operators read to
 * configure Intelligence by name. The server's text comes with the published OpenBot images, not
 * from this tree.
 */
const REPO = join(import.meta.dir, "..");
const WORD = /\bIntelligence\b/;

/**
 * Text that names Intelligence and never reaches a person: written only to a log, refused before
 * anything is served, or only compared with an answer. Each entry must still match, so one that
 * goes stale is removed rather than kept as a hole.
 */
const NOT_SHOWN: { file: string; text: string; why: string }[] = [
  {
    file: "extension/src/offscreen/grant.ts",
    text: "Could not connect to Intelligence",
    why: "the CopilotKit runtime's own sentence, which the Recorder looks for in an answer and never shows; reworded, it matches nothing",
  },
];

/** Calls whose arguments are written to a log, never shown. */
const LOGGING =
  /^(console\.\w+|log|logger\.\w+|this\.log|options\.log|note|once|sayUnavailable)$/;

function* files(directory: string, source: RegExp): Generator<string> {
  for (const name of readdirSync(directory)) {
    if (["node_modules", "dist", "target", "tests", "gen"].includes(name))
      continue;
    const path = join(directory, name);
    if (statSync(path).isDirectory()) yield* files(path, source);
    else if (source.test(name) && !/\.test\.tsx?$|_tests\.rs$/.test(name))
      yield path;
  }
}

function logged(node: ts.Node): boolean {
  for (let at = node.parent; at && !ts.isSourceFile(at); at = at.parent) {
    if (ts.isCallExpression(at) && LOGGING.test(at.expression.getText()))
      return true;
    if (ts.isImportDeclaration(at) || ts.isExportDeclaration(at)) return true;
  }
  return false;
}

/** Every piece of text in a TypeScript file that says `word`, as `file:line  text`. */
function scriptText(path: string, word = WORD): string[] {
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
    if (said !== null && word.test(said) && !logged(node)) {
      const line = file.getLineAndCharacterOfPosition(node.getStart(file)).line;
      found.push(`${relative(REPO, path)}:${line + 1}  ${said.trim()}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

/**
 * Every string literal in a Rust file's own code that says `word`. Comments and every
 * `#[cfg(test)] mod … { … }` block are passed over, and a literal inside `eprintln!` or `println!`
 * is a log line.
 */
function nativeText(path: string, word = WORD): string[] {
  const text = readFileSync(path, "utf8");
  const found: string[] = [];
  // Strings, comments and braces in one pass, so neither a `//` nor a brace inside a string counts.
  const token =
    /#\[cfg\(test\)\]\s*mod \w+\s*\{|(?<!\w)b?r(#*)"[\s\S]*?"\1|"(?:\\[\s\S]|[^"\\])*"|\/\*[\s\S]*?\*\/|\/\/[^\n]*|'(?:\\.|[^'\\])'|[{}]/g;
  let depth = 0;
  // The depth a test module opened at, while inside one.
  let tests: number | null = null;
  for (const match of text.matchAll(token)) {
    const literal = match[0];
    if (literal.startsWith("#")) {
      tests ??= depth;
      depth += 1;
      continue;
    }
    if (literal === "{") depth += 1;
    if (literal === "}") {
      depth -= 1;
      if (depth === tests) tests = null;
    }
    if (tests !== null || !/^b?r?#*"/.test(literal)) continue;
    if (!word.test(literal)) continue;
    const before = text.slice(0, match.index);
    const statement = before.slice(
      Math.max(
        before.lastIndexOf(";"),
        before.lastIndexOf("{"),
        before.lastIndexOf("}"),
      ),
    );
    if (/\b(e?println|eprint|print|debug_assert\w*)!\s*\(/.test(statement))
      continue;
    const line = before.split("\n").length;
    found.push(
      `${relative(REPO, path)}:${line}  ${literal.replace(/\\\n\s*/g, "")}`,
    );
  }
  return found;
}

/**
 * "Business Intelligence" is a field of work, the name of a Bot template a person picks, and never
 * OpenBot's backend: a person reads it as the analytics they already know. Allowed in the templates
 * alone, where it is a template's name; anywhere else, the word is still caught.
 */
const FIELD_OF_WORK = {
  file: "shared/bot-templates.ts",
  /** One file per template, each read as the list above is. */
  dir: "shared/bot-templates",
  text: /\bBusiness Intelligence\b/g,
};

function shown(word = WORD): string[] {
  const found = [
    ...["desktop/src", "app/src", "extension/src"].flatMap((root) => [
      ...files(join(REPO, root), /\.tsx?$/),
    ]),
    join(REPO, "shared/recorder-disclosure.ts"),
  ].flatMap((path) => scriptText(path, word));
  // The templates' names, summaries, descriptions and examples are shown on the Templates tab.
  found.push(
    ...[
      join(REPO, FIELD_OF_WORK.file),
      ...files(join(REPO, FIELD_OF_WORK.dir), /\.ts$/),
    ]
      .flatMap((path) => scriptText(path, word))
      .filter((hit) => word.test(hit.replace(FIELD_OF_WORK.text, ""))),
  );
  found.push(
    ...[...files(join(REPO, "desktop/src-tauri/src"), /\.rs$/)].flatMap(
      (path) => nativeText(path, word),
    ),
  );
  return found;
}

const isNotShown = (hit: string) =>
  NOT_SHOWN.some(
    (entry) => hit.startsWith(`${entry.file}:`) && hit.includes(entry.text),
  );

test("no text a person reads in the desktop app, the app or the Recorder says Intelligence", () => {
  expect(shown().filter((hit) => !isNotShown(hit))).toEqual([]);
});

/**
 * "Backend" is one word in what a person reads, never "back end" or "Back-end". The bare "back-end"
 * is the id of a group of containers (partNames.ts), never shown.
 */
test("no text a person reads says back end in two words", () => {
  expect(
    shown(/\b[Bb]ack(?:[\s-]|\\\n)+ends?\b/).filter(
      (hit) => !/\s{2}back-end$/.test(hit),
    ),
  ).toEqual([]);
});

/**
 * "CopilotKit" alone, where a person reads it. Product copy says OpenBot, and "OpenBot by
 * CopilotKit" where the company has to be named: the license agreement, a privacy line, the Account
 * step's header (see .claude/skills/openbot-copy). Not caught: an address
 * (`github.com/CopilotKit/OpenBot`) or a name inside one (`X-CopilotKit-Telemetry-Id`), which a
 * person follows or never sees.
 */
const COPILOTKIT = /(?<!OpenBot\s+by\s+)(?<![\w/.-])CopilotKit(?![\w/-])/;

/**
 * Text that says CopilotKit and is never shown, or says it beside OpenBot's name. Each entry must
 * still match, so one that goes stale is removed rather than kept as a hole.
 */
const COPILOTKIT_ALLOWED: { file: string; text: string; why: string }[] = [
  {
    file: "app/src/routes/_authed/admin/management.tsx",
    text: "CopilotKit sees this install's version and health",
    why: "managed updates: the company that receives the install's version and health and upgrades it, said before Connect in the same words as the approval page (the glossary's named exception)",
  },
  {
    file: "app/src/routes/_authed/admin/management.tsx",
    text: "The window is agreed with CopilotKit",
    why: "managed updates: who the maintenance window is agreed with, the same words as the approval page",
  },
  {
    file: "app/src/routes/_authed/admin/management.tsx",
    text: "sign in to CopilotKit as an admin",
    why: "managed updates: the approval page signs in to CopilotKit's own account, under the name its sign-in card shows",
  },
  {
    file: "app/src/routes/_authed/admin/management.tsx",
    text: "CopilotKit account your licence is under",
    why: "managed updates: the account's own name, the glossary's named exception like GitHub's and Slack's own words",
  },
  {
    file: "app/src/lib/plan/words.ts",
    text: "Free because you're a CopilotKit employee",
    why: "OpenBot Cloud's thank-you to the company's own staff, whose runs are free: the employer is named, in the words it was asked for",
  },
  {
    file: "desktop/src/Sections.tsx",
    text: "by CopilotKit",
    why: "the Account step's header, beside OpenBot's name: it reads OpenBot by CopilotKit",
  },
];

test("no text a person reads says CopilotKit, except as OpenBot by CopilotKit", () => {
  expect(
    shown(COPILOTKIT).filter(
      (hit) =>
        !COPILOTKIT_ALLOWED.some(
          (entry) =>
            hit.startsWith(`${entry.file}:`) && hit.includes(entry.text),
        ),
    ),
  ).toEqual([]);
});

test("every exception for CopilotKit still matches", () => {
  const found = shown(COPILOTKIT);
  expect(
    COPILOTKIT_ALLOWED.filter(
      (entry) =>
        !found.some(
          (hit) => hit.startsWith(`${entry.file}:`) && hit.includes(entry.text),
        ),
    ),
  ).toEqual([]);
});

test("the CopilotKit scan catches the name alone and passes OpenBot by CopilotKit and addresses", () => {
  for (const said of [
    "Sign in to CopilotKit",
    "OpenBot sends CopilotKit usage data",
    "CopilotKit's dashboard",
    "Your CopilotKit🪁 account",
  ])
    expect({ said, caught: COPILOTKIT.test(said) }).toEqual({
      said,
      caught: true,
    });
  for (const said of [
    "accept the OpenBot by CopilotKit license agreement",
    "the OpenBot by\n        CopilotKit license agreement",
    "https://github.com/CopilotKit/OpenBot/issues/new/choose",
    "X-CopilotKit-Telemetry-Id",
    "@copilotkit/react-core",
  ])
    expect({ said, caught: COPILOTKIT.test(said) }).toEqual({
      said,
      caught: false,
    });
});

test("every exception for text that is never shown still matches", () => {
  const found = shown();
  const stale = NOT_SHOWN.filter(
    (entry) =>
      !found.some(
        (hit) => hit.startsWith(`${entry.file}:`) && hit.includes(entry.text),
      ),
  );
  expect(stale).toEqual([]);
});

test("the scan finds what it is for", () => {
  // A scanner that finds nothing passes every tree. These are shown, so each must be caught.
  const sample = join(import.meta.dir, "fixtures", "intelligence-copy");
  expect(scriptText(join(sample, "shown.tsx")).length).toBe(4);
  expect(scriptText(join(sample, "logged.ts"))).toEqual([]);
  expect(nativeText(join(sample, "native.rs")).length).toBe(2);
});
