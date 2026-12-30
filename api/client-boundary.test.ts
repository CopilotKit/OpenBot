import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import ts from "typescript";
import { parse } from "yaml";
import {
  ALLOWED,
  type Allowed,
  RULES,
  type Rule,
  STAYS,
  TEMPORARY,
} from "./client-boundary.allow";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: every client reaches the server through the API, using the client generated from
 * api/openapi.yaml, and nothing else. A hand-written address of the server, or a request sent by
 * hand, fails here unless api/client-boundary.allow.ts names it with the rule it follows.
 *
 * Read are the clients' own code: the app (app/src, its server app/serve.ts and app/vite.config.ts),
 * mobile, the Recorder (extension/src), shared, the desktop window (desktop/src) and its native side
 * (desktop/src-tauri/src), and the scripts that call a running server. Not read: the generated
 * client, tests, fixtures and comments.
 *
 * Found are:
 * - an address of the server: text in a string, a template or JSX that holds `/api`, `/.well-known`,
 *   `/health` or `/release`, said on its own or after a host on this machine. An address on another
 *   site is not the server's. A template's interpolations are written `{}`.
 * - a request sent by hand: `fetch(`, `new WebSocket(`, `new EventSource(`, `new XMLHttpRequest(`,
 *   `sendBeacon(` and a `<form action>`.
 */
const REPO = join(import.meta.dir, "..");

export type Hit = { file: string; what: string };

const ROOTS: { path: string; extensions: RegExp }[] = [
  { path: "app/src", extensions: /\.tsx?$/ },
  { path: "app/serve.ts", extensions: /\.ts$/ },
  { path: "app/vite.config.ts", extensions: /\.ts$/ },
  { path: "mobile/app", extensions: /\.tsx?$/ },
  { path: "mobile/src", extensions: /\.tsx?$/ },
  { path: "extension/src", extensions: /\.tsx?$/ },
  { path: "shared", extensions: /\.tsx?$/ },
  { path: "desktop/src", extensions: /\.tsx?$/ },
  { path: "desktop/src-tauri/src", extensions: /\.rs$/ },
  { path: "scripts", extensions: /\.(ts|sh)$/ },
];

const SKIPPED_DIRECTORIES = new Set([
  "node_modules",
  "generated",
  "dist",
  "target",
  "tests",
  "__tests__",
  "test-fixtures",
  "fixtures",
  "gen",
]);

const IS_TEST = /\.test\.tsx?$|\.spec\.tsx?$|_tests\.rs$/;

function* sourceFiles(path: string, extensions: RegExp): Generator<string> {
  const full = join(REPO, path);
  if (!statSync(full, { throwIfNoEntry: false })) return;
  if (statSync(full).isFile()) {
    if (extensions.test(path)) yield path;
    return;
  }
  for (const name of readdirSync(full)) {
    if (SKIPPED_DIRECTORIES.has(name)) continue;
    const child = join(path, name);
    if (statSync(join(REPO, child)).isDirectory())
      yield* sourceFiles(child, extensions);
    else if (extensions.test(name) && !IS_TEST.test(name)) yield child;
  }
}

/** Where the server's address starts in a piece of text. */
const ADDRESS =
  /\/(?:api(?=\/|$|\?|["'`\s])|\.well-known\/|health(?=$|\/|\?|["'`\s])|release(?=$|\?|["'`\s]))/;

/** A host before the address that is this machine, or one the code fills in. */
const OWN_HOST =
  /^(?:https?|wss?):\/\/(?:127\.0\.0\.1|localhost|\[::1\]|host\.docker\.internal|server|\{\}|\{[a-z_]*\})(?::[^/]*)?$/;

/** The server's address in a piece of text, from its first segment, or null when it holds none. */
export function addressIn(text: string): string | null {
  const match = ADDRESS.exec(text);
  if (!match) return null;
  const before = text.slice(0, match.index);
  // An address on another site, or a file path that only names a directory called `api`.
  if (
    before !== "" &&
    !OWN_HOST.test(before) &&
    !/^\{\}$|^\{\w*\}$/.test(before)
  )
    return null;
  return text.slice(match.index).split(/[\s"'`]/)[0] ?? null;
}

/** A template's text with each interpolation as `{}`. */
function templateText(node: ts.TemplateExpression): string {
  return (
    node.head.text +
    node.templateSpans.map((span) => `{}${span.literal.text}`).join("")
  );
}

