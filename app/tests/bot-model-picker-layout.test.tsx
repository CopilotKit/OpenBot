import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { browserBuild } from "./browser-bundle";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { watchResizeLoops } from "./resize-loops";

/**
 * A Bot conversation's model picker, where the Bot's Bot admin allows only some models, drawn in a
 * real browser through the real wiring (bot-model-picker.fixture.tsx): it lists only the models the
 * server returns for the conversation, and a save the Bot doesn't allow says the server's reason in
 * the app's toast and drops the model from the picker. In light and dark, at 390 and at 1440.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-model-picker-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as bot-model-picker-<step>-<engine>-<theme>-<width>.png.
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
const ORIGIN = "http://openbot.test";
const THEMES = ["light", "dark"] as const;
const WINDOWS = [
  { width: 390, height: 844 },
  { width: 1440, height: 900 },
];
const CONVERSATION = "conversation-deal-desk";
const REFUSAL =
  "Deal Desk doesn't allow that model. Pick another one, or ask one of its Bot admins to allow it.";

/** The organization's list. */
const EVERYTHING = [
  { id: "gpt-6.1-terra", label: "GPT-6.1 Terra", vendor: "openai" },
  { id: "gpt-6-sol", label: "GPT-6 Sol", vendor: "openai" },
  { id: "gpt-5.5", label: "GPT-5.5", vendor: "openai" },
  { id: "gpt-4.1", label: "GPT-4.1", vendor: "openai" },
];

/** The vendored marks as data URIs, as Vite's `import.meta.glob` hands them to `@/lib/marks`. */
function marksModule(): string {
  const dir = join(APP, "..", "shared", "marks");
  const marks = Object.fromEntries(
    readdirSync(dir)
      .filter((file) => file.endsWith(".svg"))
      .map((file) => [
        file.replace(".svg", ""),
        `data:image/svg+xml;base64,${readFileSync(join(dir, file)).toString("base64")}`,
      ]),
  );
  return `const marks = ${JSON.stringify(marks)}; export const markFor = (id) => (id && marks[id]) || null;`;
}

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "bot-model-picker.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
    plugins: [
      {
        name: "marks",
        setup(build) {
          build.onResolve({ filter: /^@\/lib\/marks$/ }, () => ({
            path: "marks",
            namespace: "marks",
          }));
          build.onLoad({ filter: /.*/, namespace: "marks" }, () => ({
            contents: marksModule(),
            loader: "js",
          }));
        },
      },
    ],
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  return script.text();
}

/** The directory of an installed package, from the app or the repository root. */
function packageDir(name: string): string {
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  return dir;
}

/** Where `@import "<package>[/<file>]"` lands, by the package's `style` export as Vite reads it. */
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

/** Styles what the page draws now: opening the popup drew classes the last sheet was not built for. */
async function restyle(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await still(page);
}

