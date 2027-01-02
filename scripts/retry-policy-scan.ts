/**
 * NO RETRY LOOP OUTSIDE OPENBOT'S ONE RETRY POLICY.
 *
 * Whether a failed call to a model, an app or MCP tool, a connected Bot or the model gateway is asked
 * again is decided in one place: shared/model-retry.json, read by shared/model-retry.ts and its
 * Python twin shared/model_retry.py (`sortModelFailure`, `sortProviderAnswer`, `passingFailure`,
 * `Retries`, and the server's `withModelRetry` and `withGatewayRetries` around them). Only an answer
 * that passes is asked again: never a 4xx other than 408, 409 and 429, and never one whose words say
 * the person must fix it.
 *
 * FOUND ON OPENBOT CLOUD, 14 and 15 Dec 2026: loops of their own asked again what the policy never
 * would. A router's 400 "Request is missing x-opencode-session" was asked five times a conversation
 * by the conversation-naming loop and four times a turn end by the turn-end check; a 503 "No provider
 * key is set up for any provider that has this model" eleven times a run. Each loop had its own rule,
 * by status alone, and nothing read them.
 *
 * Flagged, in the code that calls models, tools and Bots (TypeScript read as TypeScript, Python as
 * text):
 * - `retry-loop`: a loop whose body catches an error and whose text speaks of trying again
 *   (attempts, retries, tries, backoff, redial), unless it reads the policy (one of `POLICY_NAMES`);
 * - `client-retries`: a model or HTTP client's own retries left on (`maxRetries`, `max_retries` set
 *   to anything but 0): the client would ask again by status alone, beneath the policy.
 * - `ai-sdk-retries`: a Vercel AI SDK call (`generateText`, `streamText`, `generateObject`,
 *   `streamObject`, `generateImage`, `embed`, `embedMany`) or a Mastra `Agent` that doesn't set
 *   `maxRetries`. The AI SDK asks a 429 or 5xx twice more by default and ignores `x-should-retry:
 *   false`, so on OpenBot's model gateway every final answer was asked three times. Claude Code's
 *   own (`CLAUDE_CODE_MAX_RETRIES` set to anything but 0) counts too: it retries its own calls and
 *   says so to the gateway (`x-openbot-retries: own`), and a second count of its own would stack.
 * - `policy-copy`: one of the policy's own settings (`firstWaitMs`, `longestWaitMs`,
 *   `longestAskedWaitMs`, `triesByKind`, `backgroundRetries`, `inARowBeforeFallback`, or their
 *   Python names) given a number outside shared/model-retry.*: a copy that drifts from the policy.
 *   The server's run carry-on kept the policy's 32 s ceiling so, by hand, until Dec 2026. A number
 *   of the policy under a name of its own is not looked for: 500 ms and ten are every other wait's
 *   numbers too, and the server's own waits (a database, a lock) would all be flagged.
 *
 * A loop that is not around a model, tool or Bot call (our own database, a lock, a lease), or one
 * that asks again for a reason the policy has no say in (a changed request, a renewed pass), says so
 * on one of the three lines before it, as a comment: `retry-policy: <why, four words or more>`.
 *
 * Not read: tests, fixtures, generated code, and the browser Recorder extension (out of scope for
 * OpenBot, David, 8 Dec 2026).
 *
 * ci-reads: ** (every tracked TypeScript and Python file under the scanned folders, found by git ls-files)
 */
import { readFileSync } from "node:fs";
import ts from "typescript";

export type Finding = {
  file: string;
  line: number;
  kind:
    | "retry-loop"
    | "client-retries"
    | "ai-sdk-retries"
    | "policy-copy"
    | "retry-policy-without-a-reason";
  text: string;
};

/** The policy's settings, in TypeScript's names and Python's. */
const SETTINGS =
  "firstWaitMs|longestWaitMs|longestAskedWaitMs|triesByKind|backgroundRetries|inARowBeforeFallback|first_wait_ms|longest_wait_ms|longest_asked_wait_ms|tries_by_kind|background_retries|in_a_row_before_fallback";

/**
 * A setting of the policy given a number or an object of numbers: `longestWaitMs: 32_000`. Not one
 * that reads the policy (`{ ...RETRY_POLICY.longestAskedWaitMs }`).
 */