function declaresParameter(node: ts.Node, name: string): boolean {
  for (let at: ts.Node | undefined = node; at; at = at.parent)
    if (
      ts.isFunctionLike(at) &&
      at.parameters.some(
        (parameter) =>
          ts.isIdentifier(parameter.name) && parameter.name.text === name,
      )
    )
      return true;
  return false;
}

const TRANSPORTS = new Set(["WebSocket", "EventSource", "XMLHttpRequest"]);

/** Every address and every request sent by hand in a TypeScript file. */
export function scriptHits(file: string, text: string): Hit[] {
  const source = ts.createSourceFile(
    file,
    text,
    ts.ScriptTarget.Latest,
    true,
    file.endsWith(".tsx") ? ts.ScriptKind.TSX : ts.ScriptKind.TS,
  );
  const hits: Hit[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (ts.isImportTypeNode(node)) return;
    let said: string | null = null;
    if (
      ts.isStringLiteral(node) ||
      ts.isNoSubstitutionTemplateLiteral(node) ||
      ts.isJsxText(node)
    )
      said = node.text;
    else if (ts.isTemplateExpression(node)) said = templateText(node);
    if (said !== null) {
      const address = addressIn(said);
      if (address !== null) hits.push({ file, what: address });
      // A template's parts are read as one; a JSX text's siblings are read on their own.
      if (ts.isTemplateExpression(node)) {
        for (const span of node.templateSpans) visit(span.expression);
        return;
      }
    }
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = ts.isJsxElement(node) ? node.openingElement : node;
      if (
        tag.tagName.getText(source) === "form" &&
        tag.attributes.properties.some(
          (attribute) =>
            ts.isJsxAttribute(attribute) &&
            attribute.name.getText(source) === "action",
        )
      )
        hits.push({ file, what: "<form action>" });
    }
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      const name = ts.isIdentifier(callee)
        ? callee.text
        : ts.isPropertyAccessExpression(callee)
          ? callee.name.text
          : "";
      const global =
        ts.isIdentifier(callee) ||
        (ts.isPropertyAccessExpression(callee) &&
          /^(globalThis|window|self)$/.test(callee.expression.getText(source)));
      if (name === "fetch" && global && !declaresParameter(node, "fetch"))
        hits.push({ file, what: "fetch()" });
      if (name === "sendBeacon") hits.push({ file, what: "sendBeacon()" });
    }
    if (
      ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) &&
      TRANSPORTS.has(node.expression.text)
    )
      hits.push({ file, what: `new ${node.expression.text}()` });
    ts.forEachChild(node, visit);
  };
  visit(source);
  return hits;
}

type RustToken = { kind: "string" | "word" | "punct"; text: string };

/** A Rust file's tokens: strings (their contents), words and punctuation. Comments are dropped. */
function rustTokens(text: string): RustToken[] {
  const tokens: RustToken[] = [];
  const at = (pattern: RegExp, from: number) => {
    pattern.lastIndex = from;
    return pattern.exec(text);
  };
  let i = 0;
  while (i < text.length) {
    const c = text[i] as string;
    if (/\s/.test(c)) {
      i += 1;
      continue;
    }
    if (text.startsWith("//", i)) {
      const end = text.indexOf("\n", i);
      i = end === -1 ? text.length : end;
      continue;
    }
    if (text.startsWith("/*", i)) {
      // Rust's block comments nest.
      let depth = 0;
      while (i < text.length) {
        if (text.startsWith("/*", i)) {
          depth += 1;
          i += 2;
        } else if (text.startsWith("*/", i)) {
          depth -= 1;
          i += 2;
          if (depth === 0) break;
        } else i += 1;
      }
      continue;
    }
    const raw = at(/[bc]?r(#*)"([\s\S]*?)"\1/y, i);
    if (raw && !/\w/.test(text[i - 1] ?? "")) {
      tokens.push({ kind: "string", text: raw[2] as string });
      i += raw[0].length;
      continue;
    }
    const quoted = at(/[bc]?"((?:\\[\s\S]|[^"\\])*)"/y, i);
    if (quoted && !/\w/.test(text[i - 1] ?? "")) {
      tokens.push({
        kind: "string",
        text: (quoted[1] as string).replace(/\\\n\s*/g, ""),
      });
      i += quoted[0].length;
      continue;
    }
    // A character, or else a lifetime or a label, which is a word.
    const character = at(
      /b?'(?:\\(?:u\{[0-9a-fA-F_]*\}|x[0-9a-fA-F]{2}|.)|[^'\\\n])'/y,
      i,
    );
    if (character) {
      i += character[0].length;
      continue;
    }
    const word = at(/'?[A-Za-z0-9_]+/y, i);
    if (word) {
      tokens.push({ kind: "word", text: word[0] });
      i += word[0].length;
      continue;
    }
    tokens.push({ kind: "punct", text: c });
    i += 1;
  }
  return tokens;
}

