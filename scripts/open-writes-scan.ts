/**
 * OPENING A SCREEN NEVER DOES ANYTHING; A PRESS DOES. This finds every write the apps send because a
 * screen opened, rather than because a person pressed something: in the web app (app/src), OpenBot
 * Mobile (mobile/app, mobile/src) and OpenBot Desktop's window (desktop/src).
 *
 * WHY. A GET asks for no change (RFC 9110, 9.2.1 "Safe Methods"), and React keeps a request a
 * particular interaction causes in that interaction's handler, never in an Effect ("You Might Not Need
 * an Effect", "Sending a POST request"). Opening the Chief of Staff set it up and started its first
 * look from an Effect (lib/plan/work-on-open.ts), and nothing saw it: a test even pinned the write.
 *
 * WHAT RUNS ON OPEN, and so is read:
 * - an Effect: `useEffect`, `useLayoutEffect`, `useInsertionEffect`, and Expo Router's `useFocusEffect`;
 * - a route's `loader`, `beforeLoad` and `onEnter`;
 * - a query's `queryFn`, which runs when the screen that reads it opens;
 * - a screen or hook's own body as it draws (`useMemo`, `useState`'s first value included), and what
 *   it hands a hook or a component of ours that runs it as it opens: the way `useWorkOnOpen(key,
 *   start)` ran a set-up it was handed, from its Effect.
 *
 * WHAT A WRITE IS: a TanStack mutation's `mutate` or `mutateAsync`; a request whose method is POST,
 * PUT, PATCH or DELETE (a `method:` the request names, or the method a call is handed, as
 * `xhr.open("POST", …)`), which is how every generated client operation and every `client`/`fetch`
 * write says it; `navigator.sendBeacon`; and OpenBot Desktop's commands that start, stop or change
 * something on the computer (`invoke("start_stack")`).
 *
 * HOW. Every file is parsed on its own with the TypeScript compiler (no type check, so it takes
 * seconds) and a call is followed to what it calls: a function in the same file, or one imported from
 * another file of ours (`@/…` and relative imports, re-exports included), the generated clients
 * included. A function a call hands to a library (`then`, `map`, `setTimeout`) is taken to run then;
 * one it hands to a hook it doesn't know, an event listener or a subscription (`use…`, `on…`,
 * `addEventListener`, `subscribe`) is taken to run later, on that event. A function defined and not
 * run (an `onClick`, a `mutationFn`, a `useCallback`) is not followed until something runs it.
 *
 * WHAT IT DOESN'T SEE: a write behind a value it can't follow without types (a method called on an
 * object a hook of ours returns, `work.run()`), or behind a module-level variable that changes. Those
 * are the shapes a review still has to catch.
 */

import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { dirname, join, normalize } from "node:path";
import ts from "typescript";

/** The folders read: each app's own code. */
export const ROOTS = ["app/src", "mobile/app", "mobile/src", "desktop/src"];
const SKIPPED = new Set([
  "node_modules",
  "generated",
  "dist",
  "tests",
  "fakeNative",
]);
const NOT_APP_CODE =
  /\.(test|spec|probe|fixture|harness|d)\.tsx?$|\.browser\.[a-z.]*\.?tsx?$/;

/** Where a write was found to run on open. */
export type Hit = {
  file: string;
  /** The screen, hook or function it sits in. */
  in: string;
  /** What runs it: `useEffect`, `loader`, `queryFn`, or `render` for a screen's or hook's own body. */
  how: string;
  /**
   * What it writes: the operation (`recordOnboardingEvent`), the Desktop command
   * (`invoke("start_stack")`), or `mutate` for a mutation.
   */
  writes: string;
  line: number;
  /** From what opens to the write, each step a call. */
  chain: string[];
};

