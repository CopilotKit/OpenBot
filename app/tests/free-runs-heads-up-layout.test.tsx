import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { addStyle } from "./page-style";
import { endWaitsAfterAll } from "../../tests/support/wait-until";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";

/**
 * The heads-ups before the free Bot runs are used up, and the Plan and Pricing rows in Settings,
 * drawn by a real browser with the app's stylesheet: at 400 and at 450 of 500, for an admin and a
 * member, light and dark, at a wide window and a phone's. Nothing runs off the screen, the dialog
 * is the app's own dialog at the app's own width (the trial-used-up dialog is drawn beside it for
 * comparison), and the pricing link opens a new tab. free-runs-heads-up.test.tsx holds the
 * behaviour.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/free-runs-heads-up-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each state is saved as heads-up-<scene>-<state>-<engine>-<theme>-<width>.png.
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
const WIDTHS = [1440, 390] as const;
const THEMES = ["light", "dark"] as const;
const PRICING = "https://open.bot/pricing";

const assets = new Map<string, Buffer>();

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "free-runs-heads-up-layout.fixture.tsx"),
    ],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
  });
  if (!built.success) throw new AggregateError(built.logs, "bundle failed");
  const script = built.outputs.find((output) => output.kind === "entry-point");
  if (!script) throw new Error("bundle has no entry point");
  for (const output of built.outputs)
    if (output.kind === "asset")
      assets.set(
        output.path.split("/").pop() ?? "",
        Buffer.from(await output.arrayBuffer()),
      );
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
      await type.launch(engine === "chromium" ? { channel: "chromium" } : {}),
    );
  }
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

type Look = {
  engine: string;
  theme: (typeof THEMES)[number];
  width: number;
};

async function open(
  look: Look,
  params: { scene: string; used?: number; admin: boolean },
  ready: string,
): Promise<Page> {
  const browser = browsers.get(look.engine);
  if (!browser) throw new Error(`no ${look.engine}`);
  const page = await browser.newPage({
    viewport: { width: look.width, height: look.width < 600 ? 844 : 900 },
    deviceScaleFactor: 2,
    colorScheme: look.theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/heads-up.js"></script></body></html>`,
      });
    if (path === "/heads-up.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const asset = assets.get(path.split("/").pop() ?? "");
    if (asset)
      return route.fulfill({
        contentType: path.endsWith(".webp") ? "image/webp" : "image/png",
        body: asset,
      });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(
    `${ORIGIN}/?scene=${params.scene}&used=${params.used ?? 400}&admin=${params.admin ? 1 : 0}&width=${look.width}&theme=${look.theme}`,
  );
  await page.locator(ready).first().waitFor();
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await addStyle(page, await stylesheet([...new Set(classes)]));
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  return page;
}

async function shot(page: Page, name: string, look: Look) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  await page.screenshot({
    path: join(
      shots,
      `heads-up-${name}-${look.engine}-${look.theme}-${look.width}.png`,
    ),
  });
}

/** Whether anything runs off the screen's right edge. */
function sideways(page: Page): Promise<boolean> {
  return page.evaluate(
    () =>
      document.documentElement.scrollWidth > innerWidth ||
      [...document.querySelectorAll("[role=dialog], [role=progressbar]")].some(
        (element) => element.getBoundingClientRect().right > innerWidth + 0.5,
      ),
  );
}

/** The dialog's box, its corner radius and its padding, to hold it to the app's own dialog. */
function dialogLook(page: Page) {
  return page.evaluate(() => {
    const dialog = document.querySelector("[role=dialog]") as HTMLElement;
    const style = getComputedStyle(dialog);
    const box = dialog.getBoundingClientRect();
    return {
      width: Math.round(box.width),
      radius: style.borderTopLeftRadius,
      padding: style.paddingTop,
      background: style.backgroundColor,
      titleSize: getComputedStyle(
        dialog.querySelector("[data-slot=dialog-title]") as Element,
      ).fontSize,
    };
  });
}

const looks: Look[] = engines.flatMap((engine) =>
  THEMES.flatMap((theme) => WIDTHS.map((width) => ({ engine, theme, width }))),
);

