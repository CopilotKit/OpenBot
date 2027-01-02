import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, getConfig, render } from "@testing-library/react";
import { useEffect, useState } from "react";
import ts from "typescript";
import { FIND_WITHIN_MS } from "../../tests/support/wait-until";
import { settleReactWork } from "./settle-react-work";

/**
 * A TESTING LIBRARY WAIT WAITS AS LONG AS A BUSY MACHINE NEEDS, AND NO TEST WRITES A SHORTER ONE.
 *
 * Testing Library's waits give up after one second unless told otherwise, and a screen's first
 * drawing took 1.0 to 1.6 s on a busy machine: tests that passed alone failed in a loaded run
 * (settings-tool-cards-history-sync and settings-tool-cards-organization, on their first card). Each
 * time, the fix was a 2 or 3 s limit written into the one wait that failed, and the next test's
 * wait failed the same way. So every wait now waits FIND_WITHIN_MS unless it says otherwise
 * (tests/support/wait-until.ts, set by app/tests/preload.ts), and this file fails:
 *
 * - a wait that finds something drawn after Testing Library's one second, with no limit of its own,
 *   and Testing Library's limit inside a test being anything but FIND_WITHIN_MS;
 * - a `findBy…`, `findAllBy…`, `waitFor` or `waitForElementToBeRemoved` of Testing Library's, in any
 *   file of the web app, given a limit under FIND_WITHIN_MS written as a bare number. A shorter limit
 *   that is a claim about speed ("at once", "before the next read") is kept under a name that says
 *   so: `const BEFORE_ANY_POLL_MS = 2_000;`, then `{ timeout: BEFORE_ANY_POLL_MS }`.
 *
 * Playwright's `locator.waitFor` and a file's own `waitFor` are not Testing Library's, and are left
 * alone.
 */

setDefaultTimeout(15_000);

const APP = join(import.meta.dir, "..");
const FIND = /^find(All)?By\w+$/;

/** A number written down: a literal, or arithmetic on literals. Undefined for anything named. */
function written(node: ts.Expression): number | undefined {
  if (ts.isNumericLiteral(node)) return Number(node.text.replaceAll("_", ""));
  if (ts.isParenthesizedExpression(node)) return written(node.expression);
  if (ts.isBinaryExpression(node)) {
    const a = written(node.left);
    const b = written(node.right);
    if (a === undefined || b === undefined) return undefined;
    if (node.operatorToken.kind === ts.SyntaxKind.AsteriskToken) return a * b;
    if (node.operatorToken.kind === ts.SyntaxKind.PlusToken) return a + b;
    if (node.operatorToken.kind === ts.SyntaxKind.MinusToken) return a - b;
  }
  return undefined;
}

/** Every Testing Library wait in `source` given a bare-number limit under FIND_WITHIN_MS. */
function shortWaits(file: string, source: string): string[] {
  if (!source.includes("timeout")) return [];
  const parsed = ts.createSourceFile(
    file,
    source,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith("x") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  // waitFor and waitForElementToBeRemoved count only as the file imports them from Testing Library.
  const waits = new Set<string>();
  for (const statement of parsed.statements) {
    if (
      !ts.isImportDeclaration(statement) ||
      !ts.isStringLiteral(statement.moduleSpecifier) ||
      !statement.moduleSpecifier.text.startsWith("@testing-library/")
    )
      continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamedImports(bindings))
      for (const element of bindings.elements)
        if (
          /^(waitFor|waitForElementToBeRemoved)$/.test(
            (element.propertyName ?? element.name).text,
          )
        )
          waits.add(element.name.text);
  }
  const found: string[] = [];
  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : "";
      const testingLibrarys =
        FIND.test(name) || (ts.isIdentifier(callee) && waits.has(name));
      const options = node.arguments.at(-1);
      if (testingLibrarys && options && ts.isObjectLiteralExpression(options))
        for (const property of options.properties) {
          if (
            !ts.isPropertyAssignment(property) ||
            !ts.isIdentifier(property.name) ||
            property.name.text !== "timeout"
          )
            continue;
          const ms = written(property.initializer);
          if (ms !== undefined && ms < FIND_WITHIN_MS) {
            const line =
              parsed.getLineAndCharacterOfPosition(property.getStart()).line +
              1;
            found.push(
              `${file}:${line}: ${name} given ${property.initializer.getText(parsed)} ms, under the ${FIND_WITHIN_MS} ms every wait gets (tests/support/wait-until.ts). Leave the limit out; or, where the shorter limit is the claim under test, give it a name that says so.`,
            );
          }
        }
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return found;
}

function appFiles(): string[] {
  const listed = Bun.spawnSync(["git", "ls-files", "*.ts", "*.tsx"], {
    cwd: APP,
  });
  return listed.stdout.toString().split("\n").filter(Boolean);
}

describe("no wait writes a limit shorter than every wait gets", () => {
  test("in any file of the web app", () => {
    const found = appFiles().flatMap((file) =>
      shortWaits(file, readFileSync(join(APP, file), "utf8")),
    );
    expect(found).toEqual([]);
  });

  test("and what it finds and leaves alone", () => {
    const planted = `
      import { waitFor } from "@testing-library/react";
      const BEFORE_ANY_POLL_MS = 2_000;
      await view.findByText("a", {}, { timeout: 3000 });
      await view.findAllByRole("row", undefined, { timeout: 2 * 1_000 });
      await waitFor(() => check(), { timeout: 3_000 });
      await view.findByText("b", {}, { timeout: BEFORE_ANY_POLL_MS });
      await view.findByText("c", {}, { timeout: 15_000 });
      await view.findByText("d");
      await page.locator("x").waitFor({ timeout: 1_000 });
    `;
    expect(
      shortWaits("planted.test.tsx", planted).map((line) =>
        line.split(":").slice(0, 2).join(":"),
      ),
    ).toEqual([
      "planted.test.tsx:4",
      "planted.test.tsx:5",
      "planted.test.tsx:6",
    ]);
    const ownWaitFor = `
      async function waitFor(check: () => boolean, o: { timeout: number }) {}
      await waitFor(() => true, { timeout: 500 });
    `;
    expect(shortWaits("own.test.ts", ownWaitFor)).toEqual([]);
  });
});

describe("a wait with no limit of its own", () => {
  beforeAll(() => {
    GlobalRegistrator.register({ url: "http://localhost/" });
  });
  afterEach(() => {
    cleanup();
  });
  afterAll(async () => {
    await settleReactWork();
    GlobalRegistrator.unregister();
  });

  test("waits the shared limit, not Testing Library's one second", () => {
    expect(getConfig().asyncUtilTimeout).toBe(FIND_WITHIN_MS);
  });

  /** Drawn only after `ms`, as a screen a busy machine draws slowly. */
  function Late({ ms }: { ms: number }) {
    const [drawn, setDrawn] = useState(false);
    useEffect(() => {
      const timer = setTimeout(() => setDrawn(true), ms);
      return () => clearTimeout(timer);
    }, [ms]);
    return drawn ? <p>Drawn at last</p> : <p>Drawing</p>;
  }

  test("finds what a busy machine drew after Testing Library's one second", async () => {
    const view = render(<Late ms={1_500} />);
    expect(await view.findByText("Drawn at last")).toBeTruthy();
  });
});
