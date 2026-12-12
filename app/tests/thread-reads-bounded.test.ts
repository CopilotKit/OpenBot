import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";

// It reads the app's, the phone's and the desktop's source trees, which grow (scripts/test-timeouts.ts).
setDefaultTimeout(30_000);

/**
 * GUARD: NO APP READS A WHOLE CONVERSATION FROM A SERVER THAT PAGES, UNLESS IT SAYS WHY.
 *
 * On OpenBot Cloud, 11 and 12 December 2026, servers ran out of memory reading and parsing whole
 * conversations, one of them 37,515 messages (109 MB). The server now reads a thread a window at a
 * time and answers a page when it is asked for one. A read from an app that names no page is still
 * answered whole, for the released apps that ask that way, so every read the apps make names its
 * window: a page size (`pageSize`, `limit`), a cursor (`before`, `after`, `cursor`), or says beside
 * it why it reads the whole conversation (`// whole conversation: <why>`), or that the window is its
 * caller's (`// window from the caller: <why>`).
 *
 * Found are:
 * - a call of `readThreadMessages` or `readOlderThreadMessages` (`app/src/lib/copilot/thread-messages.ts`),
 *   the readers of `GET /api/copilotkit/threads/:threadId/messages`;
 * - a call of the generated `listConversationMessages`, the client of
 *   `GET /api/v2/organizations/:organizationId/conversations/:conversationId/messages`;
 * - an address of either written out (`/threads/…/messages`, `/conversations/…/messages`).
 *
 * The options a call is given are read where they are written: an object, a constant in the same
 * file holding one, or a parameter whose type names its fields. Not read: the generated clients
 * (which declare the calls, not make them), tests, and comments.
 *
 * The backend holds its own reads to the same rule (its `server/tests/thread-reads-bounded.test.ts`).
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOTS = ["app/src", "mobile/app", "mobile/src", "desktop/src", "shared"];
const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "generated",
  "dist",
  "tests",
  "__tests__",
]);
const IS_SOURCE = /\.tsx?$/;
const IS_TEST = /\.(test|spec|probe)\.tsx?$/;

const READERS = new Set([
  "readThreadMessages",
  "readOlderThreadMessages",
  "listConversationMessages",
]);
/** The fields that name a window. */
const WINDOW = new Set(["pageSize", "limit", "before", "after", "cursor"]);
const MARKERS = ["whole conversation:", "window from the caller:"];
/** A conversation's messages addressed by their path. */
const BY_PATH = /\/(threads|conversations)\/[^/\s]*\/messages(\?|$)/;

function* sourceFiles(path: string): Generator<string> {
  const full = join(REPO, path);
  const found = statSync(full, { throwIfNoEntry: false });
  if (!found) return;
  if (!found.isDirectory()) {
    if (IS_SOURCE.test(path) && !IS_TEST.test(path)) yield path;
    return;
  }
  for (const name of readdirSync(full)) {
    if (SKIPPED_DIRECTORIES.has(name)) continue;
    yield* sourceFiles(join(path, name));
  }
}

export type Read = {
  file: string;
  line: number;
  what: string;
  bounded: boolean;
};

/** The text a string or a template holds, with each interpolation as `{}`. */
function said(node: ts.Node): string | null {
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node))
    return node.text;
  if (ts.isTemplateExpression(node))
    return (
      node.head.text +
      node.templateSpans.map((span) => `{}${span.literal.text}`).join("")
    );
  return null;
}