/** Whether a `cfg` predicate holds only when compiled for tests: `test`, or `all(…)` that needs it. */
function needsTest(predicate: string): boolean {
  if (predicate === "test") return true;
  const call = /^(all|any|not)\((.*)\)$/.exec(predicate);
  if (!call) return false;
  if (call[1] === "not") return false;
  const parts: string[] = [];
  let depth = 0;
  let start = 0;
  const inner = call[2] as string;
  for (let i = 0; i <= inner.length; i += 1) {
    const c = inner[i];
    if (c === "(") depth += 1;
    if (c === ")") depth -= 1;
    if (i === inner.length || (c === "," && depth === 0)) {
      if (inner.slice(start, i) !== "") parts.push(inner.slice(start, i));
      start = i + 1;
    }
  }
  return call[1] === "all"
    ? parts.some(needsTest)
    : parts.length > 0 && parts.every(needsTest);
}

/** Whether an attribute's text (between `#[` and `]`, without spaces) makes its item test-only. */
const isTestAttribute = (attribute: string) =>
  /^(?:\w+::)*test$/.test(attribute) ||
  (/^cfg\(.*\)$/.test(attribute) && needsTest(attribute.slice(4, -1)));

/** Words that start an item, whose end is its `;` or the end of its `{ … }`. */
const ITEM =
  /^(?:pub|fn|mod|impl|struct|enum|union|trait|type|const|static|use|extern|async|unsafe|macro_rules)$/;

type RustScan = {
  /** The strings outside test-only code. */
  strings: string[];
  /** Modules declared in their own file, `mod name;`, at the top of this file. */
  modules: { name: string; path: string | null; test: boolean }[];
};

/**
 * A Rust file's strings outside test-only code. Test-only is what an attribute compiles only for
 * tests: `#[test]`, `#[cfg(test)]` and `#[cfg(all(test, …))]`, on any item (a `mod tests { … }`, a
 * function, a field, a statement or a match arm), and the rest of a block under `#![cfg(test)]`.
 * `#[cfg(not(test))]` and `#[cfg(any(windows, test))]` code is read.
 */
