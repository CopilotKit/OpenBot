import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";
import { browserBuild } from "./browser-bundle";

/**
 * `offer_model_choice`'s card in a real browser, beside the composer's own model picker for the same
 * conversation: running, the picker with the model the Bot named marked Suggested, a Bot that picks
 * its own model, and refused.
 *
 * THE PRESS IS THE PERSON'S, AND IT IS THE COMPOSER'S SAVE. Pressing a model on the card sends
 * `replaceModelChoice` for the conversation as the composer does (PUT model-choices), the card and
 * the composer's picker then both show it, a thinking level pressed after it is saved with it, and a
 * reload reads it back from the server. Nothing is sent before a press.
 *
 * In the app's stylesheet, light and dark, at a laptop's width and a phone's: nothing scrolls
 * sideways and every card is whole inside the window.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/offer-model-choice-card-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as offer-model-choice-<engine>-<theme>-<width>.png, and the
 * composer's picker open beside the card as ...-beside.png.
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
const CONVERSATION = "conv-model-card";
/** The fixture's conversation of several Bots that share no model. */
const APART = "conv-bots-apart";
const CATALOGUE_PATH = "/api/v2/organizations/default/model-catalogue";
const CHOICE_PATH = `/api/v2/organizations/default/people/me/model-choices/${CONVERSATION}`;

/** What people may pick here, as the server answers `?view=offered`. */
const CATALOGUE = {
  provider: "openai",
  source: "openai",
  exposure: "allowed",
  default: "gpt-6.1-terra",
  choosable: true,
  listed: true,
  models: [
    {
      id: "gpt-6.1-sol",
      label: "GPT-6.1 Sol",
      vendor: "openai",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    {
      id: "gpt-6.1-terra",
      label: "GPT-6.1 Terra",
      vendor: "openai",
      efforts: ["low", "medium", "high", "xhigh"],
      defaultEffort: "medium",
    },
    { id: "gpt-6-luna", label: "GPT-6 Luna", vendor: "openai" },
    // Dated snapshots, named as the server's catalogue names them: the model, then its date.
    {
      id: "gpt-4.1-2025-04-14",
      label: "GPT-4.1 (2025-04-14)",
      vendor: "openai",
    },
    { id: "o3-2025-04-16", label: "o3 (2025-04-16)", vendor: "openai" },
  ],
  imageModels: [],
  imageModel: null,
};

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

async function bundle(fixture: string): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, fixture)],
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

const browsers = new Map<string, Browser>();
let script = "";

