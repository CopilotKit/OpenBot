import { beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { steadyBox } from "../../tests/support/steady-box";
import { browserBuild } from "./browser-bundle";
import { ownBrowsersAsked, selectedEngines } from "./browser-engines";
import { marksPlugin } from "./marks-plugin";
import { test } from "./renderer-crash";

/**
 * Bot admin's home, a Bot's Overview with its Model popover, and its Routines & triggers tab hold
 * their layout from a narrow window to a desktop one, light and dark: nothing runs past the window
 * (the home's table scrolls inside its own card on a narrow window, as the audit log's does); the
 * Participants facepile draws four faces then +N; a Bot somebody else keeps private is listed but
 * opens nothing; the header's Open chat and close button sit on the title's line; and the Model
 * popover stays on screen with the allowed models read-only.
 *
 * Rendered in real browsers, one at a time, with the app's stylesheet and the real components.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/bot-admin-screens-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each screen at each width, light and dark, as
 * bot-admin-<browser>-<width>-<theme>-<view>.png. OPENBOT_APP_ENGINES=chromium,webkit adds Safari's
 * engine.
 */
const asked = ownBrowsersAsked();
const shots = process.env.OPENBOT_APP_SHOTS;

const APP = join(import.meta.dir, "..");
const ORIGIN = "http://openbot.test";
const WIDTHS = { narrow: 768, desktop: 1440 } as const;
/** Each screen, and words it draws once its reads are in. */
const VIEWS = {
  home: "Support desk",
  overview: "Answer from the help centre first.",
  model: "Answer from the help centre first.",
  spend: "Answer from the help centre first.",
  skills: "refund-requests",
  routines: "Weekly ticket digest",
  connectors: "Zendesk",
  sharing: "Shared with",
  activity: "Audit log",
  "home-monthly": "Support desk",
  "activity-monthly": "Audit log",
} as const;
type View = keyof typeof VIEWS;

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "bot-admin-screens-layout.fixture.tsx"),
    ],
    target: "browser",
    plugins: [marksPlugin],
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

/** Every class these screens can draw, so what appears only after a press (the popover) is styled. */
const COMPONENTS = join(APP, "src", "components");
const PRIMITIVES = [
  ...[
    "button.tsx",
    "badge.tsx",
    "popover.tsx",
    "item.tsx",
    "tabs.tsx",
    "table.tsx",
    "card.tsx",
    "radio-group.tsx",
    "tooltip.tsx",
    "separator.tsx",
    "avatar.tsx",
  ].map((file) => join(COMPONENTS, "ui", file)),
  join(COMPONENTS, "layout", "page-shell.tsx"),
  join(COMPONENTS, "layout", "page-parts.tsx"),
  join(COMPONENTS, "bot-profile", "default-model.tsx"),
  // Every component Bot admin's screens mount, folders included (sharing/, instructions-skills/).
  ...["bot-admin", "bot-connectors", "bot-profile"].flatMap((folder) =>
    readdirSync(join(COMPONENTS, folder), { recursive: true })
      .map(String)
      .filter((file) => file.endsWith(".tsx"))
      .map((file) => join(COMPONENTS, folder, file)),
  ),
].flatMap((path) =>
  existsSync(path) ? readFileSync(path, "utf8").split(/[\s"'`]+/) : [],
);

let script: string;
const engines: { name: string; type: BrowserType; channel?: string }[] = [];

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  const selected = selectedEngines(process.env.OPENBOT_APP_ENGINES);
  engines.push({
    name: "chromium",
    type: playwright.chromium,
    channel: "chromium",
  });
  if (selected.has("webkit"))
    engines.push({ name: "webkit", type: playwright.webkit });
});

/** Each engine in turn, one browser open at a time, always closed. */
async function eachBrowser(
  use: (name: string, browser: Browser) => Promise<void>,
) {
  for (const { name, type, channel } of engines) {
    let browser: Browser;
    try {
      browser = await type.launch(channel ? { channel } : {});
    } catch (error) {
      if (name === "chromium") throw error;
      console.warn(`${name} not installed, skipped: ${String(error)}`);
      continue;
    }
    try {
      await use(name, browser);
    } finally {
      await browser.close();
    }
  }
}

const settled = (page: Page) =>
  page.waitForFunction(() => document.getAnimations().length === 0);

/** Styled for everything now on the page, and at rest. */
async function style(page: Page) {
  const classes = await page.evaluate(() => [
    ...new Set(
      [...document.querySelectorAll("[class]")].flatMap((element) => [
        ...element.classList,
      ]),
    ),
  ]);
  await page.addStyleTag({
    content: await stylesheet([
      ...new Set([...classes, ...PRIMITIVES]),
      "bg-background",
      "text-foreground",
      "dark",
    ]),
  });
  await page.evaluate(() => document.fonts.ready);
  await settled(page);
}