const SETTING_COPY = new RegExp(
  `\\b(?:${SETTINGS})\\b["']?\\s*(?::(?!:)|=(?!=))\\s*(?=[-0-9{])(?![^,;\\n]*\\b(?:RETRY_POLICY|POLICY)\\b)`,
);

/** Claude Code's own retries, set in its environment to anything but 0. */
const CLAUDE_CODE_RETRIES =
  /\bCLAUDE_CODE_MAX_RETRIES\b["']?\]?\s*(?::(?!:)|=(?!=))\s*["']?([^"',;\s)}\]]+)/;

/** The files that are the policy itself. */
const POLICY_FILES = /(^|\/)shared\/(model-retry\.(ts|json)|model_retry\.py)$/;

/** Copies of the policy, read as text, line by line (TypeScript and Python alike). */
function scanCopies(file: string, text: string, marker: RegExp): Finding[] {
  if (POLICY_FILES.test(file)) return [];
  const lines = text.split("\n");
  const found: Finding[] = [];
  const flag = (at: number, kind: Finding["kind"]) => {
    const flagged = finding(file, lines, at, kind, marker);
    if (flagged) found.push(flagged);
  };
  for (const [at, line] of lines.entries()) {
    // A comment says what a setting is; it sets nothing.
    if (/^\s*(\/\/|\*|\/\*|#)/.test(line)) continue;
    const claudeCode = CLAUDE_CODE_RETRIES.exec(line);
    if (claudeCode && claudeCode[1] !== "0") flag(at, "client-retries");
    if (SETTING_COPY.test(line)) flag(at, "policy-copy");
  }
  return found;
}

/** Names that mean a loop decides by the one policy. */
export const POLICY_NAMES =
  /\b(?:sortModelFailure|sortProviderAnswer|passingFailure|personMustFix|withModelRetry|withGatewayRetries|new Retries|sort_model_failure|sort_provider_answer|passing_failure|person_must_fix|ModelRetries)\b/;

const RETRY_WORDS =
  /\b(?:attempts?|retr(?:y|ies|ied|ying)|tries|tried|backoff|back_off|redial(?:s|led)?)\b/i;

/** The AI SDK's calls that ask a model, by the module they come from. */
const AI_SDK_CALLS: Record<string, string[]> = {
  ai: [
    "generateText",
    "streamText",
    "generateObject",
    "streamObject",
    "generateImage",
    "embed",
    "embedMany",
  ],
};

const MARKER_TS = /\/\/\s*retry-policy:\s*(.*)$/;
const MARKER_PY = /#\s*retry-policy:\s*(.*)$/;

/** Where the code that calls models, tools and Bots lives, per repository. */
export const OPENBOT_FOLDERS = [/^agent-[^/]+\//, /^shared\//];
export const BACKEND_FOLDERS = [/^server\/src\//, /^toolkit\/src\//];

export function isRead(file: string, folders: RegExp[]): boolean {
  if (!/\.(ts|tsx|mts|py)$/.test(file) || /\.d\.ts$/.test(file)) return false;
  if (!folders.some((folder) => folder.test(file))) return false;
  if (/(^|\/)(node_modules|dist|build|vendor|fixtures|generated)\//.test(file))
    return false;
  if (/^extension\//.test(file)) return false;
  if (/(^|\/)(tests?|__tests__|e2e|test-support|evals?)\//.test(file))
    return false;
  if (/(^|\/)(test_[^/]*|conftest)\.py$/.test(file)) return false;
  return !/\.(test|spec|e2e)\.(ts|tsx|mts)$/.test(file);
}

/** The marker on one of the three lines up to `line`, read: absent, too short, or given. */
function markerAt(
  lines: string[],
  line: number,
  marker: RegExp,
): { said: "absent" | "short" | "given"; at: number } {
  for (let at = line; at >= Math.max(0, line - 3); at--) {
    const match = marker.exec(lines[at] ?? "");
    if (!match) continue;
    return {
      said:
        (match[1] ?? "").trim().split(/\s+/).filter(Boolean).length >= 4
          ? "given"
          : "short",
      at,
    };
  }
  return { said: "absent", at: line };
}

function finding(
  file: string,
  lines: string[],
  line: number,
  kind: Finding["kind"],
  marker: RegExp,
): Finding | undefined {
  const { said, at } = markerAt(lines, line, marker);
  if (said === "given") return undefined;
  return {
    file,
    line: at + 1,
    kind: said === "short" ? "retry-policy-without-a-reason" : kind,
    text: (lines[at] ?? "").trim().slice(0, 100),
  };
}

/**
 * A loop that asks again: its own head counts tries (`for (let attempt = 0; ...)`, `while (tries <
 * 3)`, `for (const attempt of [...])`), or it runs until told to stop (`for (;;)`, `while (true)`)
 * and its body speaks of trying again. A loop over a queue's claimed items, whose items carry an
 * attempt count, is not one.
 */
function asksAgain(
  node:
    | ts.ForStatement
    | ts.ForOfStatement
    | ts.ForInStatement
    | ts.WhileStatement
    | ts.DoStatement,
  source: ts.SourceFile,
): boolean {
  const head = ts.isForStatement(node)
    ? [node.initializer, node.condition, node.incrementor]
    : ts.isForOfStatement(node) || ts.isForInStatement(node)
      ? [node.initializer]
      : [node.expression];
  const headText = head.map((part) => part?.getText(source) ?? "").join(" ");
  if (RETRY_WORDS.test(headText)) return true;
  const endless = ts.isForStatement(node)
    ? !node.condition
    : (ts.isWhileStatement(node) || ts.isDoStatement(node)) &&
      node.expression.kind === ts.SyntaxKind.TrueKeyword;
  return endless && RETRY_WORDS.test(node.statement.getText(source));
}

export function scanTypeScript(file: string, text: string): Finding[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines = text.split("\n");
  const found: Finding[] = [];
  const lineOf = (node: ts.Node) =>
    source.getLineAndCharacterOfPosition(node.getStart(source)).line;
  const catches = (node: ts.Node): boolean => {
    let caught = false;
    const look = (at: ts.Node): void => {
      if (caught) return;
      // A function inside the loop is its own code, not the loop's.
      if (ts.isFunctionLike(at)) return;
      if (ts.isTryStatement(at) && at.catchClause) caught = true;
      // A promise's own catch: `.catch(` in the loop, or a rejection handler, `.then(read, failed)`.
      if (
        ts.isCallExpression(at) &&
        ts.isPropertyAccessExpression(at.expression) &&
        (at.expression.name.text === "catch" ||
          (at.expression.name.text === "then" && at.arguments.length >= 2))
      )
        caught = true;
      at.forEachChild(look);
    };
    node.forEachChild(look);
    return caught;
  };
  const visit = (node: ts.Node): void => {
    if (
      ts.isForStatement(node) ||
      ts.isForOfStatement(node) ||
      ts.isForInStatement(node) ||
      ts.isWhileStatement(node) ||
      ts.isDoStatement(node)
    ) {
      const said = node.getText(source);
      if (
        asksAgain(node, source) &&
        !POLICY_NAMES.test(said) &&
        catches(node)
      ) {
        const flagged = finding(
          file,
          lines,
          lineOf(node),
          "retry-loop",
          MARKER_TS,
        );
        if (flagged) found.push(flagged);
      }
    }
    // A client's own retries left on.
    if (
      ts.isPropertyAssignment(node) &&
      /^(?:maxRetries|max_retries)$/.test(node.name.getText(source)) &&
      !(
        ts.isNumericLiteral(node.initializer) &&
        Number(node.initializer.text) === 0
      )
    ) {
      const flagged = finding(
        file,
        lines,
        lineOf(node),
        "client-retries",
        MARKER_TS,
      );
      if (flagged) found.push(flagged);
    }
    // An AI SDK call or a Mastra Agent that leaves the AI SDK's own retries at its default.
    const callee =
      ts.isCallExpression(node) && ts.isIdentifier(node.expression)
        ? node.expression.text
        : ts.isNewExpression(node) && ts.isIdentifier(node.expression)
          ? node.expression.text
          : undefined;
    if (
      callee &&
      (ts.isCallExpression(node) || ts.isNewExpression(node)) &&
      aiSdk.has(callee) &&
      !/\bmaxRetries\b/.test(
        node.arguments?.map((argument) => argument.getText(source)).join(" ") ??
          "",
      )
    ) {
      const flagged = finding(
        file,
        lines,
        lineOf(node),
        "ai-sdk-retries",
        MARKER_TS,
      );
      if (flagged) found.push(flagged);
    }
    node.forEachChild(visit);
  };
  /** The AI SDK's calls and Mastra's Agent, by the names this file imports them under. */
  const aiSdk = new Set<string>();
  for (const statement of source.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier)
    )
      continue;
    const from = statement.moduleSpecifier.text;
    const names =
      AI_SDK_CALLS[from] ??
      (/^@mastra\/core(\/agent)?$/.test(from) ? ["Agent"] : []);
    const bindings = statement.importClause?.namedBindings;
    if (!bindings || !ts.isNamedImports(bindings)) continue;
    for (const element of bindings.elements) {
      const imported = (element.propertyName ?? element.name).text;
      if (names.includes(imported)) aiSdk.add(element.name.text);
    }
  }
  visit(source);
  return found.sort((a, b) => a.line - b.line);
}

const INDENT = (line: string) => line.length - line.trimStart().length;

export function scanPython(file: string, text: string): Finding[] {
  const lines = text.split("\n");
  const found: Finding[] = [];
  for (let at = 0; at < lines.length; at++) {
    const line = lines[at] ?? "";
    const head = line.trimStart();
    if (/^(?:async\s+)?(?:for|while)\b.*:\s*(?:#.*)?$/.test(head)) {
      const indent = INDENT(line);
      const body: string[] = [line];
      for (let next = at + 1; next < lines.length; next++) {
        const each = lines[next] ?? "";
        if (each.trim() && INDENT(each) <= indent) break;
        body.push(each);
      }
      const said = body.join("\n");
      // As asksAgain: the head counts tries, or an endless loop's body speaks of trying again.
      const asks =
        RETRY_WORDS.test(head.replace(/#.*$/, "")) ||
        (/^while\s+True\s*:/.test(head) && RETRY_WORDS.test(said)) ||
        // `for _ in range(3):` around a call: tries, counted without a name.
        /^(?:async\s+)?for\s+_\s+in\s+range\(/.test(head);
      if (asks && /^\s*except\b/m.test(said) && !POLICY_NAMES.test(said)) {
        const flagged = finding(file, lines, at, "retry-loop", MARKER_PY);
        if (flagged) found.push(flagged);
      }
    }
    // A client's own retries left on: `max_retries=2`, `max_retries=retries`.
    const client = /\bmax_retries["']?\s*[=:]\s*([^,)}\s]+)/.exec(line);
    if (client && client[1] !== "0" && !/^\s*#/.test(line)) {
      const flagged = finding(file, lines, at, "client-retries", MARKER_PY);
      if (flagged) found.push(flagged);
    }
  }
  return found;
}

export function scanFile(file: string, text: string): Finding[] {
  const python = file.endsWith(".py");
  return [
    ...(python ? scanPython(file, text) : scanTypeScript(file, text)),
    ...scanCopies(file, text, python ? MARKER_PY : MARKER_TS),
  ].sort((a, b) => a.line - b.line);
}

/** Every finding in the tracked files of a checkout, under `folders`. */
export function scanRepository(root: string, folders: RegExp[]): Finding[] {
  const listed = Bun.spawnSync(["git", "-C", root, "ls-files", "-z"]);
  if (listed.exitCode !== 0)
    throw new Error(`git ls-files failed in ${root}: ${listed.stderr}`);
  const found: Finding[] = [];
  for (const file of listed.stdout.toString().split("\0").filter(Boolean)) {
    if (!isRead(file, folders)) continue;
    let text: string;
    try {
      text = readFileSync(`${root}/${file}`, "utf8");
    } catch {
      continue;
    }
    found.push(...scanFile(file, text));
  }
  return found;
}

if (import.meta.main) {
  const root = process.argv[2] ?? new URL("..", import.meta.url).pathname;
  const folders =
    process.argv[3] === "backend" ? BACKEND_FOLDERS : OPENBOT_FOLDERS;
  const found = scanRepository(root, folders);
  for (const { file, line, kind, text } of found)
    console.log(`${file}:${line} ${kind}: ${text}`);
  console.log(`${found.length} retry loop(s) outside the one retry policy.`);
  process.exit(found.length > 0 ? 1 : 0);
}
