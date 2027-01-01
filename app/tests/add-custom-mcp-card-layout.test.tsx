import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { setDefaultTimeout, test } from "./renderer-crash";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * `add_custom_mcp`'s cards in a real browser, as a conversation draws them: the approval card
 * waiting on the person, then running, added with Connect left (a server that signs each person in),
 * added and ready, already here, and refused. The approval names the server and its address; an
 * added card shows the server and the app's live state on the Bot with its one press; a refusal says
 * why and opens the form it names. In the app's stylesheet, light and dark, at a laptop's width and
 * a phone's: nothing scrolls sideways, every card is whole inside the window, and a long address is
 * cut inside its card rather than running past it.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/add-custom-mcp-card-layout.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as add-custom-mcp-<engine>-<theme>-<width>.png.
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
    // A Bot's Setup page draws the marks of what runs it, which Vite loads by glob.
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
  script = await bundle("add-custom-mcp-card-layout.fixture.tsx");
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

async function open(
  engine: string,
  theme: "light" | "dark",
  window: { width: number; height: number },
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
    const path = new URL(route.request().url()).pathname;
    if (path === "/cards.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    const font = join(inter, path.split("/").pop() ?? "");
    if (path.startsWith("/files/") && existsSync(font))
      return route.fulfill({ path: font });
    if (path.startsWith("/api/")) return route.fulfill({ status: 404 });
    return route.fulfill({
      contentType: "text/html",
      body: `<!doctype html><html lang="en" class="${theme}" style="color-scheme: ${theme}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"></head><body><div id="root"></div><script type="module" src="/cards.js"></script></body></html>`,
    });
  });
  await page.goto(`${ORIGIN}/`);
  // The approval card, and each added card's live state, once its read has answered.
  await page
    .locator('[data-part="approval-add"] [data-slot="decision-card"]')
    .waitFor({ timeout: 15_000 });
  for (const part of ["sign-in", "ready", "already"])
    await page
      .locator(`[data-part="${part}"] [data-app-access][data-state]`)
      .waitFor({ timeout: 15_000 });
  await page
    .getByRole("button", { name: "Connect Sandbar" })
    .waitFor({ timeout: 15_000 });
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
  return page;
}

type Drawn = {
  state: string;
  title: string;
  badge: string;
  text: string;
  app: string;
  address: string;
  live: string | null;
  buttons: string[];
  link: { text: string; href: string } | null;
  inside: boolean;
  addressInside: boolean;
};

function read(page: Page): Promise<Record<string, Drawn>> {
  return page.evaluate(() => {
    const words = (node: Element | null | undefined) =>
      (node?.textContent ?? "").replace(/\s+/g, " ").trim();
    const out: Record<string, Drawn> = {};
    for (const part of document.querySelectorAll("[data-part]")) {
      const card =
        part.querySelector("[data-settings-card]") ??
        part.querySelector('[data-slot="decision-card"]');
      if (!card) continue;
      const box = card.getBoundingClientRect();
      const link = card.querySelector("a[data-screen-link]");
      const address = card.querySelector("[data-address]");
      const inner = address?.getBoundingClientRect();
      out[part.getAttribute("data-part") ?? ""] = {
        state: card.getAttribute("data-state") ?? "",
        title: words(card.querySelector("figcaption p")),
        // The state beside the title, by its own mark: the Bot's mark is a span in the caption too.
        badge: words(card.querySelector("figcaption [data-badge]")),
        text: words(card),
        app: card.querySelector("[data-app]")?.getAttribute("data-app") ?? "",
        address: words(address),
        live:
          card.querySelector("[data-app-access]")?.getAttribute("data-state") ??
          null,
        buttons: [...card.querySelectorAll("button")].map(words),
        link: link
          ? { text: words(link), href: link.getAttribute("href") ?? "" }
          : null,
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
        addressInside: inner
          ? inner.right <= box.right + 0.5 && inner.left >= box.left
          : true,
      };
    }
    return out;
  }) as Promise<Record<string, Drawn>>;
}

describe.skipIf(!asked)("add_custom_mcp's cards", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`approval, running, added, ready, already here and refused, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `add-custom-mcp-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            const sideways = await page.evaluate(
              () => document.documentElement.scrollWidth > innerWidth,
            );
            expect(sideways).toBe(false);
            const cards = await read(page);
            expect(Object.keys(cards).sort()).toEqual([
              "already",
              "approval-add",
              "ready",
              "refused",
              "running",
              "sign-in",
            ]);
            for (const card of Object.values(cards)) {
              expect(card.inside).toBe(true);
              expect(card.addressInside).toBe(true);
            }

            const approval = cards["approval-add"];
            expect(approval?.title).toBe("Add Sandbar as a connector");
            expect(approval?.app).toBe("Sandbar");
            expect(approval?.address).toBe("https://api.sandbar.com/mcp");
            expect(approval?.text).toContain("Can't use it");
            expect(approval?.text).toContain(
              "Everyone in your organization can connect it.",
            );

            expect(cards.running).toMatchObject({
              state: "running",
              title: "Add custom MCP connector",
              badge: "Adding",
              app: "Sandbar",
              live: null,
            });
            expect(cards["sign-in"]).toMatchObject({
              state: "done",
              badge: "Added",
              app: "Sandbar",
              address: "https://api.sandbar.com/mcp",
              live: "not_connected",
              link: {
                text: "Open in Connectors",
                href: "/connections/sandbar",
              },
            });
            // Its one press, named "Connect Sandbar" to a screen reader.
            expect(cards["sign-in"]?.buttons).toEqual(["Connect"]);
            expect(cards.ready).toMatchObject({
              state: "done",
              badge: "Added",
              live: "ready",
              buttons: [],
            });
            expect(cards.ready?.text).toContain("Ready to use.");
            expect(cards.already?.text).toContain("Deepwiki was already here.");
            expect(cards.refused).toMatchObject({
              state: "refused",
              badge: "Not added",
              live: null,
              // A member refused where apps are locked down: nothing offered he can't use.
              link: null,
            });
            expect(cards.refused?.text).toContain("Priya Raman");
          } finally {
            await page.close();
          }
        });
});