beforeAll(async () => {
  if (!asked) return;
  script = await bundle("offer-model-choice-card-layout.fixture.tsx");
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

/** The server's side: the person's pick for the conversation, and every save it was sent. */
type Server = {
  saved: { model: string | null; effort: string | null };
  puts: Record<string, unknown>[];
};

async function open(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
  server: Server,
): Promise<Page> {
  const browser = browsers.get(engine);
  if (!browser) throw new Error(`no ${engine}`);
  const page = await browser.newPage({
    viewport: window,
    colorScheme: theme,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  const inter = join(packageDir("@fontsource-variable/inter"), "files");
  await page.route(`${ORIGIN}/**`, (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === "/cards.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    // A conversation whose Bots share no model: the server lists none, and nothing can be chosen.
    if (
      path === CATALOGUE_PATH &&
      new URL(request.url()).searchParams.get("conversation") === APART
    )
      return route.fulfill({
        json: { ...CATALOGUE, models: [], choosable: false },
      });
    if (path === CATALOGUE_PATH) return route.fulfill({ json: CATALOGUE });
    if (path === CHOICE_PATH && request.method() === "PUT") {
      const body = request.postDataJSON() as Record<string, unknown>;
      server.puts.push(body);
      server.saved = {
        model: (body.model as string | null) ?? null,
        effort: (body.effort as string | null) ?? null,
      };
      return route.fulfill({ json: server.saved });
    }
    if (path === CHOICE_PATH) return route.fulfill({ json: server.saved });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/cards.js"></script></body></html>`,
    });
  });
  await load(page);
  return page;
}

/** Load the page, wait for the card's live pick, and give it the app's stylesheet. */
async function load(page: Page, again = false) {
  if (again) await page.reload();
  else await page.goto(`${ORIGIN}/`);
  await page
    .locator("[data-model-card]:not([data-busy])")
    .waitFor({ timeout: 15_000 });
  await page
    .locator('[data-slot="composer-model"]')
    .waitFor({ timeout: 15_000 });
  await styled(page);
}

async function styled(page: Page) {
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({
    content: await stylesheet([...new Set(classes)]),
  });
  await page.evaluate(() => document.fonts.ready);
  await still(page);
}

type Drawn = {
  state: string;
  title: string;
  caption: string;
  text: string;
  selected: string[];
  suggested: string[];
  efforts: string[];
  effort: string | null;
  inside: boolean;
  rows: number;
  noModels: boolean;
};

function read(page: Page): Promise<Record<string, Drawn>> {
  return page.evaluate(() => {
    const words = (node: Element | null | undefined) =>
      (node?.textContent ?? "").replace(/\s+/g, " ").trim();
    const out: Record<string, Drawn> = {};
    for (const part of document.querySelectorAll("[data-part]")) {
      const card = part.querySelector("[data-settings-card]");
      if (!card) continue;
      const box = card.getBoundingClientRect();
      const name = (row: Element) =>
        words(row.querySelector('[data-slot="model-name"]'));
      out[part.getAttribute("data-part") ?? ""] = {
        state: card.getAttribute("data-state") ?? "",
        title: words(card.querySelector("figcaption p")),
        caption: words(card.querySelector("figcaption p + p")),
        text: words(card),
        selected: [
          ...card.querySelectorAll("[data-model-row][data-selected]"),
        ].map(name),
        suggested: [
          ...card.querySelectorAll("[data-model-row][data-suggested]"),
        ].map(name),
        efforts: [...card.querySelectorAll("[data-effort-row]")].map(
          (row) => row.getAttribute("data-effort-row") ?? "",
        ),
        effort:
          card
            .querySelector("[data-effort-row][data-selected]")
            ?.getAttribute("data-effort-row") ?? null,
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
        rows: card.querySelectorAll("[data-model-row]").length,
        noModels: card.querySelector("[data-no-models]") !== null,
      };
    }
    return out;
  }) as Promise<Record<string, Drawn>>;
}

const composerSays = (page: Page) =>
  page
    .locator('[data-slot="composer-model"]')
    .getAttribute("aria-label")
    .then((label) => label ?? "");

describe.skipIf(!asked)("offer_model_choice's card", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`running, the picker, picks its own and refused, and a press saved as the composer saves it, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const server: Server = {
            saved: { model: null, effort: null },
            puts: [],
          };
          const page = await open(engine, theme, window, server);
          const shot = async (name: string) => {
            if (!shots) return;
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(
                shots,
                `offer-model-choice-${engine}-${theme}-${window.width}${name}.png`,
              ),
              fullPage: true,
            });
          };
          try {
            // The card of Bots that share no model, once its conversation's list is read.
            await page
              .locator('[data-part="apart"] [data-no-models]')
              .waitFor({ timeout: 15_000 })
              .catch(() => undefined);
            await styled(page);
            await shot("");
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            const cards = await read(page);
            expect(Object.keys(cards).sort()).toEqual([
              "apart",
              "offer",
              "own",
              "refused",
              "running",
            ]);
            for (const card of Object.values(cards))
              expect(card.inside).toBe(true);

            // Bots that share no model: no model to press, and the card says so, never an empty box.
            expect(cards.apart).toMatchObject({
              state: "done",
              rows: 0,
              noModels: true,
            });
            expect(cards.offer?.noModels).toBe(false);

            expect(cards.running).toMatchObject({
              state: "running",
              title: "Model for this conversation",
            });
            expect(cards.own).toMatchObject({
              state: "done",
              title: "Research Desk picks its own model",
              caption:
                "OpenBot doesn't run this Bot, so there's no model to pick here.",
              selected: [],
            });
            expect(cards.refused?.state).toBe("refused");
            expect(cards.refused?.text).toContain(
              "isn't one of your conversations",
            );

            // The picker: on the default, the model the Bot named marked, nothing saved yet.
            expect(cards.offer).toMatchObject({
              state: "done",
              title: "Model for this conversation",
              caption: "Your next message uses GPT-6.1 Terra · Medium.",
              selected: ["GPT-6.1 Terra"],
              suggested: ["GPT-6.1 Sol"],
              efforts: ["low", "medium", "high", "xhigh"],
              effort: "medium",
            });
            expect(cards.offer?.text).toContain("Default");
            expect(server.puts).toEqual([]);
            expect(await composerSays(page)).toContain("GPT-6.1 Terra");

            // The person presses Sol: the composer's save, and both show it.
            await page
              .locator('[data-part="offer"] [data-model-row="/gpt-6.1-sol"]')
              .click();
            await page
              .locator(
                '[data-part="offer"] [data-model-row="/gpt-6.1-sol"][data-selected]',
              )
              .waitFor({ timeout: 15_000 });
            await page
              .locator("[data-model-card]:not([data-busy])")
              .waitFor({ timeout: 15_000 });
            expect(server.puts).toEqual([
              { model: "gpt-6.1-sol", effort: null },
            ]);
            expect((await read(page)).offer).toMatchObject({
              caption: "Your next message uses GPT-6.1 Sol · Medium.",
              selected: ["GPT-6.1 Sol"],
            });
            expect(await composerSays(page)).toContain("GPT-6.1 Sol");

            // Then a thinking level, saved with it.
            await page
              .locator('[data-part="offer"] [data-effort-row="high"]')
              .click();
            await page
              .locator(
                '[data-part="offer"] [data-effort-row="high"][data-selected]',
              )
              .waitFor({ timeout: 15_000 });
            await page
              .locator("[data-model-card]:not([data-busy])")
              .waitFor({ timeout: 15_000 });
            expect(server.puts.at(-1)).toEqual({
              model: "gpt-6.1-sol",
              effort: "high",
            });
            await styled(page);
            await shot("-pressed");

            // The composer's own picker open, beside the card, for the eye.
            await page.locator('[data-slot="composer-model"]').click();
            await page
              .locator('[data-slot="combobox-item"]')
              .first()
              .waitFor({ timeout: 15_000 });
            await styled(page);
            await shot("-beside");
            await page.keyboard.press("Escape");

            // After a reload: read back from the server, as chosen.
            await load(page, true);
            expect((await read(page)).offer).toMatchObject({
              caption: "Your next message uses GPT-6.1 Sol · High.",
              selected: ["GPT-6.1 Sol"],
              effort: "high",
            });
            expect(server.puts).toHaveLength(2);
          } finally {
            await page.close();
          }
        }, 60_000);
});