// Side by side: each test opens and closes its own page (renderer-crash.ts, `test`).
describe.concurrent.skipIf(!asked)(
  "the free-runs heads-ups, in a real browser",
  () => {
    endWaitsAfterAll();
    for (const look of looks) {
      const where = `${look.engine}, ${look.theme}, ${look.width}px`;
      for (const [used, admin] of [
        [400, true],
        [450, true],
        [450, false],
      ] as const)
        test(`the heads-up at ${used}, ${admin ? "admin" : "member"}, ${where}`, async () => {
          const page = await open(
            look,
            { scene: "headsup", used, admin },
            "[data-slot=free-runs-heads-up]",
          );
          try {
            const name = `dialog-${used}-${admin ? "admin" : "member"}`;
            await shot(page, name, look);
            const dialog = page.getByRole("dialog");
            const said = (await dialog.textContent()) ?? "";
            expect(said).toContain(
              used === 400
                ? "You've used 400 of your 500 free Bot runs"
                : "50 free Bot runs left",
            );
            expect(said).toContain(`${used} of 500 Bot runs used`);
            expect(said).not.toMatch(/\$|per member/);
            const link = dialog.getByRole("link", { name: "See pricing" });
            await expectSettled(() => link.getAttribute("href")).toBe(PRICING);
            await expectSettled(() => link.getAttribute("target")).toBe(
              "_blank",
            );
            await expectSettled(() => link.getAttribute("rel")).toBe(
              "noopener noreferrer",
            );
            // The title whole, on the screen, and the buttons side by side on one line.
            const laid = await page.evaluate(() => {
              const dialog = document.querySelector("[role=dialog]");
              const box = dialog?.getBoundingClientRect();
              const footer = dialog
                ?.querySelector("[data-slot=dialog-footer]")
                ?.getBoundingClientRect();
              const buttons = [
                ...(dialog?.querySelectorAll(
                  "[data-slot=dialog-footer] a, [data-slot=dialog-footer] button",
                ) ?? []),
              ].map((each) => each.getBoundingClientRect());
              return {
                onScreen:
                  !!box &&
                  box.top >= 0 &&
                  box.bottom <= innerHeight &&
                  box.left >= 0,
                oneLine:
                  buttons.length === 2 &&
                  Math.abs(buttons[0].top - buttons[1].top) < 1 &&
                  !!footer,
                // Focus starts on the main button, as on the app's other dialogs.
                focused: document.activeElement?.textContent?.trim() ?? "",
              };
            });
            expect(laid).toEqual({
              onScreen: true,
              oneLine: true,
              focused: "Got it",
            });
            expect(await sideways(page)).toBe(false);
          } finally {
            await page.close();
          }
        }, 60_000);

      test(`the heads-up matches the app's own dialog, ${where}`, async () => {
        const ours = await open(
          look,
          { scene: "headsup", used: 400, admin: true },
          "[data-slot=free-runs-heads-up]",
        );
        const theirs = await open(
          look,
          { scene: "compare", admin: true },
          "[role=dialog]",
        );
        try {
          await shot(theirs, "compare-used-up-admin", look);
          expect(await dialogLook(ours)).toEqual(await dialogLook(theirs));
        } finally {
          await ours.close();
          await theirs.close();
        }
      }, 60_000);

      test(`Settings: the count and the Pricing row, ${where}`, async () => {
        const page = await open(
          look,
          { scene: "settings", used: 412, admin: true },
          "[role=progressbar]",
        );
        try {
          await shot(page, "settings-412", look);
          await expectSettled(() =>
            page.getByRole("progressbar").textContent(),
          ).toContain("412 of 500 Bot runs used");
          const pricing = page.getByRole("link", { name: /Pricing/ });
          await expectSettled(() => pricing.getAttribute("href")).toBe(PRICING);
          await expectSettled(() => pricing.getAttribute("target")).toBe(
            "_blank",
          );
          // The Pricing row is a row like the Plan row above it: same height band, same inset.
          const rows = await page.evaluate(() => {
            const items = [
              ...document.querySelectorAll("[data-slot=item]"),
            ] as HTMLElement[];
            const plan = items.find((item) =>
              item.textContent?.startsWith("Plan"),
            );
            const pricing = items.find((item) =>
              item.textContent?.startsWith("Pricing"),
            );
            const a = plan?.getBoundingClientRect();
            const b = pricing?.getBoundingClientRect();
            return {
              sameLeft: !!a && !!b && Math.abs(a.left - b.left) < 1,
              sameWidth: !!a && !!b && Math.abs(a.width - b.width) < 1,
              pricingTall: (b?.height ?? 0) >= 56,
            };
          });
          expect(rows).toEqual({
            sameLeft: true,
            sameWidth: true,
            pricingTall: true,
          });
          // The value beside the label keeps to one line.
          const valueLines = await page
            .locator("[data-slot=progress-value]")
            .evaluate((value) => value.getClientRects().length);
          expect(valueLines).toBe(1);
          expect(await sideways(page)).toBe(false);
        } finally {
          await page.close();
        }
      }, 60_000);
    }
  },
);
