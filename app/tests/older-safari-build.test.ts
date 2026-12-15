import { afterAll, beforeAll, describe, expect } from "bun:test";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RegExpParser, visitRegExpAST } from "@eslint-community/regexpp";
import * as acorn from "acorn";
import type { Server } from "bun";
import { getResponse, HttpResponse, http, type RequestHandler } from "msw";
import type { Browser, Page } from "playwright-core";
import {
  getGetArtifactResponseMock,
  getGetArtifactVersionResponseMock,
} from "@/lib/api/generated/artifacts/artifacts.msw";
import { pickAggregators } from "../workbench/api/handlers";
import { DEFAULT_SESSION, sessionApi } from "../workbench/session";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * THE BUILT APP WORKS IN SAFARI 16.0, THE OLDEST BROWSER IT IS BUILT FOR.
 *
 * FOUND IN POSTHOG. On OpenBot Cloud 1.2.11, every Admin page and most of the app's pages drew
 * "This page couldn't be shown" in Safari 16.0 to 16.3, and in OpenBot Desktop on macOS before 13.3, whose
 * window is that Safari's engine. A regular expression with a lookbehind (`(?<=` or `(?<!`) in the
 * words for an app's tools was compiled the moment its chunk loaded, and WebKit only reads a
 * lookbehind from Safari 16.4: "SyntaxError: Invalid regular expression: invalid group specifier
 * name". The build had turned the literal into `new RegExp("…")`, because Vite builds for Safari
 * 16.0, so the chunk parsed and the error came when it ran. Six more lookbehinds in the app's own
 * code each broke one thing (maths in a reply, a task's line, an audit row's wrapping), and one in
 * GitHub-flavoured Markdown's email links (mdast-util-gfm-autolink-literal) ran on every reply.
 *
 * So, in the app as `vite build` ships it:
 *
 *   - no regular expression in any chunk, a literal or `RegExp("…")`, needs an engine newer than
 *     Safari 16.0's: no lookbehind, no `v` flag, no group name used twice, no `(?i:…)` modifiers.
 *     One built inside a `try` is a feature test, which is what the `try` is for (marked's);
 *   - in an engine that refuses those as Safari 16.0 does, an Admin page, an app page and a
 *     document with an email address and maths in it draw, with no error.
 *
 * Source linters (eslint-plugin-es-x's no-regexp-lookbehind-assertions) only read our own source,
 * and bundle checkers (es-check, Rsbuild's check-syntax) skip strings handed to `RegExp`, which is
 * what the build makes of every lookbehind. Reading the built chunks' regular expressions covers
 * both: ours and every dependency's.
 *
 * FOUND IN POSTHOG TOO. In OpenBot Desktop 1.2.11, on a Mac whose Safari was older than 17, pressing
 * Add custom MCP did nothing: "TypeError: URL.canParse is not a function", from the form's check of
 * the address, and "Error: async function passed to sync validator" from the form, because Zod
 * retries a check that threw as an asynchronous one and TanStack Form refuses that on submit. Admin's
 * Apps page called it as it drew, too. `build.target` rewrites newer syntax but adds no function a
 * browser lacks (Vite's build options), so the build shipped `URL.canParse` (Safari 17),
 * `Promise.withResolvers` and `AbortSignal.any` (Safari 17.4) as they were written. So, also:
 *
 *   - no chunk calls a built-in function newer than Safari 16.0 (`NEWER_THAN_SAFARI_16`), except
 *     the few dependency calls `DEPENDENCY_CALLS` names with why each is left;
 *   - with those functions taken away, as Safari 16.0 has them, Admin's Apps page draws, and Add
 *     custom MCP checks an address and says what is wrong with it.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/older-safari-build.test.ts
 *
 * It runs `vite build` first (about a minute); OPENBOT_APP_DIST=<dir> uses a build already made.
 * With OPENBOT_APP_SHOTS=<dir> each page is saved as older-safari-<page>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];
const APP = join(import.meta.dir, "..");

/** A regular expression in a built chunk that Safari 16.0 can't compile, and why. */
type Refused = { chunk: string; regex: string; needs: string[] };

/** What in `pattern` (with `flags`) an engine newer than Safari 16.0's must read. */
export function newerThanSafari16(pattern: string, flags: string): string[] {
  const needs = new Set<string>();
  if (flags.includes("v")) needs.add("the v flag (Safari 17)");
  const parser = new RegExpParser({ ecmaVersion: 2025 });
  const parsedFlags = parser.parseFlags(flags);
  const ast = parser.parsePattern(pattern, 0, pattern.length, {
    unicode: parsedFlags.unicode,
    unicodeSets: parsedFlags.unicodeSets,
  });
  const names = new Set<string>();
  visitRegExpAST(ast, {
    onAssertionEnter(node) {
      if (node.kind === "lookbehind") needs.add("a lookbehind (Safari 16.4)");
    },
    onCapturingGroupEnter(node) {
      if (!node.name) return;
      if (names.has(node.name))
        needs.add("a group name used twice (Safari 17)");
      names.add(node.name);
    },
    onModifiersEnter() {
      needs.add("modifiers, (?i:…) (Safari 18)");
    },
  });
  return [...needs];
}

type Node = { type: string; [key: string]: unknown };

function isNode(value: unknown): value is Node {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Node).type === "string"
  );
}

/** A string the code spells out whole: a literal, or a template with nothing in it. */
function spelled(node: unknown): string | null {
  if (!isNode(node)) return null;
  if (node.type === "Literal" && typeof node.value === "string")
    return node.value;
  if (
    node.type === "TemplateLiteral" &&
    (node.expressions as unknown[]).length === 0
  ) {
    const [quasi] = node.quasis as { value: { cooked: string | null } }[];
    return quasi?.value.cooked ?? null;
  }
  return null;
}

/** Every regular expression `code` compiles from text it spells out, and whether inside a `try`. */
function regexesIn(
  code: string,
): { pattern: string; flags: string; probe: boolean }[] {
  const found: { pattern: string; flags: string; probe: boolean }[] = [];
  const program = acorn.parse(code, {
    ecmaVersion: "latest",
    sourceType: "module",
  }) as unknown as Node;
  const walk = (node: Node, probe: boolean) => {
    if (node.type === "Literal" && node.regex) {
      const { pattern, flags } = node.regex as {
        pattern: string;
        flags: string;
      };
      found.push({ pattern, flags, probe });
    }
    if (
      (node.type === "NewExpression" || node.type === "CallExpression") &&
      isNode(node.callee) &&
      node.callee.type === "Identifier" &&
      node.callee.name === "RegExp"
    ) {
      const [source, flags] = node.arguments as unknown[];
      const pattern = spelled(source);
      if (pattern !== null)
        found.push({
          pattern,
          flags: flags === undefined ? "" : (spelled(flags) ?? ""),
          probe,
        });
    }
    for (const [key, value] of Object.entries(node)) {
      // A `try` block's own statements are a feature test; its handler and finalizer are not.
      const inside = probe || (node.type === "TryStatement" && key === "block");
      if (Array.isArray(value)) {
        for (const child of value) if (isNode(child)) walk(child, inside);
      } else if (isNode(value)) walk(value, inside);
    }
  };
  walk(program, false);
  return found;
}

/** Every regular expression in the built app that Safari 16.0 can't compile. */
export function refusedInBuild(dist: string): Refused[] {
  const refused: Refused[] = [];
  const assets = join(dist, "assets");
  for (const chunk of readdirSync(assets).filter((name) =>
    name.endsWith(".js"),
  )) {
    const code = readFileSync(join(assets, chunk), "utf8");
    for (const { pattern, flags, probe } of regexesIn(code)) {
      if (probe) continue;
      const needs = newerThanSafari16(pattern, flags);
      if (needs.length > 0)
        refused.push({ chunk, regex: `/${pattern}/${flags}`, needs });
    }
  }
  return refused;
}

/**
 * Built-in functions Safari 16.0 doesn't have, and the Safari that first has them. Each is called as
 * `Owner.name(…)`, which a built chunk keeps as written, so a call can be found by reading it. (A
 * method on a value, such as a Set's `union`, can't be told from anybody's own method that way.)
 */
export const NEWER_THAN_SAFARI_16: Record<string, string> = {
  "URL.canParse": "Safari 17",
  "URL.parse": "Safari 18",
  "Promise.withResolvers": "Safari 17.4",
  "Promise.try": "Safari 18.2",
  "AbortSignal.any": "Safari 17.4",
  "Object.groupBy": "Safari 17.4",
  "Map.groupBy": "Safari 17.4",
  "Array.fromAsync": "Safari 16.4",
  "RegExp.escape": "Safari 18.2",
  "Iterator.from": "Safari 18.4",
  "Uint8Array.fromBase64": "Safari 18.2",
  "Uint8Array.fromHex": "Safari 18.2",
};

/** A call in a built chunk to a function Safari 16.0 doesn't have, and the code around it. */
type NewerCall = { chunk: string; call: string; needs: string; around: string };

/**
 * Dependencies' calls that are left as they are, each matched by the code around it and kept only
 * while it is there: any other call fails, so a new one is looked at before it ships.
 */
const DEPENDENCY_CALLS: { call: string; around: RegExp; why: string }[] = [
  {
    // @braintree/sanitize-url (Mermaid's): reached only for an http(s) address written without "//".
    call: "URL.canParse",
    around: /BLANK_URL/,
    why: "Mermaid's link cleaner, only for an http: or https: address with no //",
  },
  {
    // Mermaid's use-case and Cynefin diagrams, finding ids used twice.
    call: "Object.groupBy",
    around: /Object\.fromEntries\(Object\.entries\(/,
    why: "Mermaid's use-case and Cynefin diagrams only",
  },
];

/** Every call `code` makes to a function in `NEWER_THAN_SAFARI_16`, outside a `try`. */
function newerCallsIn(code: string): { call: string; at: number }[] {
  const found: { call: string; at: number }[] = [];
  const program = acorn.parse(code, {
    ecmaVersion: "latest",
    sourceType: "module",
  }) as unknown as Node;
  const walk = (node: Node, probe: boolean) => {
    if (
      node.type === "CallExpression" &&
      isNode(node.callee) &&
      node.callee.type === "MemberExpression" &&
      !node.callee.computed &&
      isNode(node.callee.object) &&
      node.callee.object.type === "Identifier" &&
      isNode(node.callee.property) &&
      node.callee.property.type === "Identifier" &&
      !probe
    ) {
      const call = `${node.callee.object.name}.${node.callee.property.name}`;
      if (call in NEWER_THAN_SAFARI_16)
        found.push({ call, at: node.start as number });
    }
    for (const [key, value] of Object.entries(node)) {
      const inside = probe || (node.type === "TryStatement" && key === "block");
      if (Array.isArray(value)) {
        for (const child of value) if (isNode(child)) walk(child, inside);
      } else if (isNode(value)) walk(value, inside);
    }
  };
  walk(program, false);
  return found;
}

/**
 * PDF.JS'S CALLS ARE PUT IN PLACE BEFORE IT RUNS. The file viewer draws a PDF with PDF.js's legacy
 * build (components/channels/pdf-pages.tsx), made for older browsers. It carries core-js, which puts
 * `Promise.try`, `URL.parse` and `Uint8Array.fromBase64` in place where the browser lacks them; the
 * app puts `Promise.withResolvers` and `AbortSignal.any` in place before PDF.js loads
 * (components/channels/pdf-shims.ts), in the page and in PDF.js's worker. A chunk is PDF.js's when it
 * holds both core-js's store and PDF.js's worker handler. Proven where it counts:
 * file-viewer-browser.test.tsx draws a PDF with every one of these taken away, in the page and in
 * the worker.
 */
const PDFJS_POLYFILLED = [
  "Promise.withResolvers",
  "Promise.try",
  "URL.parse",
  "Uint8Array.fromBase64",
  "AbortSignal.any",
];
function isPdfJsLegacy(code: string): boolean {
  return (
    code.includes("__core-js_shared__") && code.includes("WorkerMessageHandler")
  );
}

/** Every call in the built app to a function Safari 16.0 doesn't have, but `DEPENDENCY_CALLS`. */
export function newerCallsInBuild(dist: string): NewerCall[] {
  const calls: NewerCall[] = [];
  const assets = join(dist, "assets");
  for (const chunk of readdirSync(assets).filter((name) =>
    name.endsWith(".js"),
  )) {
    const code = readFileSync(join(assets, chunk), "utf8");
    const pdfjs = isPdfJsLegacy(code);
    for (const { call, at } of newerCallsIn(code)) {
      if (pdfjs && PDFJS_POLYFILLED.includes(call)) continue;
      const around = code.slice(Math.max(0, at - 400), at + 200);
      if (
        DEPENDENCY_CALLS.some(
          (known) => known.call === call && known.around.test(around),
        )
      )
        continue;
      calls.push({
        chunk,
        call,
        needs: NEWER_THAN_SAFARI_16[call] ?? "",
        around: code.slice(at, at + 120),
      });
    }
  }
  return calls;
}

/*
 * SAFARI 16.0'S BUILT-IN FUNCTIONS, IN A CURRENT ENGINE: each one in `NEWER_THAN_SAFARI_16` taken
 * away before any of the page's code runs, so calling it throws "… is not a function" as it does
 * there. Kept as a string: it runs in the page, not here.
 */
const SAFARI_16_FUNCTIONS = `(() => {
  for (const name of ${JSON.stringify(Object.keys(NEWER_THAN_SAFARI_16))}) {
    const [owner, method] = name.split(".");
    if (globalThis[owner]) delete globalThis[owner][method];
  }
})();`;

/*
 * SAFARI 16.0'S REGULAR EXPRESSIONS, IN A CURRENT ENGINE. Before 16.4, WebKit refused a lookbehind
 * with "Invalid regular expression: invalid group specifier name", and before 17 the `v` flag. The
 * build makes every such literal `new RegExp("…")`, so refusing them in the constructor, as this does
 * before any of the page's code runs, is what Safari 16.0 does with the built app. Kept as a string:
 * it runs in the page, not here.
 */
const SAFARI_16_REGEXP = `(() => {
  const Native = RegExp;
  const refuse = (source, flags) => {
    if (String(flags ?? "").includes("v"))
      throw new SyntaxError("Invalid flags supplied to RegExp constructor '" + flags + "'");
    let inClass = false;
    for (let at = 0; at < source.length; at++) {
      const char = source[at];
      if (char === "\\\\") { at++; continue; }
      if (inClass) { if (char === "]") inClass = false; continue; }
      if (char === "[") { inClass = true; continue; }
      if (char === "(" && source[at + 1] === "?" && source[at + 2] === "<" &&
          (source[at + 3] === "=" || source[at + 3] === "!"))
        throw new SyntaxError("Invalid regular expression: invalid group specifier name");
    }
  };
  const check = (args) => {
    const [pattern, flags] = args;
    const source = pattern instanceof Native ? pattern.source : String(pattern ?? "");
    refuse(source, flags === undefined && pattern instanceof Native ? pattern.flags : flags);
  };
  const Older = new Proxy(Native, {
    construct(target, args, newTarget) {
      check(args);
      return Reflect.construct(target, args, newTarget === Older ? target : newTarget);
    },
    apply(target, self, args) {
      check(args);
      return Reflect.apply(target, self, args);
    },
  });
  globalThis.RegExp = Older;
})();`;

const ORGANIZATION = "/api/v2/organizations/default";
const DOCUMENT_ID = "OlderSafariDoc0000001";
const EMAIL = "dana@northwind.test";
const DOCUMENT = [
  "# Launch notes",
  "",
  `Questions go to ${EMAIL}, and the plan's numbers are below.`,
  "",
  "The growth rate is \\(r = 0.12\\) a month, so after a year it is \\[1.12^{12}\\]",
].join("\n");

let dist: string;
let made: string | undefined;
let server: Server<undefined>;
let handlers: RequestHandler[];
const browsers = new Map<"chromium" | "webkit", Browser>();

/** An admin of the default organization, as the workbench answers one, then the spec's answers. */
async function apiHandlers(): Promise<RequestHandler[]> {
  // Signed in, every one of them is a value: GET routes.
  const session = Object.entries(sessionApi(DEFAULT_SESSION, "admin")).map(
    ([route, answer]) =>
      http.get(`*${route.slice(route.indexOf(" ") + 1)}`, () =>
        HttpResponse.json(
          (answer?.mode === "value" ? answer.body : {}) as object,
        ),
      ),
  );
  const modules: Record<string, Record<string, unknown>> = {};
  const generated = join(APP, "src", "lib", "api", "generated");
  for (const tag of readdirSync(generated)) {
    const file = join(generated, tag, `${tag}.msw.ts`);
    if (existsSync(file)) modules[file] = await import(file);
  }
  return [...session, ...pickAggregators(modules)];
}

/** A public document on the artifacts host, as the API answers it. */
function documentAnswer(path: string): Response | null {
  const base = `${ORGANIZATION}/artifacts/${DOCUMENT_ID}`;
  if (path === base) {
    const { artifact } = getGetArtifactResponseMock();
    return Response.json({
      artifact: {
        ...artifact,
        id: DOCUMENT_ID,
        title: "Launch notes",
        kind: "document",
        visibility: "public",
        currentVersion: 1,
        canEdit: false,
        canDelete: false,
        canShare: false,
      },
    });
  }
  if (path === `${base}/versions/1` || path === `${base}/content`) {
    const content = getGetArtifactVersionResponseMock();
    return Response.json({
      ...content,
      artifactId: DOCUMENT_ID,
      kind: "document",
      version: { ...content.version, number: 1 },
      content: { markdown: DOCUMENT },
    });
  }
  return null;
}

async function answer(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (path.startsWith("/api/")) {
    const document = documentAnswer(path);
    if (document) return document;
    const found = await getResponse(handlers, request);
    return found ?? Response.json({ detail: "No answer." }, { status: 404 });
  }
  const file = join(dist, path);
  if (path !== "/" && !path.endsWith("/") && existsSync(file))
    return new Response(Bun.file(file));
  let html = readFileSync(join(dist, "index.html"), "utf8");
  // The artifacts host answers an artifact's address with this same page and its mark.
  if (path === `/${DOCUMENT_ID}`)
    html = html.replace(
      "</head>",
      '<meta name="openbot:surface" content="artifact-viewer" data-organization="default"></head>',
    );
  return new Response(html, { headers: { "content-type": "text/html" } });
}

beforeAll(async () => {
  if (!asked) return;
  dist = process.env.OPENBOT_APP_DIST ?? "";
  if (!dist) {
    made = mkdtempSync(join(tmpdir(), "openbot-older-safari-"));
    dist = made;
    const build = Bun.spawn(
      [
        "bun",
        "--bun",
        "node_modules/vite/bin/vite.js",
        "build",
        "--outDir",
        dist,
        "--emptyOutDir",
        "--logLevel",
        "error",
      ],
      { cwd: APP, stdout: "inherit", stderr: "inherit" },
    );
    if ((await build.exited) !== 0) throw new Error("vite build failed");
  }
  handlers = await apiHandlers();
  server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      await playwright[engine].launch(
        engine === "chromium" ? { channel: "chromium" } : {},
      ),
    );
}, 600_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  server?.stop(true);
  if (made) rmSync(made, { recursive: true, force: true });
}, BROWSER_TEARDOWN_MS);

type Opened = { page: Page; errors: string[] };

/** A page of the built app in `engine`, with Safari 16.0's regular expressions and functions. */
async function open(
  engine: "chromium" | "webkit",
  path: string,
): Promise<Opened> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({
    viewport: { width: 1200, height: 850 },
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const errors: string[] = [];
  await page.addInitScript({ content: SAFARI_16_FUNCTIONS });
  await page.addInitScript({ content: SAFARI_16_REGEXP });
  page.on("pageerror", (error) => errors.push(`pageerror: ${error.message}`));
  page.on("console", (message) => {
    const text = message.text();
    if (
      message.type() === "error" &&
      /Invalid regular expression|invalid group specifier|uninitialized variable|is not a function|sync validator/i.test(
        text,
      )
    )
      errors.push(`console: ${text}`);
  });
  await page.goto(`http://127.0.0.1:${server.port}${path}`);
  return { page, errors };
}

/** Wait for `shows`, then check the page drew without the error screen or a regex error. */
async function drawn(
  { page, errors }: Opened,
  shows: string,
  name: string,
  engine: string,
) {
  await page
    .getByText(shows, { exact: false })
    .first()
    .waitFor({ timeout: 30_000 })
    .catch(() => {});
  await page.waitForLoadState("networkidle");
  if (shots) {
    mkdirSync(shots, { recursive: true });
    await page.screenshot({
      path: join(shots, `older-safari-${name}-${engine}.png`),
    });
  }
  const text = await page.locator("body").innerText();
  // The app's error screens: a page's, and an artifact's.
  expect(text).not.toContain("couldn't be shown");
  expect(text).not.toContain("Something went wrong");
  expect(errors).toEqual([]);
  expect(text).toContain(shows);
}

describe.concurrent.skipIf(!asked)("the built app in Safari 16.0", () => {
  test("no regular expression in the build needs an engine newer than Safari 16.0's", () => {
    expect(refusedInBuild(dist)).toEqual([]);
  }, 120_000);

  test("no chunk calls a built-in function Safari 16.0 doesn't have", () => {
    expect(newerCallsInBuild(dist)).toEqual([]);
  }, 120_000);

  for (const engine of engines) {
    test(`an Admin page draws with Safari 16.0's regular expressions, ${engine}`, async () => {
      const opened = await open(engine, "/admin/people");
      try {
        await drawn(opened, "People", "admin-people", engine);
      } finally {
        await opened.page.context().close();
      }
    }, 90_000);

    test(`an app page draws with Safari 16.0's regular expressions, ${engine}`, async () => {
      const opened = await open(engine, "/connections");
      try {
        await drawn(opened, "Apps", "connections", engine);
      } finally {
        await opened.page.context().close();
      }
    }, 90_000);

    test(`Admin's Apps page draws with Safari 16.0's functions, ${engine}`, async () => {
      const opened = await open(engine, "/admin/plugins");
      try {
        await drawn(opened, "Only approved connectors", "admin-apps", engine);
      } finally {
        await opened.page.context().close();
      }
    }, 90_000);

    test(`Add custom MCP checks the address with Safari 16.0's functions, ${engine}`, async () => {
      const opened = await open(engine, "/connections/new");
      const { page, errors } = opened;
      try {
        await page.getByLabel("Name").fill("Figma");
        await page.getByLabel("Server address").fill("mcp.figma.com/mcp");
        await page.getByRole("button", { name: "Add custom MCP" }).click();
        await drawn(
          opened,
          "Enter the full address, starting with https://.",
          "add-custom-mcp",
          engine,
        );
        await page.getByLabel("Server address").fill("ftp://mcp.figma.com/mcp");
        await page.getByRole("button", { name: "Add custom MCP" }).click();
        await page
          .getByText("Enter a web address that starts with https://.")
          .waitFor({ timeout: 30_000 });
        expect(errors).toEqual([]);
      } finally {
        await page.context().close();
      }
    }, 90_000);

    test(`a document links its email address and draws its maths with Safari 16.0's regular expressions, ${engine}`, async () => {
      const opened = await open(engine, `/${DOCUMENT_ID}`);
      try {
        await drawn(opened, "Questions go to", "document", engine);
        await expectSettled(() =>
          opened.page.locator(`a[href="mailto:${EMAIL}"]`).count(),
        ).toBe(1);
        await opened.page
          .locator(".katex")
          .first()
          .waitFor({ timeout: 30_000 });
        await expectSettled(() => opened.page.locator(".katex").count()).toBe(
          2,
        );
        expect(opened.errors).toEqual([]);
      } finally {
        await opened.page.context().close();
      }
    }, 90_000);
  }
});
