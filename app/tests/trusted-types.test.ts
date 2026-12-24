import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import {
  isEmptyFunction,
  TRUSTED_TYPES_POLICY_NAMES,
} from "@/lib/trusted-types";
import { expectSettled } from "../../tests/support/settled-read";
import { appPolicyMeta } from "./app-policy";
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";

// It launches a browser (scripts/test-timeouts.ts): at least 30 s, Playwright's own test default.
setDefaultTimeout(30_000);

/**
 * TRUSTED TYPES ARE ON IN THE APP, AND THE APP STILL DRAWS.
 *
 * Artifacts put pages nobody at OpenBot wrote on the screen, in sandboxed frames. What keeps one of
 * them from reaching OpenBot itself is the sandbox, and that nothing in OpenBot's own page ever
 * turns a string into markup or code: one assistant's preview was taken over in October 2026 by
 * its own page writing a frame's message into `innerHTML`. With Trusted Types enforced the browser
 * refuses that outright, and `lib/trusted-types.ts` decides what may pass.
 *
 * Two things are held here. `index.html` enforces it before any script runs, and `main.tsx` puts
 * the policies in place before anything else. And, in a real Chromium with the app's own `<meta>`:
 * a string aimed at each place that runs code never runs, and every surface that hands the browser
 * markup (a reply's Markdown, maths, code and diagram, the gallery, A2UI's Lit, a generative UI
 * frame, an MCP app's frame inside CopilotKit's proxy, the terminal, sign-in, chunk recovery) draws
 * what it should with no Trusted Types violation and nothing of its markup taken out.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/trusted-types.test.ts
 *
 * With OPENBOT_APP_SHOTS=<dir> each surface is saved as tt-<surface>-<theme>.png.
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
type Engine = (typeof engines)[number];

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;

describe("Trusted Types are switched on for the whole app", () => {
  test("index.html enforces them before any script, for exactly the policies the app makes", () => {
    const html = readFileSync(join(APP, "index.html"), "utf8");
    const meta = appPolicyMeta();
    const content = /content="([^"]*)"/.exec(meta)?.[1] ?? "";
    const directives = Object.fromEntries(
      content
        .split(";")
        .map((part) => part.trim().split(/\s+/))
        .filter((words) => words[0])
        .map(([name, ...values]) => [name, values]),
    );
    expect(directives["require-trusted-types-for"]).toEqual(["'script'"]);
    expect([...(directives["trusted-types"] ?? [])].sort()).toEqual(
      [...TRUSTED_TYPES_POLICY_NAMES].sort(),
    );
    // Never a name a script could take again, which would undo the list.
    expect(directives["trusted-types"]).not.toContain("'allow-duplicates'");
    // Before the first script: a policy in the head after a script does not cover it.
    expect(html.indexOf(meta)).toBeLessThan(html.indexOf("<script"));
  });

  test("only an empty function goes unlogged when code from a string is refused", () => {
    // Chromium's wording of `new Function("")`, and WebKit's.
    expect(isEmptyFunction("Function", "(function anonymous(\n) {\n\n})")).toBe(
      true,
    );
    expect(isEmptyFunction("Function", "(\n) {\n\n}")).toBe(true);
    // Zod's compiled parser, an attacker's payload, or any other sink: logged.
    expect(
      isEmptyFunction(
        "Function",
        "(function anonymous(shape,payload,ctx\n) {\nconst input = payload.value;\n})",
      ),
    ).toBe(false);
    expect(
      isEmptyFunction("Function", "(function anonymous(\n) {\nalert(1)\n})"),
    ).toBe(false);
    expect(isEmptyFunction("eval", "")).toBe(false);
  });

  test("main.tsx makes the policies before it imports anything else", () => {
    const main = readFileSync(join(APP, "src", "main.tsx"), "utf8");
    const imports = [...main.matchAll(/^import\s.*$/gm)].map((line) => line[0]);
    expect(imports[0]).toBe('import "./lib/trusted-types";');
  });
});

/** The fixture and what it imports, built for a browser. */
async function bundle(): Promise<Map<string, { type: string; body: Blob }>> {
  // CopilotKit's MCP Apps renderer is its dependency, not the app's: its sandbox page from there.
  const reactCore = dirname(
    Bun.resolveSync("@copilotkit/react-core/package.json", APP),
  );
  const mcpSandbox = join(
    dirname(
      Bun.resolveSync("@copilotkit/mcp-apps-renderer/package.json", reactCore),
    ),
    "dist",
    "sandbox.mjs",
  );
  const built = await Bun.build({
    entrypoints: [join(import.meta.dir, "trusted-types.fixture.tsx")],
    target: "browser",
    naming: { entry: "fixture.[ext]", asset: "[name].[ext]" },
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    external: ["maplibre-gl"],
    plugins: [
      {
        name: "fixture-modules",
        setup(build) {
          build.onResolve({ filter: /^mcp-apps-sandbox$/ }, () => ({
            path: mcpSandbox,
          }));
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "no-marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "no-marks" }, () => ({
            contents: "export const markFor = () => null;",
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const files = new Map<string, { type: string; body: Blob }>();
  for (const output of built.outputs)
    files.set(`/${basename(output.path)}`, {
      type: output.type,
      body: output,
    });
  return files;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package for ${id}`);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice(name.length)}`;
  const entry = pkg.exports?.[subpath];
  const file =
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css");
  return join(dir, file);
}

/** The app's stylesheet, built by Tailwind for these classes, as the app's build does. */
async function stylesheet(classes: string[]): Promise<string> {
  const tailwind = dirname(Bun.resolveSync("tailwindcss/package.json", APP));
  const entry = join(APP, "src", "styles.css");
  const compiler = await compile(readFileSync(entry, "utf8"), {
    base: dirname(entry),
    loadStylesheet: async (id, base) => {
      const path =
        id === "tailwindcss"
          ? join(tailwind, "index.css")
          : id.startsWith(".")
            ? join(base, id)
            : packageStylesheet(id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

let files: Map<string, { type: string; body: Blob }>;
const browsers = new Map<Engine, Browser>();

beforeAll(async () => {
  if (!asked) return;
  files = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      engine === "chromium"
        ? await playwright.chromium.launch({ channel: "chromium" })
        : await playwright.webkit.launch(),
    );
}, 180_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, 30_000);

const UNAUTHENTICATED = {
  type: "https://open.bot/errors/auth-unauthenticated",
  title: "Authentication is required.",
  status: 401,
  detail: "Authentication required.",
  code: "AUTH_UNAUTHENTICATED",
  category: "auth",
  retryable: false,
  requestId: "req_test",
  traceId: "trace_test",
};

/**
 * The one violation that is expected here: AG-UI's older copy of Zod (the `zod/v4` in Zod 3.25)
 * tries `new Function("")` once to learn whether it may compile parsers, and is refused (it then
 * doesn't). This bundle is made by `Bun.build`; the app's own build makes that copy read the shared
 * `jitless` (`shareZodSettings` in vite.config.ts), and trusted-types-build.test.ts holds the built
 * app to no violation at all.
 */
const ZOD_PROBE_VIOLATION =
  /^TT-VIOLATION require-trusted-types-for Function\|[\s(){}]*$/;

type Opened = { page: Page; problems: string[] };

/** The fixture at `surface`, with the app's own `<meta>`, and every Trusted Types problem it met. */
async function open(
  engine: Engine,
  surface: string,
  theme: (typeof THEMES)[number],
): Promise<Opened> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const context = await browser.newContext({
    viewport: { width: 900, height: 900 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  const page = await context.newPage();
  const problems: string[] = [];
  // Every frame, the sandboxed ones too, says what it refused.
  await page.addInitScript(() => {
    document.addEventListener("securitypolicyviolation", (event) =>
      console.error(
        `TT-VIOLATION ${event.violatedDirective} ${event.sample}`.slice(0, 300),
      ),
    );
  });
  page.on("console", (message) => {
    const text = message.text();
    if (process.env.OPENBOT_TT_DEBUG) console.log(`[${surface}] ${text}`);
    if (ZOD_PROBE_VIOLATION.test(text)) return;
    if (
      text.startsWith("TT-VIOLATION") ||
      text.includes("OpenBot's Trusted Types policy refused")
    )
      problems.push(text);
  });
  page.on("pageerror", (error) => problems.push(`pageerror: ${error.message}`));
  const meta = appPolicyMeta();
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/api/v2/organizations/default/deployment")
      return route.fulfill({
        json: GetDeploymentResponse.parse({
          ...getGetDeploymentResponseMock(),
          authProviders: ["google"],
          ssoConfigured: false,
          ssoRequired: false,
          hostedSignIn: false,
        }),
      });
    if (path.startsWith("/api/"))
      return route.fulfill({
        status: 401,
        contentType: "application/problem+json",
        body: JSON.stringify(UNAUTHENTICATED),
      });
    const file = files.get(path);
    if (file)
      return file.body
        .arrayBuffer()
        .then((body) =>
          route.fulfill({ contentType: file.type, body: Buffer.from(body) }),
        );
    if (path.startsWith("/assets/") || path.includes("."))
      return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en"><head><meta charset="utf-8">${meta}<meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/fixture.css"></head><body><div id="root"></div><script type="module" src="/fixture.js"></script></body></html>`,
    });
  });
  // A computer's terminal: its socket, speaking the server's protocol.
  await page.routeWebSocket(/\/computers\/notes-bot\/terminal$/, (socket) => {
    socket.send(JSON.stringify({ type: "snapshot", cols: 80, rows: 24 }));
    socket.send(
      Buffer.from("~ $ echo hello from the bot\r\nhello from the bot\r\n~ $ "),
    );
    socket.send(JSON.stringify({ type: "ready" }));
  });
  const path = surface === "sign" ? "/sign" : "/";
  await page.goto(`${ORIGIN}${path}?surface=${surface}&theme=${theme}`);
  return { page, problems };
}

/** What each surface must show once drawn: proof its markup reached the screen whole. */
const SURFACES: Record<string, (page: Page) => Promise<void>> = {
  async reply(page) {
    await page.getByText("Done: the table above is final.").waitFor();
    // The table, as a table.
    await page.getByRole("cell", { name: "Sales" }).waitFor();
    // Maths drawn by KaTeX, keeping the TeX it was drawn from.
    await page.locator(".katex-display").waitFor();
    const tex = await page
      .locator('annotation[encoding="application/x-tex"]')
      .allTextContents();
    expect(tex.join(" ")).toContain("g = \\frac{r_1 - r_0}{r_0}");
    // The code block, highlighted: its words in coloured spans.
    await page
      .locator('[data-streamdown="code-block"] span[style]')
      .first()
      .waitFor({ timeout: 20_000 });
    await expectSettled(() =>
      page.locator('[data-streamdown="code-block"]').first().innerText(),
    ).toContain("def growth(before, after):");
    // A diagram's source, which the app shows as code (it draws no Mermaid in a reply).
    await page.getByText("flowchart LR").first().waitFor();
  },
  async copilot(page) {
    // Mermaid's diagram, drawn as SVG with its labels in it.
    await page
      .locator("svg")
      .filter({ hasText: "New lead" })
      .first()
      .waitFor({ timeout: 30_000 });
    await page.getByText("First call").first().waitFor();
  },
  async gallery(page) {
    await page.getByText("Revenue by team").waitFor();
    await page.getByText("Engineering").first().waitFor();
    await page.getByText("Where the month went").waitFor();
    await page.locator(".katex").first().waitFor();
    await expectSettled(() =>
      page
        .locator('annotation[encoding="application/x-tex"]')
        .first()
        .textContent(),
    ).toContain("M = P\\frac{r}{1-(1+r)^{-n}}");
  },
  async a2ui(page) {
    await page.getByText("Before you go").waitFor({ timeout: 20_000 });
    await page
      .getByText("Check the forecast and book the train by Thursday.")
      .waitFor();
  },
  async generative(page) {
    // An interface a Bot wrote, in a conversation, its own script having drawn into it.
    const frame = page.frameLocator("iframe.websandbox__frame");
    await frame
      .locator("#out")
      .getByText("Drawn by its own script")
      .waitFor({ timeout: 20_000 });
    // First in it: the sandbox's script, the frame's policy, the focus rule; then the page's own.
    await expectSettled(() =>
      frame.locator("html").evaluate((html) => ({
        head: [...(html.querySelector("head")?.children ?? [])]
          .slice(0, 5)
          .map((element) =>
            element.localName === "script"
              ? element.textContent?.includes("document.hasFocus()")
                ? "focus rule"
                : element.textContent?.includes("ruledFirst")
                  ? "own script"
                  : "sandbox script"
              : element.getAttribute("http-equiv") || element.localName,
          ),
        ruledFirst: (window as { ruledFirst?: boolean }).ruledFirst,
        moved: (window as { moved?: number }).moved ?? "no",
        note: html.getAttribute("data-note"),
      })),
    ).toEqual({
      head: [
        "sandbox script",
        "Content-Security-Policy",
        "focus rule",
        "own script",
        "title",
      ],
      ruledFirst: true,
      moved: "no",
      note: "</script><head><script>window.moved=1</script>",
    });
  },
  async playground(page) {
    // Admin's Playground, the whole screen, its starter component drawn in the preview.
    await page
      .getByRole("heading", { name: "Playground" })
      .waitFor({ timeout: 20_000 });
    await page
      .frameLocator("iframe.websandbox__frame")
      .getByRole("heading", { name: "A worked example" })
      .waitFor({ timeout: 20_000 });
  },
  async mcp(page) {
    await page
      .locator("[data-mcp-said]")
      .getByText("MCP app drawn", { exact: true })
      .waitFor({ timeout: 20_000 });
  },
  async terminal(page) {
    await page
      .locator(".xterm-rows")
      .getByText("hello from the bot")
      .first()
      .waitFor({ timeout: 20_000 });
  },
  async sign(page) {
    await page
      .getByRole("button", { name: "Continue with Google" })
      .waitFor({ timeout: 20_000 });
  },
  async chunk(page) {
    await page.locator('[data-served-build$="/fixture.js"]').waitFor();
  },
  async artifacts(page) {
    // A document's Mermaid fence, drawn by the kinds' renderer as SVG.
    await page
      .locator("[data-slot=artifact-diagram][data-state=drawn] svg")
      .filter({ hasText: "Review" })
      .first()
      .waitFor({ timeout: 30_000 });
    // An SVG diagram, cleaned and drawn.
    await page.getByText("Pipeline stages").waitFor();
    // A slide's html block.
    await page.getByText("Drawn from a block").first().waitFor();
  },
};

/** The page as drawn, styled by the app's stylesheet for the classes on it, when shots are asked for. */
async function shoot(page: Page, name: string) {
  if (!shots) return;
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  // A `<style>`'s text is not one of the places Trusted Types guard.
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`), fullPage: true });
}

describe.skipIf(!asked)("With Trusted Types enforced", () => {
  for (const engine of engines) {
    test(`${engine}: a string aimed at a place that runs code never runs`, async () => {
      const { page } = await open(engine, "attacks", "light");
      try {
        await page.locator("[data-attacks-done]").waitFor({ timeout: 20_000 });
        const lines = await page.locator("[data-attacks] li").allTextContents();
        expect(lines).toEqual([
          // Markup is cleaned on the way in: the handler is gone, the rest is drawn.
          'innerHTML with an onerror handler: allowed (handler never ran, markup <img src="data:,"><b>kept</b>)',
          "a script's text: refused (TypeError)",
          "a script's text as markup: allowed (script never ran)",
          "eval: refused (EvalError)",
          "a script from another site: refused (TypeError)",
          "a script on this site: allowed",
          // A frame that could reach OpenBot stops itself before any of its markup is read.
          "a frame with no sandbox: did not run",
          "a frame sandboxed with its parent's origin: did not run",
          // A sandboxed frame runs as it would anywhere, `innerHTML` and all.
          "a sandboxed frame: ran: x",
          "title: ",
          "pwned: no",
          "done",
        ]);
      } finally {
        await page.context().close();
      }
    }, 60_000);

    for (const theme of THEMES)
      for (const [surface, drawn] of Object.entries(SURFACES))
        test(`${engine}, ${surface}, ${theme}: drawn whole, with no Trusted Types violation`, async () => {
          const { page, problems } = await open(engine, surface, theme);
          try {
            await drawn(page);
            await shoot(
              page,
              `tt-${surface}-${theme}${engine === "chromium" ? "" : `-${engine}`}`,
            );
            expect(problems).toEqual([]);
          } finally {
            await page.context().close();
          }
        }, 90_000);
  }
});