const browsers = new Map<string, Browser>();
let script: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines) {
    const type: BrowserType = playwright[engine];
    browsers.set(
      engine,
      // The CI job installs full Chromium without the headless shell.
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

describe.skipIf(!asked)("a Bot conversation's model picker", () => {
  for (const engine of engines)
    for (const theme of THEMES)
      for (const window of WINDOWS)
        test(`lists only what the Bot allows, and says a refused save, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const browser = browsers.get(engine);
          if (!browser) throw new Error(`no ${engine}`);
          const page = await browser.newPage({
            viewport: window,
            colorScheme: theme,
            reducedMotion: "reduce",
          });
          /** Every page error, by the step it came in, so a failure says where. */
          const errors: string[] = [];
          let step = "loading";
          page.on("pageerror", (error) =>
            errors.push(`${step}: ${error.message}`),
          );
          const resizeLoops = await watchResizeLoops(page);
          /** What the Bot allows now: its Bot admin takes Sol off while the picker is open. */
          let allows = new Set(["gpt-5.5", "gpt-6-sol"]);
          const catalogueReads: (string | null)[] = [];
          const inter = join(packageDir("@fontsource-variable/inter"), "files");
          await page.route(`${ORIGIN}/**`, async (route) => {
            const url = new URL(route.request().url());
            const path = url.pathname;
            if (path === "/screens.js")
              return route.fulfill({
                contentType: "text/javascript",
                body: script,
              });
            const font = join(inter, path.split("/").pop() ?? "");
            if (path.startsWith("/files/") && existsSync(font))
              return route.fulfill({ path: font });
            if (path.endsWith("/model-catalogue")) {
              const conversation = url.searchParams.get("conversation");
              catalogueReads.push(conversation);
              return route.fulfill({
                json: {
                  provider: "openai",
                  source: "openai",
                  exposure: "all",
                  default: "gpt-5.5",
                  choosable: true,
                  listed: true,
                  models:
                    conversation === CONVERSATION
                      ? EVERYTHING.filter((one) => allows.has(one.id))
                      : EVERYTHING,
                },
              });
            }
            if (path.endsWith(`/model-choices/${CONVERSATION}`)) {
              const method = route.request().method();
              if (method === "PUT") {
                const pick = route.request().postDataJSON() as {
                  model: string | null;
                };
                if (pick.model !== null && !allows.has(pick.model))
                  return route.fulfill({
                    status: 403,
                    contentType: "application/problem+json",
                    body: JSON.stringify({
                      type: "https://open.bot/errors/bot-model-not-allowed",
                      title: "This Bot doesn't allow that model.",
                      status: 403,
                      detail: REFUSAL,
                      code: "BOT_MODEL_NOT_ALLOWED",
                      category: "permission",
                      retryable: false,
                    }),
                  });
              }
              return route.fulfill({ json: { model: null, effort: null } });
            }
            if (path.startsWith("/api/"))
              return route.fulfill({ status: 404, body: "" });
            return route.fulfill({
              contentType: "text/html",
              body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/screens.js"></script></body></html>`,
            });
          });
          const shot = async (step: string) => {
            if (!shots) return;
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `bot-model-picker-${step}-${engine}-${theme}-${window.width}.png`,
              ),
            });
          };
          try {
            await page.goto(`${ORIGIN}/`);
            const trigger = page.getByRole("combobox", { name: /^Model:/ });
            await trigger.waitFor();
            await restyle(page);
            await page.evaluate(() => document.fonts.ready);
            step = "opening the picker";
            await trigger.click();
            const models = page.getByRole("group", { name: "Models" });
            await models.getByRole("option", { name: /GPT-6 Sol/ }).waitFor();
            await page.mouse.move(0, 0);
            await restyle(page);
            await shot("open");
            // Only what the server returned for this conversation.
            await expectSettled(() =>
              models.locator("[data-slot=model-name]").allTextContents(),
            ).toEqual(["GPT-6 Sol", "GPT-5.5"]);
            expect(catalogueReads).toEqual([CONVERSATION]);

            // Its Bot admin takes Sol off; the person picks it in the open picker.
            allows = new Set(["gpt-5.5"]);
            step = "picking a refused model";
            await models.getByRole("option", { name: /GPT-6 Sol/ }).click();
            const said = page.getByText(REFUSAL);
            await said.waitFor();
            await page.mouse.move(0, 0);
            await restyle(page);
            await shot("refused");
            // The toast keeps to the window.
            const box = await steadyBox(said);
            expect(box).not.toBeNull();
            if (box) {
              expect(box.x).toBeGreaterThanOrEqual(-0.5);
              expect(box.x + box.width).toBeLessThanOrEqual(window.width + 0.5);
            }
            // Read again for the conversation: Sol is gone from the picker.
            await expectSettled(() => catalogueReads.length).toBe(2);
            expect(catalogueReads).toEqual([CONVERSATION, CONVERSATION]);
            step = "opening the picker again";
            await page.getByRole("combobox", { name: /^Model:/ }).click();
            await models.getByRole("option").first().waitFor();
            await expectSettled(() =>
              models.locator("[data-slot=model-name]").allTextContents(),
            ).toEqual(["GPT-5.5"]);
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            // No page error, a "ResizeObserver loop" warning included, and no size watcher that
            // resizes what it watches in the same frame, which is what that warning comes from.
            expect(errors).toEqual([]);
            expect(await resizeLoops()).toEqual([]);
          } finally {
            await page.close();
          }
        }, 60_000);
});