async function open(
  browser: Browser,
  view: View,
  width: number,
  theme: "light" | "dark" = "light",
  query = "",
): Promise<Page> {
  const page = await browser.newPage({
    viewport: { width, height: 900 },
    deviceScaleFactor: 2,
  });
  // A stated midday, so "Next run in 3 days" and every other time draws the same words any hour.
  await page.clock.setFixedTime(new Date("2026-12-16T12:00:00Z"));
  page.on("pageerror", (error) => console.error(error));
  // A screen that throws draws the router's error screen and logs why: say it here.
  page.on("console", (message) => {
    if (message.type() === "error" && !message.text().includes("404"))
      console.error(`[${view}] ${message.text()}`);
  });
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en" class="${theme}"><head><meta charset="utf-8"></head><body class="bg-background text-foreground"><div id="root"></div><script type="module" src="/page.js"></script></body></html>`,
      });
    if (path === "/page.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    return route.fulfill({ status: 404 });
  });
  await page.goto(`${ORIGIN}/?view=${view}${query}`);
  try {
    await page.getByText(VIEWS[view]).first().waitFor();
    if (view === "home") await page.getByText("1,284").first().waitFor();
    if (view.endsWith("-monthly"))
      await page.getByText("Claude Opus list prices").waitFor();
    if (view === "overview" || view === "model" || view === "spend") {
      await page.getByText("Claude Sonnet 5.5", { exact: false }).waitFor();
      // Every row's answer is in: the last ones to arrive are Sharing's and the audit log's.
      await page.locator("[data-row=sharing] [data-slot=row-value]").waitFor();
      await page.locator("[data-row=audit] [data-slot=row-value]").waitFor();
      await page.locator("[data-spend-row]").waitFor();
    }
  } catch (error) {
    const drawn = await page.evaluate(
      () =>
        `${document.body.innerText}\n${document.body.innerHTML.slice(0, 2000)}`,
    );
    const unanswered = await page.evaluate(() => [
      ...((window as unknown as { unanswered?: Set<string> }).unanswered ?? []),
    ]);
    throw new Error(
      `The ${view} screen never drew. It drew:\n${drawn}\nUnanswered: ${unanswered.join(", ")}`,
      { cause: error },
    );
  }
  await style(page);
  return page;
}

/** Open the Model row's popover and wait for it to rest. */
async function openModel(page: Page) {
  await page.getByRole("button", { name: /^Model/ }).click();
  await page.getByText("Allowed models").first().waitFor();
  await page.mouse.move(0, 0);
  await settled(page);
}

/** Open the Spend row's limit form and wait for it to rest. */
async function openSpend(page: Page) {
  await page.locator("[data-spend-row]").click();
  await page.getByLabel("Monthly limit").waitFor();
  await page.mouse.move(0, 0);
  await settled(page);
}

/** The popover a view opens before it is looked at. */
async function opened(page: Page, view: View) {
  if (view === "model") await openModel(page);
  if (view === "spend") await openSpend(page);
}

/**
 * Every address the screen asked for that the fixture didn't answer. A screenshot of a screen
 * short of an answer shows "Couldn't load" where the real one shows the thing (as slice 1's did),
 * so none is allowed.
 */
function unansweredOn(page: Page): Promise<string[]> {
  return page.evaluate(() => [
    ...((window as unknown as { unanswered?: Set<string> }).unanswered ?? []),
  ]);
}

/** Each Overview row's answer, by row, as drawn. */
function rowValues(page: Page): Promise<Record<string, string>> {
  return page.evaluate(() =>
    Object.fromEntries(
      [...document.querySelectorAll("[data-row]")].map((row) => [
        row.getAttribute("data-row"),
        [
          row.querySelector("[data-slot=row-note]")?.textContent ?? "",
          row.querySelector("[data-slot=row-value]")?.textContent ?? "",
        ].join(" | "),
      ]),
    ),
  );
}

/**
 * Anything drawn past the window's edges, outside a box that scrolls on its own (the home's table
 * scrolls inside its card on a narrow window). SVG shapes are left to their SVG.
 */
