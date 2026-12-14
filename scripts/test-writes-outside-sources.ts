/**
 * NO TEST WRITES INTO THE SOURCES.
 *
 * A test that writes a file into a source folder (`app/src`, `desktop/src`, any `src`) puts it where
 * other tests read the tree: a walker lists the probe, the writer removes it, and the walker's read
 * fails with ENOENT. That is what OpenBot #3973's first CI run met on 14 Dec 2026: three lint tests
 * wrote `*-probe-<pid>-<n>.tsx` into app/src/lib while app/tests/thread-reads-bounded.test.ts walked
 * it. A test writes into the system's temporary folder (`mkdtempSync(join(tmpdir(), …))`) or, for a
 * lint probe, into a copy of the lint set-up there (./lint-probe.ts).
 *
 * The rule reads a test's source, the way a reviewer would. A path is into the sources when it names
 * a `src` folder (`join(root, "app", "src", …)`, `"app/src/…"`, or a name given such a path) and is
 * not built on a temporary folder (a name given `mkdtemp…`, `tmpdir()`, or a path built on one). Such
 * a path handed to a call that writes or makes a file (`writeFileSync`, `Bun.write`, `mkdirSync`, the
 * destination of `cpSync`, `copyFileSync`, `renameSync`, `symlinkSync`, and their promise forms) is
 * named. A name is read as its nearest assignment before the call.
 */

/** Calls whose first argument is a path they write. */
const WRITES_FIRST = [
  "writeFileSync",
  "writeFile",
  "appendFileSync",
  "appendFile",
  "mkdirSync",
  "mkdir",
  "Bun.write",
];
/** Calls whose second argument is the path they write. */
const WRITES_SECOND = [
  "cpSync",
  "cp",
  "copyFileSync",
  "copyFile",
  "renameSync",
  "rename",
  "symlinkSync",
  "symlink",
  "linkSync",
  "link",
];

/** A string literal naming a `src` folder: the segment alone, or a path through one. */
const SOURCE_SEGMENT = /(["'`])(?:src|[^"'`\n]*\/src(?:\/[^"'`\n]*)?)\1/;

/** What makes a temporary folder. */
const TEMPORARY = /\bmkdtemp(?:Sync)?\s*\(|\btmpdir\s*\(|\bTMPDIR\b/;

/** The arguments of the call whose `(` is at `open`, split at its top-level commas. */
function argumentsAt(text: string, open: number): string[] {
  const parts: string[] = [];
  let depth = 0;
  let start = open + 1;
  let quote: string | null = null;
  for (let at = open + 1; at < text.length; at++) {
    const char = text[at] as string;
    if (quote) {
      if (char === "\\") at++;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'" || char === "`") quote = char;
    else if (char === "(" || char === "[" || char === "{") depth++;
    else if (char === ")" || char === "]" || char === "}") {
      if (depth === 0) {
        parts.push(text.slice(start, at).trim());
        return parts;
      }
      depth--;
    } else if (char === "," && depth === 0) {
      parts.push(text.slice(start, at).trim());
      start = at + 1;
    }
  }
  return parts;
}

type Assignment = { name: string; value: string; at: number };

/** Every `const|let|var name = value;` and `name = value;` in the source, in order. */
function assignmentsIn(text: string): Assignment[] {
  const found: Assignment[] = [];
  // The value is read ahead without being taken, so a value that runs on never hides the next one.
  for (const match of text.matchAll(
    /\b([A-Za-z_$][\w$]*)\s*(?::[^=;(){}]+)?(?<![=!<>])=(?![=>])(?=\s*([^;]*);)/g,
  )) {
    const [, name, value] = match as unknown as [string, string, string];
    found.push({ name, value, at: match.index ?? 0 });
  }
  return found;
}

/** The identifier, or the first argument of the first `join(`/`resolve(`, a path is built on. */
function baseOf(expression: string): string {
  const call = /\b(?:join|resolve)\s*\(/.exec(expression);
  if (!call) return expression.trim();
  const open = call.index + call[0].length - 1;
  return argumentsAt(expression, open)[0] ?? "";
}

/**
 * Each place in a test's source that writes into a source folder, as `line: call(target, …)`. Empty
 * for a test that writes only outside them.
 */
export function writesIntoSources(text: string): string[] {
  const assignments = assignmentsIn(text);
  /** The nearest assignment of `name` before `at`. */
  const nearest = (name: string, at: number) => {
    let value: string | undefined;
    for (const one of assignments) {
      if (one.at >= at) break;
      if (one.name === name) value = one.value;
    }
    return value;
  };
  /** Whether `expression`, read at `at`, is a path on a temporary folder. */
  const temporary = (expression: string, at: number, seen = 0): boolean => {
    if (seen > 8) return false;
    if (TEMPORARY.test(expression)) return true;
    const base = baseOf(expression).replace(/^await\s+/, "");
    const inner = /^(?:realpath(?:Sync)?|resolve|normalize)\s*\((.*)\)$/s.exec(
      base,
    );
    const name = (inner?.[1] ?? base).trim();
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) return false;
    const value = nearest(name, at);
    return value !== undefined && temporary(value, at, seen + 1);
  };
  /**
   * Whether `expression`, read at `at`, is built on the repository: a written path, the test's own
   * folder, the working folder, or a name given one of those. A name this source never assigns (a
   * parameter, an import) is not known to be, so nothing is concluded from it.
   */
  const onTheRepository = (
    expression: string,
    at: number,
    seen = 0,
  ): boolean => {
    if (seen > 8) return false;
    const base = baseOf(expression);
    if (/^["'`]/.test(base)) return true;
    if (
      /import\.meta\.(?:dir|dirname|url)|__dirname|process\.cwd\(\)/.test(base)
    )
      return true;
    if (!/^[A-Za-z_$][\w$]*$/.test(base)) return false;
    const value = nearest(base, at);
    return value !== undefined && onTheRepository(value, at, seen + 1);
  };
  /** Whether `expression`, read at `at`, is a path into a source folder of the repository. */
  const intoSources = (expression: string, at: number, seen = 0): boolean => {
    if (seen > 8 || temporary(expression, at)) return false;
    if (SOURCE_SEGMENT.test(expression)) return onTheRepository(expression, at);
    const name = baseOf(expression);
    if (!/^[A-Za-z_$][\w$]*$/.test(name)) return false;
    const value = nearest(name, at);
    return value !== undefined && intoSources(value, at, seen + 1);
  };
  const found: string[] = [];
  const check = (calls: string[], index: number) => {
    for (const call of calls) {
      const pattern = new RegExp(
        `(?<![\\w$.])${call.replace(".", "\\.")}\\s*\\(`,
        "g",
      );
      for (const match of text.matchAll(pattern)) {
        const at = match.index ?? 0;
        const open = at + match[0].length - 1;
        const target = argumentsAt(text, open)[index];
        if (!target || !intoSources(target, at)) continue;
        const line = text.slice(0, at).split("\n").length;
        found.push(`${line}: ${call}(${target}, …)`);
      }
    }
  };
  check(WRITES_FIRST, 0);
  check(WRITES_SECOND, 1);
  return found.sort((a, b) => Number.parseInt(a, 10) - Number.parseInt(b, 10));
}
