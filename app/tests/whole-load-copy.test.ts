import { afterAll, beforeAll, describe, expect } from "bun:test";
import { basename, join } from "node:path";
import type { Server } from "bun";
import type { Browser, BrowserType } from "playwright-core";
import { ownCopyForWholeLoads } from "../vite.config";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { expectSettled } from "../../tests/support/settled-read";

/**
 * A package the app imports by name and also loads whole with `import()` keeps out of the page what
 * only the whole load needs, and both draw.
 *
 * FOUND MOVING TO VITE 8. Rolldown puts a package's entry and everything it re-exports in one place
 * when the package is also loaded whole, so all of Recharts (Sankey, Treemap, Funnel...) joined what
 * the chat page loads, because CopilotKit's chart and the A2UI chart load it with `import("recharts")`
 * and the usage report imports a few charts by name. The build gives that `import()` a copy of its
 * own (`ownCopyForWholeLoads` in vite.config.ts). Recharts keeps state in React contexts, so this
 * builds a page with both kinds of chart, as Vite builds the app, and draws it in a real browser.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/whole-load-copy.test.ts
 *
 * Chromium by default; OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, as CI runs it.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const engines = (process.env.OPENBOT_APP_ENGINES ?? "chromium")
  .split(",")
  .map((engine) => engine.trim())
  .filter((engine) => engine === "chromium" || engine === "webkit") as (
  | "chromium"
  | "webkit"
)[];

const APP = join(import.meta.dir, "..");
const PAGE = `<!doctype html><html><body>
<div id="by-name"></div><div id="loaded-whole"></div>
<script type="module" src="./entry.js"></script></body></html>`;

/** The fixture as Vite builds the app: Rolldown, the React plugin, and the copy for whole loads. */
async function bundle(): Promise<Map<string, string>> {
  const { build: viteBuild } = await import("vite");
  const react = (await import("@vitejs/plugin-react")).default;
  const built = await viteBuild({
    configFile: false,
    root: APP,
    base: "./",
    logLevel: "silent",
    mode: "production",
    plugins: [react(), ownCopyForWholeLoads(["recharts"])],
    build: {
      write: false,
      target: "esnext",
      modulePreload: { polyfill: false },
      rolldownOptions: {
        input: join(import.meta.dir, "whole-load-copy.fixture.tsx"),
        output: {
          entryFileNames: "entry.js",
          chunkFileNames: "[name]-[hash].js",
        },
      },
    },
  });
  const files = new Map<string, string>();
  for (const result of Array.isArray(built) ? built : [built])
    if ("output" in result)
      for (const output of result.output)
        if (output.type === "chunk")
          files.set(basename(output.fileName), output.code);
  return files;
}

/** Every file a file loads with it, by its static imports. */
function loadsWith(
  files: Map<string, string>,
  file: string,
  into = new Set<string>(),
) {
  if (into.has(file)) return into;
  into.add(file);
  for (const match of (files.get(file) ?? "").matchAll(
    /(?:\bfrom|\bimport)\s*"\.\/([^"]+\.js)"/g,
  ))
    loadsWith(files, match[1] ?? "", into);
  return into;
}

let files: Map<string, string>;
let server: Server<undefined>;
const browsers = new Map<string, Browser>();

beforeAll(async () => {
  if (!asked) return;
  files = await bundle();
  server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(request) {
      const name = new URL(request.url).pathname.slice(1);
      if (name === "")
        return new Response(PAGE, { headers: { "content-type": "text/html" } });
      const code = files.get(name);
      return code === undefined
        ? new Response("not found", { status: 404 })
        : new Response(code, {
            headers: { "content-type": "text/javascript" },
          });
    },
  });
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    // The CI job installs full Chromium without the headless shell.
    browsers.set(
      engine,
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
  await server?.stop(true);
}, BROWSER_TEARDOWN_MS);

describe.skipIf(!asked)("A package loaded whole as well as by name", () => {
  test("the part that imports a chart by name loads none of the charts only the whole load has", () => {
    const byName = [...files].find(([, code]) =>
      /["'`]by-name["'`]/.test(code),
    )?.[0];
    expect(byName).toBeDefined();
    // Treemap is a chart only all of Recharts has; that part draws a bar chart.
    const withEveryChart = [...loadsWith(files, byName ?? "")].filter((file) =>
      /recharts-treemap/.test(files.get(file) ?? ""),
    );
    expect(withEveryChart).toEqual([]);
  });

  for (const engine of engines)
    test(`a chart from each draws its bars, in ${engine}`, async () => {
      const browser = browsers.get(engine);
      if (!browser) throw new Error(`no ${engine}`);
      const page = await browser.newPage();
      const errors: string[] = [];
      page.on("pageerror", (error) => errors.push(error.message));
      try {
        await page.goto(`http://127.0.0.1:${server.port}/`);
        for (const id of ["by-name", "loaded-whole"]) {
          const chart = page.locator(`#${id} svg.recharts-surface`);
          await chart.waitFor();
          // Each chart draws one bar for each of the three figures.
          await expectSettled(() =>
            chart.locator(".recharts-bar-rectangle").count(),
          ).toBe(3);
        }
        expect(errors).toEqual([]);
      } finally {
        await page.close();
      }
    });
});