/** Every conversation read a file makes, and whether each names its window or says why not. */
export function threadReads(file: string, text: string): Read[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const lines = text.split("\n");

  /**
   * The constant or parameter a name refers to where it is used: the nearest declaration of it in
   * the scopes around the use (a function's parameters, a block's or the file's constants).
   */
  const declarationOf = (
    name: ts.Identifier,
  ): ts.VariableDeclaration | ts.ParameterDeclaration | undefined => {
    for (let scope = name.parent; scope; scope = scope.parent) {
      if (ts.isFunctionLike(scope)) {
        const parameter = scope.parameters.find(
          (each) => ts.isIdentifier(each.name) && each.name.text === name.text,
        );
        if (parameter) return parameter;
      }
      if (
        ts.isBlock(scope) ||
        ts.isSourceFile(scope) ||
        ts.isModuleBlock(scope)
      )
        for (const statement of scope.statements) {
          if (!ts.isVariableStatement(statement)) continue;
          const variable = statement.declarationList.declarations.find(
            (each) =>
              ts.isIdentifier(each.name) && each.name.text === name.text,
          );
          if (variable) return variable;
        }
    }
    return undefined;
  };

  /** Whether a type names a window among its fields. */
  const typeNamesWindow = (type: ts.TypeNode | undefined): boolean => {
    if (!type) return false;
    if (ts.isTypeLiteralNode(type))
      return type.members.some(
        (member) =>
          member.name !== undefined &&
          WINDOW.has(member.name.getText(source)) &&
          // An optional field can be left out, which is a whole read.
          !(ts.isPropertySignature(member) && member.questionToken),
      );
    if (ts.isIntersectionTypeNode(type))
      return type.types.some(typeNamesWindow);
    return false;
  };

  /** Whether the options a read is given name a window. */
  const namesWindow = (node: ts.Node | undefined, depth = 0): boolean => {
    if (!node || depth > 8) return false;
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isAsExpression(node) ||
      ts.isSatisfiesExpression(node) ||
      ts.isNonNullExpression(node)
    )
      return namesWindow(node.expression, depth + 1);
    // `paged ? { pageSize } : {}`: a page wherever the server pages, which is what is guarded.
    if (ts.isConditionalExpression(node))
      return (
        namesWindow(node.whenTrue, depth + 1) ||
        namesWindow(node.whenFalse, depth + 1)
      );
    if (ts.isObjectLiteralExpression(node))
      return node.properties.some((property) => {
        if (ts.isSpreadAssignment(property))
          return namesWindow(property.expression, depth + 1);
        return (
          property.name !== undefined &&
          WINDOW.has(property.name.getText(source))
        );
      });
    if (ts.isIdentifier(node)) {
      const declaration = declarationOf(node);
      if (!declaration) return false;
      if (ts.isVariableDeclaration(declaration))
        return (
          typeNamesWindow(declaration.type) ||
          namesWindow(declaration.initializer, depth + 1)
        );
      return typeNamesWindow(declaration.type);
    }
    return false;
  };

  /** A marker on the read's own lines, or on the three lines just above it. */
  const markedAt = (node: ts.Node): boolean => {
    const start = source.getLineAndCharacterOfPosition(
      node.getStart(source),
    ).line;
    const end = source.getLineAndCharacterOfPosition(node.getEnd()).line;
    const near = lines.slice(Math.max(0, start - 3), end + 1).join("\n");
    return MARKERS.some((marker) => near.includes(marker));
  };

  const reads: Read[] = [];
  const found = (node: ts.Node, what: string, window: boolean) =>
    reads.push({
      file,
      line:
        source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1,
      what,
      bounded: window || markedAt(node),
    });

  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const callee = ts.isPropertyAccessExpression(node.expression)
        ? node.expression.name.text
        : ts.isIdentifier(node.expression)
          ? node.expression.text
          : undefined;
      if (callee !== undefined && READERS.has(callee)) {
        // readOlderThreadMessages(threadId, agentId, before, ...) always reads before a message.
        const window =
          callee === "readOlderThreadMessages"
            ? true
            : namesWindow(node.arguments[2]);
        found(node, `${callee}(…)`, window);
      }
    }
    const words = said(node);
    if (words !== null && BY_PATH.test(words)) found(node, words, false);
    ts.forEachChild(node, visit);
  };
  visit(source);
  return reads;
}

let everyReadOnce: Read[] | undefined;
function everyRead(): Read[] {
  everyReadOnce ??= ROOTS.flatMap((root) =>
    [...sourceFiles(root)].flatMap((file) =>
      threadReads(file, readFileSync(join(REPO, file), "utf8")),
    ),
  );
  return everyReadOnce;
}

test("every read of a conversation's messages in the apps names its window, or says why it reads the whole conversation", () => {
  const reads = everyRead();
  // The guard reads what it guards: the reads the apps make are all found.
  expect(reads.length).toBeGreaterThanOrEqual(10);
  // Each line is a file, its line and the read. Pass `pageSize` (HISTORY_PAGE) or a cursor, or say
  // beside it `// whole conversation: <why>`.
  expect(
    reads
      .filter((read) => !read.bounded)
      .map((read) => `${read.file}:${read.line}: ${read.what}`),
  ).toEqual([]);
});

/** How an interpolation opens in the sample code below, written so this file holds none of its own there. */
const OPEN = ["$", "{"].join("");

test("the scan finds each way of reading a whole conversation, and passes each window", () => {
  const reads = threadReads(
    "app/src/example.ts",
    [
      // 1: a whole read.
      "readThreadMessages(thread, agent, { share });",
      // 2: no options at all.
      "readThreadMessages(thread, agent);",
      // 3: a page.
      "readThreadMessages(thread, agent, { share, pageSize: HISTORY_PAGE });",
      // 4-5: a constant holding a page.
      "const opening = { share, pageSize: size };",
      "readThreadMessages(thread, agent, opening);",
      // 6: a page given by a spread, where the server pages.
      "readThreadMessages(thread, agent, { ...(paged ? { pageSize: 100 } : {}) });",
      // 7: the REST client with a limit.
      "listConversationMessages(org, id, { limit: 50 });",
      // 8: the REST client with none.
      "listConversationMessages(org, id, { botId });",
      // 9: an address written out.
      `fetch(\`/api/copilotkit/threads/${OPEN}id}/messages?agentId=a\`);`,
      // 10-11: a parameter whose type requires a limit, and one where it is optional.
      "function a(query: { limit: number }) { return listConversationMessages(o, c, query); }",
      "function b(query: { limit?: number }) { return listConversationMessages(o, c, query); }",
      // 12: an older page.
      "readOlderThreadMessages(thread, agent, before);",
      // 13-15: a whole read that says why, beside it.
      "// whole conversation: a server that doesn't page answers all of it anyway.",
      "readThreadMessages(thread, agent, {",
      "  deadlineMs: 1 });",
    ].join("\n"),
  );
  expect(
    reads.map((read) => `${read.line}: ${read.what} ${read.bounded}`),
  ).toEqual([
    "1: readThreadMessages(…) false",
    "2: readThreadMessages(…) false",
    "3: readThreadMessages(…) true",
    "5: readThreadMessages(…) true",
    "6: readThreadMessages(…) true",
    "7: listConversationMessages(…) true",
    "8: listConversationMessages(…) false",
    "9: /api/copilotkit/threads/{}/messages?agentId=a false",
    "10: listConversationMessages(…) true",
    "11: listConversationMessages(…) false",
    "12: readOlderThreadMessages(…) true",
    "14: readThreadMessages(…) true",
  ]);
});
