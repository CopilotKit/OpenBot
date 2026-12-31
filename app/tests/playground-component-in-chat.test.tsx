import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { appPolicyMeta } from "./app-policy";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { BOT, INVOICE, PAYROLL } from "./playground-component-in-chat.data";
import { test } from "./renderer-crash";

/**
 * A component published in the Playground is drawn when its Bot calls it in a conversation, and one
 * the Bot is held back from is still refused.
 *
 * FOUND BY THE END-TO-END RUN ON 1.2.7. An admin published the Playground's starter card as
 * custom_invoice_card, the server listed it among the Bot's components and allowed the call, and the
 * conversation showed "Not shown: custom_invoice_card is not available to this Bot at the moment".
 * The browser-authored components are registered once for the whole app, on whatever page it
 * opened on, and the SDK keeps the renderer a tool was first registered with. That renderer had
 * closed over the grants as they were then: unknown, because no conversation had declared its Bot
 * yet. So it refused every call, for good.
 *
 * Drawn in a real browser from the app's own `SandboxedTools`, the Bot declared as a conversation
 * declares it, the real transcript and CopilotKit's sandbox, with the server played by routes that
 * answer at the API's addresses: the published components first, the Bot's grants a moment after,
 * as a person opening the conversation from Home has them arrive.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/playground-component-in-chat.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> the conversation is saved as playground-component-in-chat-<engine>-
 * <theme>-<width>.png, and the same card in the Playground's Preview as
 * playground-component-preview-<engine>.png, to compare them side by side.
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
const PUBLISHED = /^\/api\/v2\/organizations\/default\/components$/;
const GRANTS = new RegExp(
  `^/api/v2/organizations/default/bots/${BOT}/components$`,
);
/** How long after the published list the Bot's grants arrive. */
const GRANTS_LATER_MS = 400;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "playground-component-in-chat.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

type Theme = "light" | "dark";

/** The page, with the server played: what it was asked, in order. */
async function open(
  engine: string,
  theme: Theme,
  width: number,
  query = "",
): Promise<{ page: Page; served: string[]; granted: Promise<void> }> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: { width, height: 1000 },
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const served: string[] = [];
  let grantsServed = () => {};
  const granted = new Promise<void>((resolve) => {
    grantsServed = resolve;
  });
  let publishedAt: Promise<void> | undefined;
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, async (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/frame.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (PUBLISHED.test(path) && route.request().method() === "GET") {
      served.push("published");
      publishedAt = Promise.resolve();
      return route.fulfill({
        json: { components: [INVOICE, PAYROLL], nextCursor: null },
      });
    }
    if (GRANTS.test(path) && route.request().method() === "GET") {
      // After the published list, as when the conversation is opened from another page.
      await publishedAt;
      await new Promise((resolve) => setTimeout(resolve, GRANTS_LATER_MS));
      served.push("grants");
      await route.fulfill({
        json: {
          components: [
            { name: INVOICE.name, description: INVOICE.description },
          ],
          nextCursor: null,
        },
      });
      grantsServed();
      return;
    }
    if (path.startsWith("/api/"))
      return route.fulfill({ status: 404, json: { detail: "Not found." } });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8">${appPolicyMeta()}<meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/frame.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/${query}`);
  return { page, served, granted };
}

/** The app's stylesheet and font on the page, once what it draws is on it. */
async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  // CopilotKit's stylesheet first, then the app's, as main.tsx imports them.
  await page.addStyleTag({
    content: readFileSync(
      packageStylesheet("@copilotkit/react-core/v2/styles.css"),
      "utf8",
    ),
  });
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

/** The words a sandboxed card shows, from inside its frame; empty while there is none. */
async function sandboxTexts(page: Page): Promise<string[]> {
  const texts: string[] = [];
  for (const frame of page.frames()) {
    if (frame === page.mainFrame()) continue;
    const text = await frame
      .evaluate(() => document.body?.innerText ?? "")
      .catch(() => "");
    if (text.trim()) texts.push(text.replace(/\s+/g, " ").trim());
  }
  return texts;
}

/** Waits until the invoice card's sandbox shows these words. */
function invoiceShows(page: Page, words: string) {
  return page
    .frameLocator(`[data-component=${INVOICE.name}] iframe`)
    .getByText(words)
    .waitFor();
}

/** Waits until the Bot's grants have been drawn: the component it is held back from is refused. */
function grantsDrawn(page: Page) {
  return page
    .locator("[data-testid=component-refused]", {
      hasText: "not available to this Bot",
    })
    .first()
    .waitFor();
}

/** The refusals the conversation shows, as a person reads them. */
function refusals(page: Page) {
  return page
    .locator("[data-testid=component-refused]")
    .evaluateAll((cards) =>
      cards.map((card) =>
        [...card.querySelectorAll("p")]
          .map((line) => line.textContent?.trim())
          .join(" | "),
      ),
    );
}

describe.skipIf(!asked)("a Playground component in a conversation", () => {
  for (const engine of engines)
    test(`is drawn for a Bot holding it, and refused for one held back from it, in ${engine}`, async () => {
      const { page, served, granted } = await open(engine, "light", 1440);
      try {
        // The Bot's grants have arrived, after the published list, and the cards have drawn them.
        await granted;
        expect(served).toEqual(["published", "grants"]);
        await grantsDrawn(page);

        // Only the component the Bot is held back from, and the call refused when it was made.
        expect(await refusals(page)).toEqual([
          "Not shown: Payroll card | Payroll card is not available to this Bot at the moment. An administrator grants components per Bot, and can unpublish one for every Bot at once.",
          "Not shown: Invoice card | That component was switched off for this Bot.",
        ]);
        // The invoice card itself, drawn from the call's arguments in the sandbox.
        await invoiceShows(page, "Invoice 1043");
        expect(await sandboxTexts(page)).toEqual([
          "Invoice 1043 2 hours of design review, due Monday.",
        ]);
        const card = page.locator(`[data-component=${INVOICE.name}] iframe`);
        await expectSettled(() => card.count()).toBe(1);
        expect((await card.boundingBox())?.height ?? 0).toBeGreaterThan(40);
      } finally {
        await page.close();
      }
    }, 60_000);

  test.skipIf(!shots)(
    "screenshots, beside the Playground's Preview",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      for (const engine of engines) {
        for (const [theme, width] of [
          ["light", 1440],
          ["dark", 1440],
          ["light", 390],
        ] as const) {
          const { page } = await open(engine, theme, width);
          try {
            await grantsDrawn(page);
            await invoiceShows(page, "Invoice 1043");
            await styled(page);
            await page.screenshot({
              path: join(
                shots,
                `playground-component-in-chat-${engine}-${theme}-${width}.png`,
              ),
              fullPage: true,
            });
          } finally {
            await page.close();
          }
        }
        const { page } = await open(engine, "light", 1440, "?playground");
        try {
          await page.frameLocator("iframe").getByText("Invoice 1043").waitFor();
          await styled(page);
          await page.screenshot({
            path: join(shots, `playground-component-preview-${engine}.png`),
            fullPage: true,
          });
        } finally {
          await page.close();
        }
      }
    },
    180_000,
  );
});
