/**
 * NO PHONE FILE KEEPS A HAND COPY OF A WEB RULE THAT NOTHING HOLDS TO THE WEB'S.
 *
 * OpenBot Mobile can't import the web app or shared/ (mobile/AGENTS.md), so a rule both apps follow reaches the phone
 * one of two ways:
 * - generated: the rule lives in shared/, and `bun run mobile:shared` (scripts/generate-mobile-shared.ts) writes the
 *   phone's copy into src/shared-copy/, which the copy tests hold byte for byte. This is the way to prefer;
 * - a hand copy with a parity test: a test here imports the phone's file and the web's (or shared/'s) and runs both on
 *   the same real cases, so the two can't drift apart without going red.
 *
 * A hand copy with neither drifts: the phone's dock order fell behind the web's on many scenarios, because the web's
 * rule changed and the phone's test only ran the phone's copy. So this fails any phone file that
 * - exports a function or value under the same name as one a web file or a shared/ file exports (a copy of its rule),
 *   unless a test here imports both files, or
 * - names a web file it follows (app/src/...), unless a test here imports it and the web app or shared/,
 * and isn't in ALLOWED below with the reason nothing needs to hold it.
 */
import { expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { Glob } from "bun";

setDefaultTimeout(15_000);

const ROOT = resolve(import.meta.dir, "..", "..");
const PHONE = "mobile/src";
const TESTS = "mobile/tests";

/**
 * Names that two files share without one copying the other's rule: each too plain to mean a copy. A name goes here
 * only when it is a helper's or a setting's everyday name, never a rule's.
 */
const NOT_A_RULE: Readonly<Record<string, string>> = {
  clamp: "a number held between two others",
  cn: "joins class names",
  announce: "says a line to a screen reader",
  moved: "a word for a thing that moved, not the same rule",
  ME: "the path of the person's own record",
  CAPABILITIES: "what this client says it can do, each app its own list",
  firstLine: "the first line of some text",
  fileSize: "a file's size in words, each for its own screen",
  queryClient: "each app's own query cache",
  UNDO_MS: "how long an Undo stays, a setting each screen names",
  authClient: "each app's own sign-in client",
  apiRequest: "each app's own request helper",
  everyPage: "reads every page of a paged list",
  ORGANIZATION_HEADER: "the header's name, from the API description",
};

/**
 * A phone file's export that shares only its name with one web file's, or passes straight to the generated copy of the
 * same rule, as "phone file#name@web file", with what each one is. The phone's `isRunning` about an import is not the
 * web's `isRunning` about a routine. Only that one web file is let off: another that exports the name is still owed.
 */
const SAME_NAME_ONLY: Readonly<Record<string, string>> = {};

/**
 * Phone files that name or share a name with a web file and need nothing to hold them to it, each with why. A reason
 * says what the file does instead of copying a rule: it draws the web app's card in the phone's own components, it
 * sends the same request through the generated client, or it is in another change's hands with the test that holds it
 * arriving there. This list only shrinks: an entry that no longer needs to be here fails.
 */
const ALLOWED: Readonly<Record<string, string>> = {};

/** An exported function or value's name, at the start of a line. */
const EXPORTED = /^export (?:async )?(?:function\*? ?|const |let )([A-Za-z_$][\w$]*)/gm;

/** A component (drawn, never a rule) or a hook (the app's own wiring). */
const NOT_LOGIC = /^(?:[A-Z][a-z]|use[A-Z])/;

function files(dir: string, skip: RegExp): string[] {
  return [...new Glob("**/*.{ts,tsx}").scanSync({ cwd: join(ROOT, dir) })]
    .map((file) => `${dir}/${file}`)
    .filter((file) => !skip.test(file))
    .sort();
}

function exportedNames(file: string): string[] {
  const text = readFileSync(join(ROOT, file), "utf8");
  return [...text.matchAll(EXPORTED)]
    .map((match) => match[1] as string)
    .filter((name) => !NOT_LOGIC.test(name) && !(name in NOT_A_RULE));
}

/** Who exports each name: the web app's files and shared/'s, generated code and tests left out. */
function webExports(): Map<string, string[]> {
  const owners = new Map<string, string[]>();
  const web = [
    ...files("app/src", /(\/lib\/api\/generated\/|\.test\.tsx?$|routeTree\.gen\.ts$)/),
    ...files("shared", /(\/tests\/|\.test\.ts$|\/fixtures\/)/),
  ];
  for (const file of web) {
    for (const name of exportedNames(file)) {
      owners.set(name, [...(owners.get(name) ?? []), file]);
    }
  }
  return owners;
}

const EXTENSIONS = [".ts", ".tsx", ".js", "/index.ts", "/index.tsx"];

/** A relative import's file, from the repository's root. */
function resolved(from: string, specifier: string): string | null {
  if (!specifier.startsWith(".")) return null;
  const base = resolve(ROOT, dirname(from), specifier);
  for (const candidate of [base, ...EXTENSIONS.map((ext) => base + ext)]) {
    if (existsSync(candidate) && statSync(candidate).isFile()) {
      return relative(ROOT, candidate);
    }
  }
  return null;
}

/**
 * A relative path in a test: an import, or a file a test loads by its path from the test's own folder
 * (`join(import.meta.dir, "../../app/src/lib/requests/dock-order.ts")`) to run it beside the phone's.
 */
const IMPORTED = /["'](\.\.?\/[^"'\s]+)["']/g;

/** Every file each phone test imports or loads, by a path written out in it. */
function testImports(): Map<string, Set<string>> {
  const imports = new Map<string, Set<string>>();
  for (const file of files(TESTS, /^$/)) {
    const text = readFileSync(join(ROOT, file), "utf8");
    const found = new Set<string>();
    for (const match of text.matchAll(IMPORTED)) {
      const target = resolved(file, match[1] as string);
      if (target) found.add(target);
    }
    imports.set(file, found);
  }
  return imports;
}

/** What each phone file owes: the web files it shares a rule's name with, and whether it names a web file. */
type Owed = { sources: Map<string, string[]>; namesWeb: boolean };

function owed(): Map<string, Owed> {
  const owners = webExports();
  const out = new Map<string, Owed>();
  for (const file of files(PHONE, /^mobile\/src\/(shared-copy|api\/generated)\//)) {
    const sources = new Map<string, string[]>();
    for (const name of exportedNames(file)) {
      for (const source of owners.get(name) ?? []) {
        if (`${file}#${name}@${source}` in SAME_NAME_ONLY) continue;
        sources.set(source, [...(sources.get(source) ?? []), name]);
      }
    }
    const namesWeb = readFileSync(join(ROOT, file), "utf8").includes("app/src/");
    if (sources.size > 0 || namesWeb) out.set(file, { sources, namesWeb });
  }
  return out;
}

/** What is still owed once the tests are counted: a line per web file no test holds the phone's file to. */
function unheld(file: string, debt: Owed, imports: Map<string, Set<string>>): string[] {
  const tests = [...imports.values()].filter((set) => set.has(file));
  const lines: string[] = [];
  for (const [source, names] of debt.sources) {
    if (!tests.some((set) => set.has(source))) {
      lines.push(`${source} (${names.join(", ")})`);
    }
  }
  const held = tests.some((set) =>
    [...set].some((target) => target.startsWith("app/") || target.startsWith("shared/")),
  );
  if (debt.namesWeb && debt.sources.size === 0 && !held) {
    lines.push("the web file it names (app/src/...)");
  }
  return lines;
}

test("every phone copy of a web rule is generated, held by a parity test, or allowed with a reason", () => {
  const imports = testImports();
  const problems: string[] = [];
  for (const [file, debt] of owed()) {
    const lines = unheld(file, debt, imports);
    if (lines.length === 0 || file in ALLOWED) continue;
    problems.push(
      `${file} copies a web rule by hand with no parity test against: ${lines.join("; ")}. Move the rule into shared/ ` +
        "and add it to scripts/generate-mobile-shared.ts, or add a test under mobile/tests that imports both files " +
        "and runs them on the same cases. Only if it copies no rule, add it to ALLOWED with why.",
    );
  }
  expect(problems).toEqual([]);
});

test("every allowed file and name still needs its place, with a reason", () => {
  const imports = testImports();
  const debts = owed();
  const owners = webExports();
  const stale: string[] = [];
  for (const [key, reason] of Object.entries(SAME_NAME_ONLY)) {
    const [file = "", rest = ""] = key.split("#");
    const [name = "", source = ""] = rest.split("@");
    if (reason.trim().split(/\s+/).length < 4) stale.push(`${key}: say why in a sentence`);
    const exported = existsSync(join(ROOT, file)) && exportedNames(file).includes(name);
    if (!exported || !(owners.get(name) ?? []).includes(source)) {
      stale.push(`${key}: the two no longer share the name, so take it off SAME_NAME_ONLY`);
    }
  }
  for (const [file, reason] of Object.entries(ALLOWED)) {
    if (reason.trim().split(/\s+/).length < 4) stale.push(`${file}: say why in a sentence`);
    const debt = debts.get(file);
    if (!debt || unheld(file, debt, imports).length === 0) {
      stale.push(`${file}: nothing is owed any more, so take it off ALLOWED`);
    }
  }
  expect(stale).toEqual([]);
});