/** The operation a chain ends in: the call that names its method, or the write itself. */
function operationOf(chain: string[]): string {
  const last = chain.length - 1;
  const named =
    / request$|^jsonRequestOptions\(|^\w+\("(POST|PUT|PATCH|DELETE)"\)$/i;
  return named.test(chain[last]) && last > 0 ? chain[last - 1] : chain[last];
}

/** A file's text by its path from the repository's root, or undefined when there is none. */
export type Reader = (path: string) => string | undefined;

const EFFECTS = new Set([
  "useEffect",
  "useLayoutEffect",
  "useInsertionEffect",
  "useFocusEffect",
]);
/** Hooks that run the function they're handed as the screen draws. */
const RUN_AS_DRAWN = new Set(["useMemo", "useState", "useReducer"]);
/** Route and query options that run as a screen opens. */
const OPENERS = new Set(["loader", "beforeLoad", "onEnter", "queryFn"]);
/** Calls that keep a function for later, an event or a press: not run now. So do setters (`setResume`). */
const KEEPS_FOR_LATER =
  /^(use[A-Z0-9]|on[A-Z]|on$|once$|off$|addEventListener$|removeEventListener$|subscribe$|listen$|watch$|register|forwardRef$|memo$|createContext$|lazy$)/;
const WRITE_METHOD = /^(POST|PUT|PATCH|DELETE)$/i;
const MUTATES = new Set(["mutate", "mutateAsync"]);
/** OpenBot Desktop's commands that start, stop or change something on the computer. */
const DESKTOP_CHANGE =
  /^(start|stop|upgrade_and|reset|use|install|uninstall|remove|delete|record|set|save|create|keep|download|restart)_|^move_engine/;
/**
 * The one way each app sends a request. What it sends is said where it is called (the method a
 * generated operation or a `client` call names), and is judged there: what the transport itself may
 * send on any request's behalf (a sign-in renewed after a refusal) is no write a screen asked for.
 */
const TRANSPORT = new Set([
  "app/src/lib/api/request.ts",
  "app/src/lib/client.ts",
]);
/** Library calls that run a function handed to them by name, now or as a timer fires. */
const RUNS_NAMED =
  /^(then|catch|finally|map|forEach|filter|flatMap|some|every|reduce|find|findIndex|sort|setTimeout|setInterval|queueMicrotask|requestAnimationFrame|requestIdleCallback|startTransition|whenFree)$/;

type Fn = ts.SignatureDeclaration & { body?: ts.Node };
type Value =
  | { kind: "fn"; fn: Fn; name: string }
  | { kind: "write"; what: string }
  | { kind: "param"; owner: Fn; key: string };
type Event =
  | { kind: "write"; chain: string[]; at: ts.Node }
  | { kind: "runs"; key: string; chain: string[] }
  | { kind: "read"; chain: string[] };
/** `reads`: it sends a GET, or an operation the API says writes nothing. */
type Summary = {
  writes: string[] | null;
  reads: boolean;
  runs: Map<string, string[]>;
};
const READ_METHOD = /^(GET|HEAD)$/i;

function isFn(node: ts.Node): node is Fn {
  return (
    ts.isArrowFunction(node) ||
    ts.isFunctionExpression(node) ||
    ts.isFunctionDeclaration(node) ||
    ts.isMethodDeclaration(node)
  );
}

function strip(node: ts.Expression): ts.Expression {
  let at = node;
  while (
    ts.isParenthesizedExpression(at) ||
    ts.isAsExpression(at) ||
    ts.isNonNullExpression(at) ||
    ts.isSatisfiesExpression(at) ||
    ts.isTypeAssertionExpression(at)
  )
    at = at.expression;
  return at;
}

/** The name a call is made by: `f` in `f()`, `b` in `a.b()`. */
function calledName(call: ts.CallExpression): string {
  const callee = strip(call.expression);
  if (ts.isIdentifier(callee)) return callee.text;
  if (ts.isPropertyAccessExpression(callee)) return callee.name.text;
  return "";
}

/** The name a function goes by: its own, or the variable or property it is. */
export function fnName(fn: ts.Node): string {
  if ((ts.isFunctionDeclaration(fn) || ts.isFunctionExpression(fn)) && fn.name)
    return fn.name.text;
  if (ts.isMethodDeclaration(fn)) return fn.name.getText();
  let at: ts.Node = fn.parent;
  while (at && (ts.isCallExpression(at) || ts.isParenthesizedExpression(at)))
    at = at.parent;
  if (at && ts.isVariableDeclaration(at) && ts.isIdentifier(at.name))
    return at.name.text;
  if (at && ts.isPropertyAssignment(at)) return at.name.getText();
  if (at && ts.isExportAssignment(at)) return "default";
  return "(anonymous)";
}

/** The screen, hook or function a node sits in, for the report. */
function enclosing(node: ts.Node): string {
  for (let at = node.parent; at; at = at.parent) {
    if (isFn(at)) {
      const name = fnName(at);
      if (name !== "(anonymous)" && !OPENERS.has(name)) return name;
    }
  }
  // A route's options: the route (`export const Route = createFileRoute(…)({ beforeLoad })`).
  for (let at = node.parent; at; at = at.parent)
    if (ts.isVariableDeclaration(at) && ts.isIdentifier(at.name))
      return at.name.text;
  return "(top level)";
}

/** A screen or a hook: what draws, and runs its Effects as it opens. */
function draws(fn: Fn): boolean {
  const name = fnName(fn);
  if (/^(use[A-Z0-9]|[A-Z])/.test(name)) return true;
  if (
    /^(component|pendingComponent|errorComponent|notFoundComponent)$/.test(name)
  )
    return true;
  return (
    name === "default" ||
    (ts.isFunctionDeclaration(fn) &&
      (ts.getCombinedModifierFlags(fn) & ts.ModifierFlags.Default) !== 0)
  );
}

/** What a request's `method:` says: a write (POST, PUT, PATCH, DELETE), a read (GET), or nothing. */
function methodEvent(node: ts.PropertyAssignment): Event | undefined {
  if (
    node.name.getText() !== "method" ||
    !ts.isStringLiteralLike(node.initializer)
  )
    return undefined;
  const method = node.initializer.text;
  if (WRITE_METHOD.test(method))
    return {
      kind: "write",
      chain: [`${method.toUpperCase()} request`],
      at: node,
    };
  return READ_METHOD.test(method) ? { kind: "read", chain: [] } : undefined;
}

/** The mutation a `mutate` belongs to, by the name it's kept under or the options it's made from. */
function mutationName(holder: ts.Expression): string {
  const at = strip(holder);
  if (ts.isIdentifier(at)) return at.text;
  if (ts.isPropertyAccessExpression(at)) return at.name.text;
  if (ts.isCallExpression(at)) {
    const first = at.arguments[0] && strip(at.arguments[0]);
    return first && ts.isCallExpression(first)
      ? calledName(first)
      : calledName(at);
  }
  return "mutation";
}

/**
 * A request that asks only what a change would do (`validateOnly: true`, Google's AIP-163): it
 * writes nothing, whatever the operation.
 */
function validateOnly(call: ts.CallExpression): boolean {
  return call.arguments.some(
    (arg) =>
      ts.isObjectLiteralExpression(arg) &&
      arg.properties.some(
        (member) =>
          ts.isPropertyAssignment(member) &&
          member.name.getText() === "validateOnly" &&
          member.initializer.kind === ts.SyntaxKind.TrueKeyword,
      ),
  );
}

function bindingNames(name: ts.BindingName): { text: string; node: ts.Node }[] {
  if (ts.isIdentifier(name)) return [{ text: name.text, node: name.parent }];
  const found: { text: string; node: ts.Node }[] = [];
  for (const element of name.elements)
    if (ts.isBindingElement(element)) found.push(...bindingNames(element.name));
  return found;
}

export class OpenWrites {
  private files = new Map<string, ts.SourceFile | null>();
  private summaries = new Map<Fn, Summary>();
  private exportsSeen = new Set<string>();

  private readOnly: Set<string> | undefined;

  constructor(private read: Reader) {}

  /**
   * The API's operations that write nothing, though some are sent as POST (a read whose ids ride in
   * the body, a preview, a test against what's saved): the ones every app scope may call them with is
   * a read scope (`organizations:read`). The server holds an app's token to that scope, so an
   * operation that wrote could not keep it.
   */
  readOnlyOperations(): Set<string> {
    if (this.readOnly) return this.readOnly;
    this.readOnly = new Set();
    const spec = this.read("api/openapi.yaml") ?? "";
    for (const operation of spec.split(/\n[ \t]+operationId: /).slice(1)) {
      const id = /^[\w-]+/.exec(operation)?.[0];
      const scopes = /- appOAuth:\n((?:[ \t]+- [\w:.-]+\n)+)/.exec(
        operation,
      )?.[1];
      if (!id || !scopes) continue;
      const each = scopes
        .trim()
        .split("\n")
        .map((line) => line.replace(/^\s*-\s*/, ""));
      if (each.every((scope) => scope.endsWith(":read"))) this.readOnly.add(id);
    }
    return this.readOnly;
  }

  source(path: string): ts.SourceFile | undefined {
    if (!this.files.has(path)) {
      const text = this.read(path);
      this.files.set(
        path,
        text === undefined
          ? null
          : ts.createSourceFile(
              path,
              text,
              ts.ScriptTarget.Latest,
              true,
              path.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
            ),
      );
    }
    return this.files.get(path) ?? undefined;
  }

  /** The file of ours an import names, or undefined (a package). */
  private resolveModule(from: string, specifier: string): string | undefined {
    let base: string;
    if (specifier.startsWith("@/") && from.startsWith("app/"))
      base = `app/src/${specifier.slice(2)}`;
    else if (specifier.startsWith("."))
      base = normalize(join(dirname(from), specifier));
    else return undefined;
    for (const candidate of [
      base,
      `${base}.ts`,
      `${base}.tsx`,
      `${base}/index.ts`,
      `${base}/index.tsx`,
    ])
      if (/\.tsx?$/.test(candidate) && this.source(candidate)) return candidate;
    return undefined;
  }

  /** The declaration a file exports as `name`. */
  private exported(file: string, name: string): ts.Node | undefined {
    const key = `${file}#${name}`;
    if (this.exportsSeen.has(key)) return undefined;
    this.exportsSeen.add(key);
    try {
      const source = this.source(file);
      if (!source) return undefined;
      for (const statement of source.statements) {
        const flags = ts.canHaveModifiers(statement)
          ? ts.getCombinedModifierFlags(statement as ts.Declaration)
          : 0;
        const exported = (flags & ts.ModifierFlags.Export) !== 0;
        if (ts.isFunctionDeclaration(statement) && exported) {
          if (statement.name?.text === name) return statement;
          if (name === "default" && flags & ts.ModifierFlags.Default)
            return statement;
        }
        if (ts.isVariableStatement(statement) && exported)
          for (const declaration of statement.declarationList.declarations)
            for (const bound of bindingNames(declaration.name))
              if (bound.text === name) return bound.node;
        if (ts.isExportAssignment(statement) && name === "default")
          return statement.expression;
        if (ts.isExportDeclaration(statement) && !statement.isTypeOnly) {
          const from =
            statement.moduleSpecifier &&
            ts.isStringLiteral(statement.moduleSpecifier)
              ? this.resolveModule(file, statement.moduleSpecifier.text)
              : undefined;
          const clause = statement.exportClause;
          if (clause && ts.isNamedExports(clause)) {
            for (const element of clause.elements) {
              if (element.name.text !== name) continue;
              const local =
                element.propertyName?.getText() ?? element.name.text;
              if (statement.moduleSpecifier)
                return from ? this.exported(from, local) : undefined;
              return this.declared(source, local, source);
            }
          } else if (!clause && from) {
            const found = this.exported(from, name);
            if (found) return found;
          }
        }
      }
      return undefined;
    } finally {
      this.exportsSeen.delete(key);
    }
  }

  /** What `name` is declared as in the scopes around `at`. */
  private declared(
    source: ts.SourceFile,
    name: string,
    at: ts.Node,
  ): ts.Node | undefined {
    for (let scope: ts.Node | undefined = at; scope; scope = scope.parent) {
      if (isFn(scope))
        for (const parameter of scope.parameters)
          for (const bound of bindingNames(parameter.name))
            if (bound.text === name) return bound.node;
      const statements =
        ts.isBlock(scope) ||
        ts.isSourceFile(scope) ||
        ts.isModuleBlock(scope) ||
        ts.isCaseClause(scope) ||
        ts.isDefaultClause(scope)
          ? scope.statements
          : undefined;
      if (!statements) continue;
      for (const statement of statements) {
        if (
          ts.isFunctionDeclaration(statement) &&
          statement.name?.text === name
        )
          return statement;
        if (ts.isVariableStatement(statement))
          for (const declaration of statement.declarationList.declarations)
            for (const bound of bindingNames(declaration.name))
              if (bound.text === name) return bound.node;
        if (ts.isImportDeclaration(statement) && ts.isSourceFile(scope)) {
          const clause = statement.importClause;
          if (!clause || clause.isTypeOnly) continue;
          if (clause.name?.text === name) return clause;
          const bindings = clause.namedBindings;
          if (
            bindings &&
            ts.isNamespaceImport(bindings) &&
            bindings.name.text === name
          )
            return bindings;
          if (bindings && ts.isNamedImports(bindings))
            for (const element of bindings.elements)
              if (element.name.text === name && !element.isTypeOnly)
                return element;
        }
      }
    }
    void source;
    return undefined;
  }

  /** The module an import declaration's piece comes from, and the name it's exported as. */
  private imported(node: ts.Node): { file: string; name: string } | undefined {
    let declaration: ts.Node = node;
    while (declaration && !ts.isImportDeclaration(declaration))
      declaration = declaration.parent;
    if (!declaration || !ts.isImportDeclaration(declaration)) return undefined;
    const specifier = (declaration.moduleSpecifier as ts.StringLiteral).text;
    const file = this.resolveModule(node.getSourceFile().fileName, specifier);
    if (!file) return undefined;
    if (ts.isImportClause(node)) return { file, name: "default" };
    if (ts.isImportSpecifier(node))
      return { file, name: node.propertyName?.getText() ?? node.name.text };
    return undefined;
  }

  /** What a declaration found by `declared` or `exported` is, as a value. */
  private valueOfDeclaration(node: ts.Node, depth: number): Value | undefined {
    if (ts.isFunctionDeclaration(node))
      return { kind: "fn", fn: node, name: node.name?.text ?? "default" };
    if (ts.isVariableDeclaration(node))
      return node.initializer
        ? this.value(node.initializer, depth + 1)
        : undefined;
    if (ts.isParameter(node)) {
      const owner = node.parent as Fn;
      return {
        kind: "param",
        owner,
        key: String(owner.parameters.indexOf(node)),
      };
    }
    if (ts.isBindingElement(node)) {
      const property = node.propertyName?.getText() ?? node.name.getText();
      // Up to what the pattern destructures: a parameter, or a variable.
      let top: ts.Node = node;
      while (
        ts.isBindingElement(top) ||
        ts.isObjectBindingPattern(top) ||
        ts.isArrayBindingPattern(top)
      )
        top = top.parent;
      if (ts.isParameter(top)) {
        const owner = top.parent as Fn;
        return {
          kind: "param",
          owner,
          key: `${owner.parameters.indexOf(top)}.${property}`,
        };
      }
      if (
        MUTATES.has(property) &&
        ts.isVariableDeclaration(top) &&
        top.initializer
      )
        return this.mutationReads(top.initializer, depth)
          ? undefined
          : {
              kind: "write",
              what: `${mutationName(top.initializer)}.${property}`,
            };
      return undefined;
    }
    if (ts.isImportClause(node) || ts.isImportSpecifier(node)) {
      const from = this.imported(node);
      if (!from) return undefined;
      const declaration = this.exported(from.file, from.name);
      return declaration
        ? this.valueOfDeclaration(declaration, depth + 1)
        : undefined;
    }
    if (isFn(node)) return { kind: "fn", fn: node, name: fnName(node) };
    if (ts.isExpression(node)) return this.value(node, depth + 1);
    return undefined;
  }

  /** What an expression is, as far as running it goes. */
  value(expression: ts.Expression, depth = 0): Value | undefined {
    if (depth > 20) return undefined;
    const at = strip(expression);
    if (ts.isArrowFunction(at) || ts.isFunctionExpression(at))
      return { kind: "fn", fn: at, name: fnName(at) };
    if (ts.isIdentifier(at)) {
      const declaration = this.declared(at.getSourceFile(), at.text, at);
      return declaration
        ? this.valueOfDeclaration(declaration, depth)
        : undefined;
    }
    if (ts.isPropertyAccessExpression(at)) {
      if (MUTATES.has(at.name.text))
        return this.mutationReads(at.expression, depth)
          ? undefined
          : {
              kind: "write",
              what: `${mutationName(at.expression)}.${at.name.text}`,
            };
      if (ts.isIdentifier(at.expression)) {
        const object = this.declared(
          at.getSourceFile(),
          at.expression.text,
          at,
        );
        if (object && ts.isNamespaceImport(object)) {
          const from = this.imported(object.parent);
          const declaration = from && this.exported(from.file, at.name.text);
          return declaration
            ? this.valueOfDeclaration(declaration, depth)
            : undefined;
        }
        const base = object
          ? this.valueOfDeclaration(object, depth)
          : undefined;
        if (base?.kind === "param" && !base.key.includes("."))
          return {
            kind: "param",
            owner: base.owner,
            key: `${base.key}.${at.name.text}`,
          };
      }
      return undefined;
    }
    if (ts.isCallExpression(at)) {
      // `useCallback(fn, deps)` and its kind are `fn`, kept to run later.
      const name = calledName(at);
      if (
        /^(useCallback|useEffectEvent|useEvent|useStableCallback)$/.test(
          name,
        ) &&
        at.arguments[0]
      )
        return this.value(at.arguments[0], depth + 1);
    }
    return undefined;
  }

  /**
   * Whether a mutation only reads: its `mutationFn`, found through the `useMutation(options)` it is
   * kept from, sends no write (older pages read on a scroll, kept as a mutation for its pending
   * state). Anything not followed to its `mutationFn` is taken to write.
   */
  private mutationReads(holder: ts.Expression, depth: number): boolean {
    if (depth > 20) return false;
    let at = strip(holder);
    if (ts.isIdentifier(at)) {
      const declaration = this.declared(at.getSourceFile(), at.text, at);
      if (
        !declaration ||
        !ts.isVariableDeclaration(declaration) ||
        !declaration.initializer
      )
        return false;
      at = strip(declaration.initializer);
    }
    if (
      !ts.isCallExpression(at) ||
      calledName(at) !== "useMutation" ||
      !at.arguments[0]
    )
      return false;
    let options: ts.Node | undefined = strip(at.arguments[0]);
    if (ts.isCallExpression(options)) {
      const factory = this.value(options.expression, depth + 1);
      if (factory?.kind !== "fn" || !factory.fn.body) return false;
      const body = factory.fn.body;
      options = undefined;
      const visit = (node: ts.Node): void => {
        if (isFn(node) && node !== factory.fn) return;
        if (ts.isReturnStatement(node) && node.expression)
          options = strip(node.expression);
        ts.forEachChild(node, visit);
      };
      if (ts.isBlock(body)) visit(body);
      else options = strip(body as ts.Expression);
    }
    // TanStack's `mutationOptions({ … })` hands back the options it is given.
    const found = options as ts.Node | undefined;
    const literal =
      found && ts.isCallExpression(found) && found.arguments[0]
        ? strip(found.arguments[0])
        : found;
    if (!literal || !ts.isObjectLiteralExpression(literal)) return false;
    const member = literal.properties.find(
      (property) => property.name?.getText() === "mutationFn",
    );
    const given =
      member && ts.isPropertyAssignment(member)
        ? member.initializer
        : member && ts.isShorthandPropertyAssignment(member)
          ? member.name
          : member && ts.isMethodDeclaration(member)
            ? undefined
            : undefined;
    const run =
      member && ts.isMethodDeclaration(member)
        ? ({ kind: "fn", fn: member, name: "mutationFn" } as Value)
        : given
          ? this.value(given, depth + 1)
          : undefined;
    if (run?.kind !== "fn") return false;
    // A read it can see, and no write: a mutationFn it can't follow to a request is taken to write.
    const summary = this.summary(run.fn);
    return summary.writes === null && summary.reads;
  }

  /**
   * The functions a `useRef` called as `ref.current(…)` may hold: the one it starts with, and each
   * put in it (`ref.current = …`) in the scope that declares it. Undefined for anything else.
   */
  private keptInRef(callee: ts.Expression): Value[] | undefined {
    if (
      !ts.isPropertyAccessExpression(callee) ||
      callee.name.text !== "current" ||
      !ts.isIdentifier(callee.expression)
    )
      return undefined;
    const name = callee.expression.text;
    const declaration = this.declared(callee.getSourceFile(), name, callee);
    if (
      !declaration ||
      !ts.isVariableDeclaration(declaration) ||
      !declaration.initializer ||
      !ts.isCallExpression(strip(declaration.initializer)) ||
      calledName(strip(declaration.initializer) as ts.CallExpression) !==
        "useRef"
    )
      return undefined;
    const held: ts.Expression[] = [];
    const first = (strip(declaration.initializer) as ts.CallExpression)
      .arguments[0];
    if (first) held.push(first);
    const scope = declaration.parent.parent.parent;
    const visit = (node: ts.Node): void => {
      if (
        ts.isBinaryExpression(node) &&
        node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
        ts.isPropertyAccessExpression(node.left) &&
        node.left.name.text === "current" &&
        ts.isIdentifier(node.left.expression) &&
        node.left.expression.text === name
      )
        held.push(node.right);
      ts.forEachChild(node, visit);
    };
    visit(scope);
    return held
      .map((expression) => this.value(expression))
      .filter((value): value is Value => value !== undefined);
  }

  /** What running `fn` does: the write it sends, and which of its parameters it runs. */
  summary(fn: Fn): Summary {
    const known = this.summaries.get(fn);
    if (known) return known;
    const summary: Summary = { writes: null, reads: false, runs: new Map() };
    this.summaries.set(fn, summary);
    // A generated operation the API says writes nothing is a read, whatever its method.
    if (
      fn.getSourceFile().fileName.includes("/generated/") &&
      this.readOnlyOperations().has(fnName(fn))
    ) {
      summary.reads = true;
      return summary;
    }
    for (const event of this.walk(fn, { intoEffects: true, ownWrites: true })) {
      if (event.kind === "read") summary.reads = true;
      if (event.kind === "write" && !summary.writes)
        summary.writes = event.chain;
      if (event.kind === "runs" && !summary.runs.has(event.key))
        summary.runs.set(event.key, event.chain);
    }
    return summary;
  }

  /** The argument a call hands for a parameter key (`1`, or `0.onOpen` for a prop). */
  private argument(
    args: readonly ts.Node[],
    key: string,
  ): ts.Expression | undefined {
    const [index, property] = key.split(".");
    const arg = args[Number(index)];
    if (!arg) return undefined;
    if (property === undefined) return arg as ts.Expression;
    if (ts.isObjectLiteralExpression(arg)) {
      for (const member of arg.properties) {
        if (
          ts.isPropertyAssignment(member) &&
          member.name.getText() === property
        )
          return member.initializer;
        if (
          ts.isShorthandPropertyAssignment(member) &&
          member.name.text === property
        )
          return member.name;
      }
    }
    if (ts.isJsxAttributes(arg)) {
      for (const member of arg.properties)
        if (
          ts.isJsxAttribute(member) &&
          member.name.getText() === property &&
          member.initializer &&
          ts.isJsxExpression(member.initializer) &&
          member.initializer.expression
        )
          return member.initializer.expression;
    }
    return undefined;
  }

  /**
   * What running a value does, seen from `root`: a write, a parameter of `root` it runs, or nothing.
   * A function inside `root` is walked in place, so the parameters it closes over are `root`'s.
   */
  private run(
    value: Value | undefined,
    root: Fn,
    label: string,
    inlining: Set<Fn>,
  ): Event[] {
    if (!value) return [];
    if (value.kind === "write")
      return [{ kind: "write", chain: [value.what], at: root }];
    if (value.kind === "param")
      return value.owner === root || this.within(value.owner, root, inlining)
        ? [{ kind: "runs", key: value.key, chain: [label] }]
        : [];
    if (TRANSPORT.has(value.fn.getSourceFile().fileName)) return [];
    if (this.inside(value.fn, root)) {
      if (inlining.has(value.fn)) return [];
      return this.walk(
        value.fn,
        { intoEffects: true, ownWrites: true },
        root,
        inlining,
      ).map((event) => ({ ...event, chain: [label, ...event.chain] }));
    }
    const summary = this.summary(value.fn);
    const events: Event[] = summary.reads ? [{ kind: "read", chain: [] }] : [];
    if (summary.writes)
      events.push({
        kind: "write",
        chain: [value.name, ...summary.writes],
        at: root,
      });
    return events;
  }

  private inside(fn: ts.Node, root: ts.Node): boolean {
    for (let at: ts.Node | undefined = fn.parent; at; at = at.parent)
      if (at === root) return true;
    return false;
  }

  private within(owner: Fn, root: Fn, inlining: Set<Fn>): boolean {
    return inlining.has(owner) && this.inside(root, owner);
  }

  /**
   * Everything running `fn`'s body does. `intoEffects`: its Effects run too (a hook or screen as it
   * opens). `ownWrites`: writes a hook or screen of ours sends from its own body count here; off, they
   * are left to that hook's own report, and only what this body hands it to run is counted.
   */
  walk(
    fn: Fn,
    options: { intoEffects: boolean; ownWrites: boolean },
    root: Fn = fn,
    inlining: Set<Fn> = new Set(),
  ): Event[] {
    if (!fn.body) return [];
    inlining.add(fn);
    const events: Event[] = [];
    const visit = (node: ts.Node): void => {
      if (isFn(node)) return;
      if (ts.isPropertyAssignment(node)) {
        const key = node.name.getText();
        // Run by the router or by the query as the screen opens: reported where they are.
        if (OPENERS.has(key)) return;
        const method = methodEvent(node);
        if (method) events.push(method);
      }
      if (ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)) {
        const tag = ts.isIdentifier(node.tagName)
          ? this.value(node.tagName)
          : undefined;
        if (tag?.kind === "fn") {
          for (const [key, chain] of this.summary(tag.fn).runs) {
            if (!key.startsWith("0.")) continue;
            const given = this.argument([node.attributes], key);
            if (!given) continue;
            for (const event of this.run(
              this.value(given),
              root,
              given.getText(),
              inlining,
            ))
              events.push({
                ...event,
                chain: [`<${tag.name}>`, ...chain, ...event.chain],
              });
          }
        }
      }
      if (ts.isCallExpression(node)) {
        this.call(node, options, root, inlining, events);
        return;
      }
      ts.forEachChild(node, visit);
    };
    // An arrow's body may be the one expression it returns: visited itself, a call included.
    visit(fn.body);
    inlining.delete(fn);
    return events;
  }

  private call(
    call: ts.CallExpression,
    options: { intoEffects: boolean; ownWrites: boolean },
    root: Fn,
    inlining: Set<Fn>,
    events: Event[],
  ): void {
    const name = calledName(call);
    const callee = strip(call.expression);
    const visitOthers = (skipFunctions: boolean) => {
      const visit = (node: ts.Node): void => {
        if (isFn(node)) return;
        if (ts.isCallExpression(node)) {
          this.call(node, options, root, inlining, events);
          return;
        }
        if (ts.isPropertyAssignment(node) && OPENERS.has(node.name.getText()))
          return;
        const method = ts.isPropertyAssignment(node)
          ? methodEvent(node)
          : undefined;
        if (method) {
          events.push(method);
          return;
        }
        ts.forEachChild(node, visit);
      };
      if (ts.isPropertyAccessExpression(callee)) visit(callee.expression);
      else if (!ts.isIdentifier(callee) && !isFn(callee)) visit(callee);
      for (const arg of call.arguments)
        if (!skipFunctions || !isFn(strip(arg))) visit(arg);
    };
    const runArgs = (label: (arg: ts.Expression) => string) => {
      for (const arg of call.arguments) {
        // An inline function handed to a library runs; one handed by name, only to the calls known to run it.
        const value =
          isFn(strip(arg)) ||
          (ts.isIdentifier(strip(arg)) && RUNS_NAMED.test(name))
            ? this.value(arg)
            : undefined;
        events.push(...this.run(value, root, label(arg), inlining));
      }
    };

    // An immediately run function: `(async () => { … })()`.
    if (isFn(callee)) {
      events.push(
        ...this.run(this.value(callee), root, "(run at once)", inlining),
      );
      visitOthers(true);
      return;
    }
    if (EFFECTS.has(name)) {
      if (options.intoEffects && call.arguments[0])
        events.push(
          ...this.run(this.value(call.arguments[0]), root, name, inlining),
        );
      return;
    }
    if (RUN_AS_DRAWN.has(name)) {
      const first = call.arguments[0];
      if (first && (isFn(strip(first)) || ts.isIdentifier(strip(first))))
        events.push(...this.run(this.value(first), root, name, inlining));
      visitOthers(true);
      return;
    }
    // The writes themselves.
    const write =
      MUTATES.has(name) &&
      ts.isPropertyAccessExpression(callee) &&
      !this.mutationReads(callee.expression, 0)
        ? `${mutationName(callee.expression)}.${name}`
        : name === "sendBeacon"
          ? name
          : call.arguments.some(
                (arg) =>
                  ts.isStringLiteralLike(arg) && WRITE_METHOD.test(arg.text),
              )
            ? `${name}(${call.arguments.find((arg) => ts.isStringLiteralLike(arg) && WRITE_METHOD.test(arg.text))?.getText()})`
            : name === "invoke" &&
                call.arguments[0] &&
                ts.isStringLiteralLike(call.arguments[0]) &&
                DESKTOP_CHANGE.test(call.arguments[0].text)
              ? `invoke(${call.arguments[0].getText()})`
              : undefined;
    if (write) {
      events.push({ kind: "write", chain: [write], at: call });
      visitOthers(true);
      return;
    }
    // The latest function kept in a ref (`startRef.current(…)`): whichever was put there runs.
    const kept = this.keptInRef(callee);
    if (kept && kept.length > 0) {
      for (const value of kept)
        events.push(...this.run(value, root, name, inlining));
      visitOthers(true);
      return;
    }
    const target = this.value(callee);
    if (target?.kind === "write" || target?.kind === "param") {
      events.push(...this.run(target, root, name, inlining));
      visitOthers(true);
      return;
    }
    if (
      target?.kind === "fn" &&
      TRANSPORT.has(target.fn.getSourceFile().fileName)
    ) {
      // A request: a read, unless the method it's handed (visited below) says it writes.
      events.push({ kind: "read", chain: [] });
      visitOthers(true);
      return;
    }
    if (target?.kind === "fn") {
      const ours = target.fn;
      if (this.inside(ours, root)) {
        events.push(...this.run(target, root, name, inlining));
      } else {
        const summary = this.summary(ours);
        const asksOnly = validateOnly(call);
        if (summary.reads || (summary.writes && asksOnly))
          events.push({ kind: "read", chain: [] });
        if (summary.writes && (options.ownWrites || !draws(ours)) && !asksOnly)
          events.push({
            kind: "write",
            chain: [name, ...summary.writes],
            at: call,
          });
        for (const [key, chain] of summary.runs) {
          const given = this.argument(call.arguments, key);
          if (!given) continue;
          for (const event of this.run(
            this.value(given),
            root,
            given.getText(),
            inlining,
          ))
            events.push({ ...event, chain: [name, ...chain, ...event.chain] });
        }
      }
      visitOthers(true);
      return;
    }
    // A library's call: a function it's handed runs now, unless it is kept for an event.
    if (
      !RUNS_NAMED.test(name) &&
      (KEEPS_FOR_LATER.test(name) || /^set[A-Z]/.test(name))
    ) {
      visitOthers(true);
      return;
    }
    runArgs(
      (arg) => `${name}(${ts.isIdentifier(strip(arg)) ? arg.getText() : "…"})`,
    );
    visitOthers(true);
  }

  /** Every write a file runs on open. */
  hits(file: string): Hit[] {
    const source = this.source(file);
    if (!source) return [];
    const found: Hit[] = [];
    const report = (how: string, at: ts.Node, events: Event[]) => {
      for (const event of events)
        if (event.kind === "write")
          found.push({
            file,
            in: enclosing(at),
            how,
            writes: operationOf(event.chain),
            line:
              source.getLineAndCharacterOfPosition(at.getStart(source)).line +
              1,
            chain: event.chain.map((step) => {
              const first = step.split("\n")[0].trim();
              return first.length > 40 || first !== step.trim()
                ? "(a function)"
                : first;
            }),
          });
    };
    const visit = (node: ts.Node): void => {
      if (
        ts.isCallExpression(node) &&
        EFFECTS.has(calledName(node)) &&
        node.arguments[0]
      ) {
        const value = this.value(node.arguments[0]);
        if (value?.kind === "fn")
          report(
            calledName(node),
            node,
            this.walk(value.fn, { intoEffects: true, ownWrites: true }),
          );
        else if (value?.kind === "write")
          report(calledName(node), node, [
            { kind: "write", chain: [value.what], at: node },
          ]);
      }
      if (ts.isPropertyAssignment(node) && OPENERS.has(node.name.getText())) {
        const value = this.value(node.initializer);
        if (value?.kind === "fn")
          report(
            node.name.getText(),
            node,
            this.walk(value.fn, { intoEffects: true, ownWrites: true }),
          );
      }
      if (ts.isMethodDeclaration(node) && OPENERS.has(node.name.getText()))
        report(
          node.name.getText(),
          node,
          this.walk(node, { intoEffects: true, ownWrites: true }),
        );
      if (isFn(node) && draws(node))
        report(
          "render",
          node.body ?? node,
          this.walk(node, { intoEffects: false, ownWrites: false }),
        );
      ts.forEachChild(node, visit);
    };
    visit(source);
    // One per place: a screen that sends the same write twice from one Effect is one finding.
    const seen = new Set<string>();
    return found.filter((hit) => {
      const key = `${hit.file}|${hit.in}|${hit.how}|${hit.line}|${hit.chain.join(">")}`;
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    });
  }
}