function scanRust(text: string): RustScan {
  const tokens = rustTokens(text);
  const strings: string[] = [];
  const modules: RustScan["modules"] = [];
  const is = (i: number, punct: string) =>
    tokens[i]?.kind === "punct" && tokens[i]?.text === punct;
  /** The attribute starting at `i` (`#[…]` or `#![…]`), or null. */
  const attributeAt = (i: number) => {
    if (!is(i, "#")) return null;
    const inner = is(i + 1, "!");
    const open = inner ? i + 2 : i + 1;
    if (!is(open, "[")) return null;
    let depth = 0;
    let body = "";
    for (let k = open; k < tokens.length; k += 1) {
      const token = tokens[k] as RustToken;
      if (token.kind === "punct" && "([{".includes(token.text)) depth += 1;
      if (token.kind === "punct" && ")]}".includes(token.text)) depth -= 1;
      if (depth === 0) return { inner, end: k + 1, body: body.slice(1) };
      body += token.kind === "string" ? JSON.stringify(token.text) : token.text;
    }
    return null;
  };
  /** Where the item, statement, field or arm that starts at `i` ends. */
  const endOf = (i: number) => {
    const first = tokens[i];
    const item =
      first?.kind === "word" && (ITEM.test(first.text) || is(i + 1, "!"));
    let depth = 0;
    for (let k = i; k < tokens.length; k += 1) {
      const token = tokens[k] as RustToken;
      if (token.kind !== "punct") continue;
      if ("([{".includes(token.text)) depth += 1;
      else if (")]}".includes(token.text)) {
        depth -= 1;
        if (depth < 0) return k;
        if (depth === 0 && token.text === "}") {
          if (item) return k + 1;
          const next = tokens[k + 1];
          if (next?.kind === "word" && next.text === "else") continue;
          return is(k + 1, ";") || is(k + 1, ",") ? k + 2 : k + 1;
        }
      } else if (depth === 0 && token.text === ";") return k + 1;
      else if (depth === 0 && token.text === "," && !item) return k + 1;
    }
    return tokens.length;
  };
  /** A `mod name;` at `i`, after its visibility, or null. */
  const moduleAt = (i: number) => {
    let k = i;
    if (tokens[k]?.text === "pub") {
      k += 1;
      if (is(k, "(")) while (k < tokens.length && !is(k, ")")) k += 1;
      if (is(k, ")")) k += 1;
    }
    if (tokens[k]?.text !== "mod" || tokens[k + 1]?.kind !== "word")
      return null;
    return is(k + 2, ";") ? (tokens[k + 1] as RustToken).text : null;
  };
  let depth = 0;
  let i = 0;
  while (i < tokens.length) {
    const attribute = attributeAt(i);
    if (attribute) {
      // The item's attributes, then the item.
      const attributes = [attribute];
      let next = attribute.end;
      for (let more = attributeAt(next); more && !more.inner; ) {
        attributes.push(more);
        next = more.end;
        more = attributeAt(next);
      }
      const test = attributes.some((a) => isTestAttribute(a.body));
      if (attribute.inner) {
        if (!test) {
          i = attribute.end;
          continue;
        }
        // `#![cfg(test)]`: the rest of this block, or of the file.
        let open = 0;
        let k = attribute.end;
        for (; k < tokens.length; k += 1) {
          const token = tokens[k] as RustToken;
          if (token.kind !== "punct") continue;
          if ("([{".includes(token.text)) open += 1;
          if (")]}".includes(token.text) && --open < 0) break;
        }
        i = k;
        continue;
      }
      const name = depth === 0 ? moduleAt(next) : null;
      if (name !== null) {
        const path = attributes
          .map((a) => /^path="((?:\\.|[^"\\])*)"$/.exec(a.body))
          .find((m) => m !== null);
        modules.push({
          name,
          path: path ? JSON.parse(`"${path[1]}"`) : null,
          test,
        });
      }
      if (test) {
        i = endOf(next);
        continue;
      }
      i = attribute.end;
      continue;
    }
    const token = tokens[i] as RustToken;
    if (token.kind === "string") strings.push(token.text);
    if (token.kind === "punct" && token.text === "{") depth += 1;
    if (token.kind === "punct" && token.text === "}") depth -= 1;
    // A module without attributes (one with them was taken above). A `pub mod` is found twice.
    const name = depth === 0 ? moduleAt(i) : null;
    if (name !== null) modules.push({ name, path: null, test: false });
    i += 1;
  }
  return { strings, modules };
}

/** Every address in a Rust file's own code, outside comments and test-only code (`scanRust`). */
export function nativeHits(file: string, text: string): Hit[] {
  return scanRust(text).strings.flatMap((body) => {
    const address = addressIn(body);
    return address === null ? [] : [{ file, what: address }];
  });
}

/**
 * The Rust files that are test-only modules: declared `#[cfg(test)] mod name;` (in `name.rs`,
 * `name/mod.rs` or its `#[path]`), and every module those declare in turn.
 */
function testModuleFiles(files: string[]): Set<string> {
  const declared = new Map<string, { file: string; test: boolean }[]>();
  for (const file of files) {
    const directory = file.slice(0, file.lastIndexOf("/"));
    const base = /\/(?:mod|lib|main)\.rs$/.test(file)
      ? directory
      : file.slice(0, -".rs".length);
    const modules = scanRust(readFileSync(join(REPO, file), "utf8")).modules;
    declared.set(
      file,
      modules.flatMap(({ name, path, test }) =>
        (path !== null
          ? [`${directory}/${path}`]
          : [`${base}/${name}.rs`, `${base}/${name}/mod.rs`]
        ).map((child) => ({ file: child, test })),
      ),
    );
  }
  const tests = new Set<string>();
  const mark = (file: string) => {
    if (tests.has(file)) return;
    tests.add(file);
    for (const child of declared.get(file) ?? []) mark(child.file);
  };
  for (const children of declared.values())
    for (const child of children) if (child.test) mark(child.file);
  return tests;
}

