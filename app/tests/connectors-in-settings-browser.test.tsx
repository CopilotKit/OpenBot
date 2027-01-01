import { afterAll, beforeAll, describe } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * In the new design the connector pages are Settings' Connectors section: opened from Settings, or
 * straight from a link anywhere else (a card in a conversation, a Bot's page, the screen guide), they
 * are drawn in Settings' frame, with its navigation, Connectors lit, and a Back. They used to open in
 * the chat's frame under a "Plugins" title with no way back to Settings. Your invitations, a page
 * outside /settings that Organization opens, is held to the same rule.
 *
 * The whole app on its real route tree, in a real browser, at a desktop's width and a phone's:
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/connectors-in-settings-browser.test.tsx
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDE = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844 };
type Size = typeof WIDE;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "connectors-in-settings.fixture.tsx")],
    target: "browser",
    // An optional map renderer a library loads only when asked to draw a map; not installed.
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

/** Every class the app's source could draw, as the app's build scans it. */
async function appClasses(): Promise<string[]> {
  // Not split on single quotes or brackets: an arbitrary variant holds them.
  const between = /[\s"`]+/;
  const words = new Set<string>();
  for await (const file of new Bun.Glob("**/*.{ts,tsx}").scan(join(APP, "src")))
    for (const word of readFileSync(join(APP, "src", file), "utf8").split(
      between,
    ))
      if (word) words.add(word);
  return [...words];
}

const browsers: [string, Browser][] = [];
let script: string;
let css: string;

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  css = await stylesheet(await appClasses());
  await launchBrowserEngines(
    await import("playwright-core"),
    process.env.OPENBOT_APP_ENGINES,
    browsers,
  );
}, 180_000);