async function pastTheWindow(page: Page) {
  return page.evaluate(() => {
    const width = document.documentElement.clientWidth;
    const scrollsItself = (element: Element) => {
      for (let up = element.parentElement; up; up = up.parentElement) {
        const overflow = getComputedStyle(up).overflowX;
        if (overflow === "auto" || overflow === "scroll") return true;
      }
      return false;
    };
    const out = [...document.querySelectorAll<HTMLElement>("body *")]
      .filter((element) => {
        if ((element as unknown as SVGElement).ownerSVGElement) return false;
        if (scrollsItself(element)) return false;
        const box = element.getBoundingClientRect();
        if (box.width === 0 || box.height === 0) return false;
        return box.right > width + 1 || box.left < -1;
      })
      .map(
        (element) =>
          `${element.tagName} ${element.getAttribute("data-slot") ?? ""} ${element.textContent?.slice(0, 40) ?? ""}`,
      );
    return { scrolls: document.documentElement.scrollWidth > width, out };
  });
}

/** What the top of the Sharing tab says, and the Overview's Sharing row, moving between the two. */
async function saidOf(page: Page) {
  const line = page
    .locator("section", {
      has: page.getByRole("heading", { name: "Shared with" }),
    })
    .locator("p")
    .first();
  await line.waitFor();
  const sharing = await line.textContent();
  await goTo(page, "/bot-admin/support");
  const row = page.locator("[data-row=sharing] [data-slot=row-value]");
  await row.waitFor();
  const overview = await row.textContent();
  return { sharing, overview };
}

const goTo = (page: Page, path: string) =>
  page.evaluate(
    (to) =>
      (window as unknown as { openTab: (path: string) => void }).openTab(to),
    path,
  );