/** Every address in a shell script's commands; comments are passed over. */
export function shellHits(file: string, text: string): Hit[] {
  const hits: Hit[] = [];
  for (const line of text.split("\n")) {
    const code = line.replace(/(^|\s)#.*$/, "");
    for (const word of code.split(/[\s"']+/)) {
      const address = addressIn(word.replace(/\$\{?\w+\}?/g, "{}"));
      if (address !== null) hits.push({ file, what: address });
    }
  }
  return hits;
}

function hitsIn(file: string): Hit[] {
  const text = readFileSync(join(REPO, file), "utf8");
  if (file.endsWith(".rs")) return nativeHits(file, text);
  if (file.endsWith(".sh")) return shellHits(file, text);
  return scriptHits(file, text);
}

function allHits(): Hit[] {
  const files = new Set(
    ROOTS.flatMap((root) => [...sourceFiles(root.path, root.extensions)]),
  );
  const tests = testModuleFiles([...files].filter((f) => f.endsWith(".rs")));
  return [...files].filter((file) => !tests.has(file)).flatMap(hitsIn);
}

const matches = (entry: Allowed, hit: Hit) =>
  entry.file === hit.file &&
  (typeof entry.what === "string"
    ? entry.what === hit.what
    : entry.what.test(hit.what));

const ENTRIES = [...ALLOWED, ...TEMPORARY];

function readApiDescription(file: "openapi.yaml" | "asyncapi.yaml") {
  return parse(readFileSync(join(import.meta.dir, file), "utf8")) as {
    paths?: Record<string, unknown>;
    channels?: Record<
      string,
      { address?: string; servers?: { $ref: string }[] }
    >;
    servers?: Record<string, { description?: string }>;
    components?: {
      securitySchemes?: Record<string, { description?: string }>;
    };
  };
}

/** The operations and channels the API describes, each as a pattern of its address. */
function describedAddresses(): RegExp[] {
  const addresses = [
    ...Object.keys(readApiDescription("openapi.yaml").paths ?? {}),
    ...Object.values(
      readApiDescription("asyncapi.yaml").channels ?? {},
    ).flatMap((channel) => (channel.address ? [channel.address] : [])),
  ];
  return addresses.map(
    (address) =>
      new RegExp(
        `^${address
          .split(/\{[^}]+\}/)
          .map((part) => part.replace(/[.*+?^$()|[\]\\]/g, "\\$&"))
          .join("[^/]+")}$`,
      ),
  );
}

let found: Hit[] | undefined;
const hits = () => {
  found ??= allHits();
  return found;
};

test("every address of the server and every request sent by hand is one the allowlist names", () => {
  const unnamed = hits()
    .filter((hit) => !ENTRIES.some((entry) => matches(entry, hit)))
    .map((hit) => `${hit.file}  ${hit.what}`);
  expect(unnamed).toEqual([]);
}, 60_000);

test("every entry of the allowlist still matches something, so none is a hole", () => {
  const stale = ENTRIES.filter(
    (entry) => !hits().some((hit) => matches(entry, hit)),
  ).map((entry) => `${entry.file}  ${String(entry.what)}`);
  expect(stale).toEqual([]);
}, 60_000);

test("every entry follows a named rule, and says why", () => {
  for (const entry of ENTRIES) {
    expect({ entry: entry.file, rule: RULES.includes(entry.rule) }).toEqual({
      entry: entry.file,
      rule: true,
    });
    expect(entry.why.trim().length).toBeGreaterThan(10);
  }
  // Today's hand-written calls are the temporary list's alone, and each names what removes it.
  for (const entry of TEMPORARY) expect(entry.until.trim()).not.toBe("");
  expect(ALLOWED.filter((entry) => entry.rule === "temporary")).toEqual([]);
});

/**
 * Rules whose addresses no client calls as the server's own: another service's, none at all, or the
 * server's own route table.
 */
const NOT_THE_SERVERS: Rule[] = ["transport", "third-party", "server-routes"];

test("the native Recorder relay names the published capture socket", () => {
  const captureSocket = {
    file: "desktop/src-tauri/src/native_recorder.rs",
    what: "/api/intelligence/client/websocket",
  };
  expect(hits()).toContainEqual(captureSocket);
  const rules = ALLOWED.filter((entry) => matches(entry, captureSocket)).map(
    (entry) => entry.rule,
  );
  expect(rules).toEqual(["socket"]);
  expect(STAYS).toContainEqual(
    expect.objectContaining({ path: captureSocket.what, rule: "socket" }),
  );

  const asyncapi = readApiDescription("asyncapi.yaml");
  const capture = asyncapi.channels?.trajectoryCapture;
  expect(capture?.servers).toContainEqual({
    $ref: "#/servers/intelligenceGateway",
  });
  // The gateway's description names OpenBot's relay base. The channel gives the socket suffix.
  // Keep the whole path token and strip only the comma used by the prose.
  const relayBases =
    asyncapi.servers?.intelligenceGateway?.description
      ?.split(/\s+/)
      .filter((token) => token.startsWith("/api/"))
      .map((token) => token.replace(/,$/, "")) ?? [];
  expect(relayBases.map((base) => `${base}${capture?.address}`)).toContain(
    captureSocket.what,
  );

  const security =
    readApiDescription("openapi.yaml").components?.securitySchemes;
  const exactAddress = `\`${captureSocket.what}\``;
  expect(security?.appOAuth?.description).toContain(exactAddress);
  expect(security?.apiKey?.description).toContain(exactAddress);
}, 60_000);

test("an address allowed for good is one that stays outside the API", () => {
  const outside = hits()
    .filter((hit) =>
      ALLOWED.some(
        (entry) => !NOT_THE_SERVERS.includes(entry.rule) && matches(entry, hit),
      ),
    )
    .map((hit) => hit.what)
    .filter((what) => what.startsWith("/") && !what.startsWith("/api/v2/"))
    .filter(
      (what) =>
        !STAYS.some((entry) =>
          "path" in entry ? what === entry.path : what.startsWith(entry.prefix),
        ),
    );
  expect(outside).toEqual([]);
}, 60_000);

test("a whole address in the API's place is one the API describes", () => {
  const described = describedAddresses();
  const undescribed = hits()
    .map((hit) => hit.what.split("?")[0] ?? "")
    // A whole address: the organization's, and something below it, in a path's characters only (a
    // pattern that matches addresses is not one).
    .filter(
      (what) =>
        /^[\w\-./{}~%]+$/.test(what) &&
        /^\/api\/v2\/organizations\/[^/]+\/[^{]/.test(what),
    )
    .filter((what) => !described.some((pattern) => pattern.test(what)));
  expect(undescribed).toEqual([]);
}, 60_000);

test("the scan finds what it is for", () => {
  // A scanner that finds nothing passes every tree.
  const sample = `
    import { x } from "@tauri-apps/api/core";
    // client("/api/commented-out")
    export const a = () => client("/api/memory");
    export const b = (id: string) => client(\`/api/memory/\${id}/sync\`);
    export const c = () => fetch("https://example.com/api/v1/thing");
    export const d = () => fetch(\`http://127.0.0.1:\${port}/health\`);
    export const e = () => new WebSocket("wss://api.x.ai/v1/realtime");
    export const f = () => navigator.sendBeacon("/api/telemetry", "{}");
    export const g = (fetch: () => void) => fetch();
    export const h = () => <p>{origin}/api/events/github/{id}</p>;
  `;
  expect(
    scriptHits("sample.tsx", sample)
      .map((hit) => hit.what)
      .sort(),
  ).toEqual(
    [
      "/api/memory",
      "/api/memory/{}/sync",
      "fetch()",
      "fetch()",
      "/health",
      "new WebSocket()",
      "/api/telemetry",
      "sendBeacon()",
      "/api/events/github/",
    ].sort(),
  );
  expect(
    nativeHits(
      "sample.rs",
      `fn ping() { get(format!("http://127.0.0.1:{port}/api/capabilities")); }
       // "/api/commented"
       #[cfg(test)]
       mod tests { fn t() { assert_eq!(p, "/api/in-a-test"); } }
       #[cfg(all(test, unix))]
       #[allow(dead_code)]
       mod unix_tests { fn t() { let c = '}'; let s = "/api/in-a-unix-test"; } }
       #[test]
       fn alone() { let _ = "/api/in-a-test-function"; }
       struct S { #[cfg(test)] seen: &'static str, kept: u8 }
       fn arms(s: S) -> &'static str {
           match s.kept {
               #[cfg(test)]
               0 => "/api/in-a-test-arm",
               _ => "/api/v2/after-the-arm",
           }
       }
       #[cfg(not(test))]
       fn released() { let _ = "/api/not-test"; }
       #[cfg(any(windows, test))]
       fn windows() { let _ = "/api/windows-or-test"; }`,
    ).map((hit) => hit.what),
  ).toEqual([
    "/api/capabilities",
    "/api/v2/after-the-arm",
    "/api/not-test",
    "/api/windows-or-test",
  ]);
  expect(
    shellHits(
      "sample.sh",
      `# curl /api/commented\ncurl -fsS "http://localhost:$port/health"\n`,
    ).map((hit) => hit.what),
  ).toEqual(["/health"]);
});