function* sources(repo: string, path: string): Generator<string> {
  const full = join(repo, path);
  if (!existsSync(full)) return;
  for (const name of readdirSync(full)) {
    if (SKIPPED.has(name)) continue;
    const child = join(path, name);
    if (statSync(join(repo, child)).isDirectory()) yield* sources(repo, child);
    else if (/\.tsx?$/.test(name) && !NOT_APP_CODE.test(name)) yield child;
  }
}

/** Every write the apps in `repo` send because a screen opened. */
export function openWrites(repo: string): Hit[] {
  const scan = new OpenWrites((path) => {
    const full = join(repo, path);
    return existsSync(full) ? readFileSync(full, "utf8") : undefined;
  });
  const found: Hit[] = [];
  for (const root of ROOTS)
    for (const file of sources(repo, root)) found.push(...scan.hits(file));
  return found;
}

if (import.meta.main) {
  const repo = process.argv[2] ?? join(import.meta.dir, "..");
  const started = performance.now();
  const found = openWrites(repo);
  for (const hit of found)
    console.log(
      `${hit.file}:${hit.line} ${hit.in} [${hit.how}] writes ${hit.writes}: ${hit.chain.join(" -> ")}`,
    );
  console.log(
    `${found.length} found in ${Math.round(performance.now() - started)} ms`,
  );
}