describe.skipIf(!asked)("Bot admin's screens", () => {
  /*
   * Regression, 28 Dec 2026: a Bot published to everyone still said "Only the owner" at the top of
   * its Sharing tab, and the Overview kept its old answer until the page was reloaded.
   */
  for (const [label, width] of Object.entries(WIDTHS))
    test(`at ${label} width, publishing a Bot to everyone and unpublishing it changes who can use it on Sharing and Overview, without a reload`, async () => {
      await eachBrowser(async (name, browser) => {
        const page = await open(
          browser,
          "sharing",
          width,
          "light",
          "&publishing=1",
        );
        const shot = async (step: string) => {
          if (!shots) return;
          mkdirSync(shots, { recursive: true });
          await style(page);
          await page.screenshot({
            path: join(shots, `who-${step}-${name}-${width}.png`),
            fullPage: true,
          });
        };
        const look = async (step: string) => {
          await shot(`${step}-sharing`);
          const said = await saidOf(page);
          await shot(`${step}-overview`);
          expect(await pastTheWindow(page)).toEqual({
            scrolls: false,
            out: [],
          });
          await goTo(page, "/bot-admin/support/sharing");
          await page.getByRole("heading", { name: "Shared with" }).waitFor();
          expect(await pastTheWindow(page)).toEqual({
            scrolls: false,
            out: [],
          });
          return said;
        };
        try {
          await expectSettled(() =>
            page.getByRole("button", { name: /^Audience/ }).count(),
          ).toBe(1);
          const nobody = {
            sharing: "Only the owner",
            overview: "Only the owner",
          };
          expect(await look("before")).toEqual(nobody);

          await page.getByRole("button", { name: /^Audience/ }).click();
          const publish = page
            .getByRole("dialog")
            .getByRole("button", { name: "Publish" });
          await publish.waitFor();
          await style(page);
          await publish.click();
          await page.getByRole("button", { name: "Unpublish" }).waitFor();
          await expectSettled(() =>
            page
              .getByText("Everyone in the organization", { exact: true })
              .count(),
          ).not.toBe(0);
          expect(await look("published")).toEqual({
            sharing: "Everyone in the organization",
            overview: "Everyone in the organization",
          });

          await page.getByRole("button", { name: "Unpublish" }).click();
          await page.getByText("Not published").first().waitFor();
          await expectSettled(() =>
            page
              .getByText("Everyone in the organization", { exact: true })
              .count(),
          ).toBe(0);
          expect(await look("unpublished")).toEqual(nobody);
        } finally {
          await page.close();
        }
      });
    }, 120_000);

  for (const [label, width] of Object.entries(WIDTHS)) {
    test(`at ${label} width (${width}px), every screen fits, and the home, header and Model popover draw as they should`, async () => {
      await eachBrowser(async (name, browser) => {
        for (const view of Object.keys(VIEWS) as View[]) {
          const page = await open(browser, view, width);
          try {
            await opened(page, view);
            expect({
              browser: name,
              view,
              ...(await pastTheWindow(page)),
              unanswered: await unansweredOn(page),
            }).toEqual({
              browser: name,
              view,
              scrolls: false,
              out: [],
              unanswered: [],
            });
            // Nothing on any screen says it couldn't load.
            await expectSettled(async () => ({
              view,
              failed: await page
                .getByText(/Couldn't load|Couldn’t load/)
                .allTextContents(),
            })).toEqual({ view, failed: [] });

            if (view === "home") {
              // The owner on the app's blue, everybody else opaque, so no face shows through the
              // one it overlaps (light and dark: the fills are tokens).
              const faces = await page.evaluate(() => {
                // Any CSS color as the screen paints it: through a canvas, so oklch reads too.
                const canvas = document.createElement("canvas");
                canvas.width = 1;
                canvas.height = 1;
                const paint = canvas.getContext("2d", {
                  willReadFrequently: true,
                });
                const painted = (color: string) => {
                  if (!paint) return { luminance: 0, alpha: 0 };
                  paint.clearRect(0, 0, 1, 1);
                  paint.fillStyle = color;
                  paint.fillRect(0, 0, 1, 1);
                  const [r = 0, g = 0, b = 0, a = 0] = paint.getImageData(
                    0,
                    0,
                    1,
                    1,
                  ).data;
                  const linear = (v: number) => {
                    const c = v / 255;
                    return c <= 0.04045
                      ? c / 12.92
                      : ((c + 0.055) / 1.055) ** 2.4;
                  };
                  return {
                    luminance:
                      0.2126 * linear(r) +
                      0.7152 * linear(g) +
                      0.0722 * linear(b),
                    alpha: a / 255,
                  };
                };
                const pageFill =
                  document.querySelector("[data-page]")?.parentElement;
                const ground = painted(
                  pageFill
                    ? getComputedStyle(pageFill).backgroundColor
                    : "white",
                ).luminance;
                return [
                  ...document.querySelectorAll(
                    "[data-participant] [data-slot=avatar]",
                  ),
                ].map((face) => {
                  const fill = getComputedStyle(face).backgroundColor;
                  const { luminance, alpha } = painted(fill);
                  const [light, dark] = [
                    Math.max(luminance, ground),
                    Math.min(luminance, ground),
                  ];
                  return {
                    owner:
                      face
                        .closest("[data-participant]")
                        ?.getAttribute("data-participant") === "owner",
                    fill,
                    opaque: alpha === 1,
                    // WCAG's contrast ratio of the face against the page.
                    standsOut:
                      Math.round(((light + 0.05) / (dark + 0.05)) * 10) / 10 >=
                      3,
                  };
                });
              });
              expect(faces.length).toBeGreaterThan(0);
              // Every face opaque, and at least 3:1 against the page (WCAG's for a graphic), so
              // no face vanishes into it on light.
              for (const face of faces)
                expect(face).toMatchObject({ opaque: true, standsOut: true });
              const owners = new Set(
                faces.filter((f) => f.owner).map((f) => f.fill),
              );
              const others = new Set(
                faces.filter((f) => !f.owner).map((f) => f.fill),
              );
              expect(owners.size).toBe(1);
              expect([...others].some((fill) => owners.has(fill))).toBe(false);
              // The organization admin sees each Bot's spend, from the organization's usage.
              const support = page.getByRole("row", { name: /Support desk/ });
              await expectSettled(() =>
                support.locator("[data-cell=spend]").textContent(),
              ).toBe("$412.50");
              // A Bot that ran only on models with no known price is not priced, never $0.00.
              await expectSettled(() =>
                page
                  .getByRole("row", { name: /Payroll/ })
                  .locator("[data-cell=spend]")
                  .textContent(),
              ).toBe("Not priced");
              // The requests waiting on the Bots the admin looks after.
              await expectSettled(() =>
                page
                  .getByRole("heading", { name: "Connector requests" })
                  .count(),
              ).toBe(1);
            }

            if (view === "overview") {
              // Each row says what its own slice's answer says (the fixture's answers are the API's
              // shapes): Skills from determined/ and learned/, Routines & triggers from the Bot's
              // routines and triggers, Connectors from its apps' actions, Private computer from the
              // Bot, Sharing from who it is shared with, Audit from the audit log's retention.
              expect(await rowValues(page)).toMatchObject({
                skills: "What it knows how to do. | 5 skills",
                routines: "1 paused | 2 routines · 1 trigger",
                connectors: "2 actions ask first | 2 connectors",
                computer: "One per person, only for this Bot. | On",
                sharing:
                  "Conversations private · Learning shared | Everyone in the organization",
                audit: "Only visible to super admins. | Kept 1 year",
              });
              // The Model row says how many models people may switch to.
              await expectSettled(() =>
                page.getByRole("button", { name: /^Model/ }).textContent(),
              ).toContain("2 models allowed");
              // Spend past 85% of its limit draws amber, as the server says (`near`).
              const spend = page.locator("[data-spend-row]");
              await expectSettled(() =>
                spend.getAttribute("data-spend-state"),
              ).toBe("near");
              await expectSettled(() => spend.textContent()).toContain(
                "$44.00 of $50.00",
              );
              // Instructions open INSTRUCTIONS.md on Instructions & skills.
              await expectSettled(() =>
                page.locator("[data-row=instructions]").getAttribute("href"),
              ).toBe(
                `/bot-admin/support/skills?file=determined%2FINSTRUCTIONS.md`,
              );
            }

            if (view === "home") {
              // Four faces then +N, on the Bot with seven on it.
              const row = page.getByRole("row", { name: /Support desk/ });
              await expectSettled(() => row.getByText("+3").isVisible()).toBe(
                true,
              );
              // Somebody else's private Bot is listed, and opens nothing.
              const payroll = page.getByRole("row", {
                name: /Private to its owner/,
              });
              await expectSettled(() => payroll.getByRole("link").count()).toBe(
                0,
              );
              // Every other Bot opens.
              await expectSettled(() =>
                page
                  .getByRole("link", { name: /Support desk|Sales notes/ })
                  .count(),
              ).toBeGreaterThanOrEqual(2);
            }

            if (view === "overview" || view === "model") {
              // Open chat and the close button sit on the title's line, inside the window.
              const title = await steadyBox(
                page.getByRole("heading", { level: 1 }),
              );
              const close = await steadyBox(
                page
                  // A router link drawn as a Button, which says it is a button (ui/button.tsx).
                  .getByRole("button", {
                    name: "Close this Bot and go back to Bot admin",
                  }),
              );
              expect(title && close).toBeTruthy();
              if (title && close) {
                expect(close.x + close.width).toBeLessThanOrEqual(width);
                expect(Math.abs(close.y - title.y)).toBeLessThan(24);
              }
              // Six tabs, Overview the one open.
              await expectSettled(() => page.getByRole("tab").count()).toBe(6);
              // The first thing drawn sits 32px under the tabs, as on every tabbed page (the
              // layout skill's rhythm), not 80px under an empty wrapper.
              const gap = await page.evaluate(() => {
                const nav = document
                  .querySelector("[role=tablist]")
                  ?.closest("nav");
                let next = nav?.nextElementSibling;
                while (next && next.getBoundingClientRect().height === 0)
                  next = next.nextElementSibling;
                if (!nav || !next) return null;
                const first = next.querySelector("*") ?? next;
                return Math.round(
                  Math.min(
                    next.getBoundingClientRect().top,
                    first.getBoundingClientRect().top,
                  ) - nav.getBoundingClientRect().bottom,
                );
              });
              expect({ browser: name, view, gap }).toEqual({
                browser: name,
                view,
                gap: 32,
              });
            }

            if (view === "model" || view === "spend") {
              const popover = await steadyBox(
                page.locator("[data-slot=popover-content]"),
              );
              expect(
                popover !== null &&
                  popover.x >= 0 &&
                  popover.x + popover.width <= width,
              ).toBe(true);
            }

            if (view === "model") {
              // The Bot's own Allowed models, chosen here: only the two ticked, the default
              // always among them.
              await expectSettled(() =>
                page
                  .getByRole("radio", { name: "Only specific models" })
                  .isChecked(),
              ).toBe(true);
              expect(
                await page
                  .getByRole("checkbox", { name: /^Allow / })
                  .evaluateAll((boxes) =>
                    boxes.map((box) => box.getAttribute("aria-checked")),
                  ),
              ).toEqual(["true", "true", "false"]);
            }
          } finally {
            await page.close();
          }
        }
      });
    }, 240_000);
  }

  test.skipIf(!shots)(
    "screenshots of each screen at each width, light and dark",
    async () => {
      if (!shots) return;
      mkdirSync(shots, { recursive: true });
      await eachBrowser(async (name, browser) => {
        for (const [label, width] of Object.entries(WIDTHS))
          for (const theme of ["light", "dark"] as const)
            for (const view of Object.keys(VIEWS) as View[]) {
              const page = await open(browser, view, width, theme);
              try {
                await opened(page, view);
                await page.screenshot({
                  path: join(
                    shots,
                    `bot-admin-${name}-${label}-${theme}-${view}.png`,
                  ),
                  fullPage: view !== "model" && view !== "spend",
                });
              } finally {
                await page.close();
              }
            }
      });
    },
    600_000,
  );
});
