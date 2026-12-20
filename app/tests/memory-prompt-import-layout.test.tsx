import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * Bringing memory from another assistant, laid out and used in a real Chromium: Memory's way in,
 * the import screen, an answer pasted and added, and what was added listed with Forget, wide and on
 * a phone, in the team edition and in OpenBot Desktop's, where it goes into standing instructions.
 * Nothing runs past the page.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/memory-prompt-import-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each, light and dark, as
 * memory-import-<view>-<theme>-<width>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const ANSWER = [
  "```",
  "## Instructions",
  "- Always answer in British English.",
  "",
  "## Memories",
  "- Priya is a product designer at a fintech startup in Leeds.",
  "- Has a dog called Biscuit.",
  "```",
].join("\n");

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "memory-prompt-import-layout.fixture.tsx"),
    ],
    target: "browser",
    external: ["maplibre-gl"],
    // `@/lib/marks` is Vite's `import.meta.glob`, so no brand marks, as in the other browser tests.
    plugins: [
      {
        name: "no-marks",
        setup(build) {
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
    define: {
      "process.env.NODE_ENV": JSON.stringify("production"),
      "import.meta.env.DEV": "false",
      "import.meta.env.PROD": "true",
      "import.meta.env.MODE": JSON.stringify("production"),
    },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

function packageStylesheet(id: string): string {
  const parts = id.split("/");
  const name = id.startsWith("@") ? parts.slice(0, 2).join("/") : parts[0];
  const dir = packageDir(name);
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

let browser: Browser | undefined;
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const { chromium } = await import("playwright-core");
  // The CI job installs full Chromium without the headless shell.
  browser = await chromium.launch({ channel: "chromium" });
});

afterAll(async () => {
  await browser?.close();
}, BROWSER_TEARDOWN_MS);

/** The primitives' own classes, which a screen draws only once it is used (a menu, a pressed state). */
const PRIMITIVES = [
  "button.tsx",
  "select.tsx",
  "textarea.tsx",
  "field.tsx",
  "item.tsx",
].flatMap((file) =>
  readFileSync(join(APP, "src", "components", "ui", file), "utf8").split(
    /[\s"'`]+/,
  ),
);

async function open(
  query: string,
  width: number,
  ready: string,
  theme: "light" | "dark" = "light",
): Promise<Page> {
  if (!browser) throw new Error("no browser");
  const page = await browser.newPage({
    viewport: { width, height: 1000 },
    deviceScaleFactor: 2,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
      });
    if (path === "/screens.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?${query}`);
  await page.getByText(ready).first().waitFor();
  await still(page);
  await style(page);
  return page;
}

/** Styles the page for every class it draws now, as the app's build would have. */
async function style(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set([...classes, ...PRIMITIVES])]),
  });
  await page.evaluate(() => document.fonts.ready);
}

/** Pastes the answer and adds it, as a person does. */
async function addAnswer(page: Page, button: string) {
  await page.getByLabel("Answer").fill(ANSWER);
  await page.getByRole("button", { name: button }).click();
}

const fitsWidth = (page: Page, width: number) =>
  page
    .evaluate(() => document.documentElement.scrollWidth)
    .then((scroll) => expect(scroll).toBeLessThanOrEqual(width));

describe.skipIf(!asked)("bringing memory from another assistant", () => {
  for (const width of [1280, 390])
    test(`at ${width}px, Memory leads to it, and an answer added is listed with Forget`, async () => {
      const memory = await open("view=memory", width, "Memory");
      try {
        // A row that opens the import screen.
        expect(
          await memory
            .getByText("Bring memory from another assistant")
            .evaluate((element) => element.closest("a")?.getAttribute("href")),
        ).toBe("/memory/import");
        await fitsWidth(memory, width);
      } finally {
        await memory.close();
      }
      const page = await open("view=import", width, "Copy this prompt");
      try {
        await fitsWidth(page, width);
        await addAnswer(page, "Add to memory");
        await page.getByText("Added to memory").waitFor();
        await page
          .getByText("5 memories: 4 new, 1 already known.", { exact: false })
          .waitFor();
        await style(page);
        await fitsWidth(page, width);
        // Forget one here, and it leaves the list.
        const rows = page.locator("[data-slot=item]", {
          hasText: "Has a dog called Biscuit.",
        });
        await rows.getByRole("button", { name: "Forget" }).click();
        await rows.waitFor({ state: "detached" });
      } finally {
        await page.close();
      }
    }, 60_000);

  test("in OpenBot Desktop, it says the answer went into standing instructions", async () => {
    const page = await open(
      "view=import&edition=personal",
      1280,
      "Copy this prompt",
    );
    try {
      await addAnswer(page, "Add to standing instructions");
      await page.getByText("Added to standing instructions").waitFor();
      await page.getByText("See standing instructions").waitFor();
    } finally {
      await page.close();
    }
  }, 60_000);

  test.skipIf(!shots)(
    "screenshots, light and dark",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      for (const theme of ["light", "dark"] as const)
        for (const width of [1280, 390]) {
          const name = (view: string) =>
            join(shots, `memory-import-${view}-${theme}-${width}.png`);
          const memory = await open("view=memory", width, "Memory", theme);
          await memory.screenshot({
            path: name("memory"),
            animations: "disabled",
          });
          await memory.close();
          const page = await open(
            "view=import",
            width,
            "Copy this prompt",
            theme,
          );
          await page.screenshot({
            path: name("empty"),
            fullPage: true,
            animations: "disabled",
          });
          await addAnswer(page, "Add to memory");
          await page.getByText("Added to memory").waitFor();
          await style(page);
          await page.getByText("Added to memory").scrollIntoViewIfNeeded();
          await page.screenshot({
            path: name("added"),
            animations: "disabled",
          });
          await page.close();
          const desktop = await open(
            "view=import&edition=personal",
            width,
            "Copy this prompt",
            theme,
          );
          await addAnswer(desktop, "Add to standing instructions");
          await desktop.getByText("Added to standing instructions").waitFor();
          await style(desktop);
          await desktop
            .getByText("Added to standing instructions")
            .scrollIntoViewIfNeeded();
          await desktop.screenshot({
            path: name("desktop-added"),
            animations: "disabled",
          });
          await desktop.close();
        }
    },
    300_000,
  );
});