afterAll(async () => {
  for (const [, browser] of browsers) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** A fresh load of the app at `path`. */
async function open(engine: string, size: Size, path: string): Promise<Page> {
  const browser = browsers.find(([name]) => name === engine)?.[1];
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: size,
    colorScheme: "light",
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const where = new URL(route.request().url()).pathname;
    if (where === "/app.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    if (where === "/app.css")
      return route.fulfill({ contentType: "text/css", body: css });
    const font = join(inter, where.split("/").pop() ?? "");
    if (where.includes("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (where.includes(".")) return route.fulfill({ status: 404, body: "" });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="light" style="color-scheme: light"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script type="module" src="/app.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}${path}`, { waitUntil: "domcontentloaded" });
  // The new design is drawn once the server has said it offers it; today's frame until then.
  await page.locator("html[data-redesign]").waitFor({ state: "attached" });
  return page;
}

async function picture(page: Page, name: string) {
  if (!shots) return;
  await page.evaluate(() => document.fonts.ready);
  await still(page);
  mkdirSync(shots, { recursive: true });
  await page.screenshot({ path: join(shots, `${name}.png`) });
}

/** Drawn in Settings' frame: the page's title, its Back, and (on a desktop) the navigation. */
async function inSettingsFrame(
  page: Page,
  title: string,
  phone: boolean,
  section = "connectors",
) {
  const heading = page.locator(".redesign-page [data-slot=page-title]");
  await expectSettled(() => heading.first().innerText()).toBe(title);
  // No Plugins tabs, and no chat frame's page action in the head.
  await expectSettled(() =>
    page.locator("nav[aria-label=Plugins]").count(),
  ).toBe(0);
  await expectSettled(() =>
    page
      .locator("[data-slot=page-search], [data-slot=settings-search]")
      .count(),
  ).not.toBe(0);
  if (!phone)
    await expectSettled(() =>
      page
        .locator("nav[aria-label=Settings] [aria-current=page]")
        .first()
        .getAttribute("data-section"),
    ).toBe(section);
}

/**
 * Every row with a fill of its own at rest, and whether its box is inside the page's column (to a
 * pixel). The pointer is moved off the page first, so no row is lit by it.
 */
async function filledRowsOutside(page: Page) {
  await page.mouse.move(0, 0);
  return page.evaluate(() => {
    const column = document
      .querySelector(".redesign-page [data-slot=page-body]")
      ?.getBoundingClientRect();
    if (!column) return { filled: 0, outside: ["no column"] };
    const filled = [
      ...document.querySelectorAll<HTMLElement>(
        ".redesign-page [data-slot=page-body] [data-slot=item]",
      ),
    ].filter((row) => {
      const fill = getComputedStyle(row).backgroundColor;
      return fill !== "rgba(0, 0, 0, 0)" && fill !== "transparent";
    });
    return {
      filled: filled.length,
      outside: filled
        .filter((row) => {
          const box = row.getBoundingClientRect();
          return box.left < column.left - 1 || box.right > column.right + 1;
        })
        .map((row) => row.textContent?.trim().slice(0, 40) ?? ""),
    };
  });
}

/** The Back a person sees (a desktop's and a phone's are separate links). */
function visibleBack(page: Page) {
  return page.locator(".settings-back:visible").first();
}

describe.skipIf(!asked)("Connectors in Settings' frame", () => {
  for (const engine of selectedEngines(process.env.OPENBOT_APP_ENGINES))
    for (const size of [WIDE, PHONE]) {
      const phone = size.width === PHONE.width;
      test(`Settings, then Connectors, opens in Settings with Back, in ${engine}, ${size.width}px`, async () => {
        const page = await open(engine, size, "/");
        try {
          // Settings: the rail's gear on a desktop, the Account tab on a phone.
          const settings = phone
            ? page.locator("[data-phone-tabs-dock]").getByText("Account")
            : page.getByRole("link", { name: "Global settings", exact: true });
          await settings.first().click();
          await page.waitForURL(`${ORIGIN}/settings`);

          // Connectors: the navigation's entry on a desktop, General's row on a phone.
          const connectors = page
            .locator(
              'nav[aria-label=Settings] a[href="/connections"]:visible, [data-slot=page-body] a[href="/connections"]:visible',
            )
            .first();
          await connectors.click();
          await page.waitForURL(`${ORIGIN}/connections`);
          await inSettingsFrame(page, "Connectors", phone);
          // Nothing on the page says Plugins, and there is one Add connector: the row over the
          // accounts, which here (nothing to browse, an admin) adds one by its address.
          await expectSettled(() =>
            page
              .locator(".redesign-page")
              .getByText(/Plugins/)
              .count(),
          ).toBe(0);
          const add = page
            .locator(".redesign-page")
            .getByText("Add connector", { exact: true });
          await expectSettled(() => add.count()).toBe(1);
          await expectSettled(() =>
            page
              .locator("[data-slot=page-body] a", { hasText: "Add connector" })
              .getAttribute("href"),
          ).toBe("/connections/new");
          // The design's order: Add connector right under the title, then the search.
          await expectSettled(() =>
            page.evaluate(() => {
              const add = [
                ...document.querySelectorAll(
                  ".redesign-page [data-slot=page-body] a",
                ),
              ].find((link) => link.textContent?.includes("Add connector"));
              const search = document.querySelector(
                '.redesign-page input[aria-label="Search connectors"]',
              );
              if (!add || !search) return null;
              return (
                add.getBoundingClientRect().bottom <=
                search.getBoundingClientRect().top
              );
            }),
          ).toBe(true);
          // A row filled at rest (the Vault row) stays inside the column.
          await expectSettled(() => filledRowsOutside(page)).toEqual({
            filled: 1,
            outside: [],
          });
          // Back: out of Settings to Home on a desktop; to Settings' own list on a phone.
          await expectSettled(() => visibleBack(page).innerText()).toContain(
            phone ? "Settings" : "Home",
          );
          await picture(page, `connectors-in-settings-${engine}-${size.width}`);

          await visibleBack(page).click();
          await page.waitForURL(`${ORIGIN}${phone ? "/settings" : "/"}`);
        } finally {
          await page.close();
        }
      }, 120_000);

      test(`Memory's rows keep their fill inside the column, in ${engine}, ${size.width}px`, async () => {
        const page = await open(engine, size, "/memory");
        try {
          await expectSettled(() =>
            page
              .locator(".redesign-page [data-slot=page-title]")
              .first()
              .innerText(),
          ).toBe("Memory");
          await expectSettled(
            async () => (await filledRowsOutside(page)).outside,
          ).toEqual([]);
        } finally {
          await page.close();
        }
      }, 120_000);

      test(`Your invitations opens in Settings, under Organization, in ${engine}, ${size.width}px`, async () => {
        // The organization's "Your invitations" row, or its link in an invitation email.
        const page = await open(engine, size, "/invitations");
        try {
          await inSettingsFrame(page, "Invitations", phone, "organization");
          await expectSettled(() => visibleBack(page).innerText()).toContain(
            "Organization",
          );
          await picture(
            page,
            `invitations-in-settings-${engine}-${size.width}`,
          );
        } finally {
          await page.close();
        }
      }, 120_000);

      test(`a link straight to a connector page opens it in Settings with Back, in ${engine}, ${size.width}px`, async () => {
        // Where a card in a conversation ("Open Add custom MCP connector") or the screen guide sends you.
        const page = await open(engine, size, "/connections/new");
        try {
          await inSettingsFrame(page, "Add custom MCP connector", phone);
          await expectSettled(() => visibleBack(page).innerText()).toContain(
            "Connectors",
          );
          await picture(
            page,
            `connectors-new-in-settings-${engine}-${size.width}`,
          );
          await visibleBack(page).click();
          await page.waitForURL(`${ORIGIN}/connections`);
          await inSettingsFrame(page, "Connectors", phone);
        } finally {
          await page.close();
        }
      }, 120_000);
    }
});
