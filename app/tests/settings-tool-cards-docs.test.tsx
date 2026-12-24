import { afterAll, beforeAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser, BrowserType, Page } from "playwright-core";
import { compile } from "tailwindcss";
import { expectSettled } from "../../tests/support/settled-read";
import { docsAnswerOf } from "@/components/settings-tools/search-openbot-docs-card";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { test } from "./renderer-crash";
import { screenLinkLooks } from "./screen-link-style";
import ANSWERS from "./settings-tool-cards-docs.answers.json";
import { browserBuild } from "./browser-bundle";

/**
 * The card `search_openbot_docs` draws in a conversation, in a real browser: the passages OpenBot's
 * docs answered a question with, a section read whole, nothing found, still running, refused and
 * failed, from the result as the server writes it (the server's real answers, in
 * settings-tool-cards-docs.answers.json).
 *
 * Each passage says where it is in the docs, has its heading, a few lines of its words with Show all,
 * and Read more, which opens that heading on the page in a new tab. In the app's stylesheet, light and
 * dark, at a laptop's width and a phone's: nothing scrolls sideways, every passage is whole inside its
 * card, and Read more is drawn as every settings card's link is, with the arrow of a link out.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/settings-tool-cards-docs.test.tsx
 *
 * Chromium by default, as CI has it. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit. With
 * OPENBOT_APP_SHOTS=<dir> each is saved as settings-docs-cards-<engine>-<theme>-<width>.png.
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

describe("the answer the card reads", () => {
  test("passages, a section and nothing, as the server writes them", () => {
    const found = docsAnswerOf(ANSWERS.search);
    expect(found.results.map((one) => one.id)).toEqual(
      ANSWERS.search.results.map((one) => one.id),
    );
    expect(found.section).toBeNull();
    const section = docsAnswerOf(ANSWERS.section);
    expect(section.results).toEqual([]);
    expect(section.section).toMatchObject({
      id: "docs/approvals.md#what-an-admin-can-close",
      headings: ["What an admin can close"],
      part: 1,
      parts: 1,
    });
    expect(docsAnswerOf(ANSWERS.none)).toEqual({ results: [], section: null });
  });

  test("only a web address is a link", () => {
    const [first] = docsAnswerOf({
      results: [
        {
          id: "docs/a.md",
          document: "A",
          headings: [],
          passage: "Words.",
          link: "javascript:alert(1)",
        },
      ],
    }).results;
    expect(first?.link).toBe("");
  });
});

async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [
      join(import.meta.dir, "settings-tool-cards-docs.fixture.tsx"),
    ],
    target: "browser",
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
  const dir = packageDir(name ?? id);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const subpath = `.${id.slice((name ?? id).length)}`;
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
  await page
    .locator('[data-part="docs-found"] [data-doc]')
    .first()
    .waitFor({ timeout: 15_000 });
  const classes = await page.evaluate(() =>
    [...document.querySelectorAll("[class]")].flatMap((element) => [
      ...element.classList,
    ]),
  );
  await page.addStyleTag({ content: await stylesheet([...new Set(classes)]) });
  await page.evaluate(() => document.fonts.ready);
  return page;
}

type Drawn = {
  state: string;
  title: string;
  caption: string;
  text: string;
  docs: {
    id: string;
    place: string;
    heading: string;
    showAll: boolean;
    readMore: { href: string; target: string; label: string } | null;
    inside: boolean;
  }[];
  inside: boolean;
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
      const header = card.querySelectorAll("figcaption p");
      out[part.getAttribute("data-part") ?? ""] = {
        state: card.getAttribute("data-state") ?? "",
        title: words(header[0]),
        caption: words(header[1]),
        text: words(card),
        docs: [...card.querySelectorAll("[data-doc]")].map((entry) => {
          const link = entry.querySelector("a[data-read-more]");
          const rect = entry.getBoundingClientRect();
          return {
            id: entry.getAttribute("data-doc") ?? "",
            place: words(entry.querySelector("[data-place]")),
            heading: words(entry.querySelector("h3")),
            showAll: [...entry.querySelectorAll("button")].some(
              (button) => words(button) === "Show all",
            ),
            readMore: link
              ? {
                  href: link.getAttribute("href") ?? "",
                  target: link.getAttribute("target") ?? "",
                  label: link.getAttribute("aria-label") ?? "",
                }
              : null,
            inside:
              rect.left >= box.left - 0.5 &&
              rect.right <= box.right + 0.5 &&
              [...entry.querySelectorAll("[data-passage] *")].every((child) => {
                const passage = entry
                  .querySelector("[data-passage]")
                  ?.getBoundingClientRect();
                // Every word stays inside the passage's own width, a long name in code
                // included. Only a table or a code block scrolls sideways inside its own box.
                // A cut passage's words run on below its fold, hidden: only its sides count.
                return (
                  !passage ||
                  child.getClientRects().length === 0 ||
                  [...child.getClientRects()].every(
                    (inner) =>
                      inner.width === 0 ||
                      (inner.left >= passage.left - 0.5 &&
                        inner.right <= passage.right + 0.5),
                  ) ||
                  child.closest(
                    "pre, table, [data-streamdown=table-wrapper], [data-streamdown=code-block]",
                  ) !== null
                );
              }),
          };
        }),
        inside: box.left >= 0 && box.right <= innerWidth + 0.5,
      };
    }
    return out;
  }) as Promise<Record<string, Drawn>>;
}

describe.skipIf(!asked)("the docs card", () => {
  for (const engine of engines)
    for (const theme of ["light", "dark"] as const)
      for (const window of [
        { width: 1440, height: 900 },
        { width: 390, height: 844 },
      ])
        test(`shows what the docs say, in ${engine}, ${theme}, ${window.width}px`, async () => {
          const page = await open(engine, theme, window);
          try {
            if (shots) {
              mkdirSync(shots, { recursive: true });
              await page.screenshot({
                path: join(
                  shots,
                  `settings-docs-cards-${engine}-${theme}-${window.width}.png`,
                ),
                fullPage: true,
              });
            }
            expect(
              await page.evaluate(
                () => document.documentElement.scrollWidth > innerWidth,
              ),
            ).toBe(false);
            // A long passage is measured and cut a frame after the stylesheet lands: the cards are
            // read once that has happened, not before.
            await expectSettled(async () =>
              (await read(page))["docs-found"]?.docs.some((doc) => doc.showAll),
            ).toBe(true);
            const cards = await read(page);
            for (const card of Object.values(cards)) {
              expect(card.inside).toBe(true);
              for (const doc of card.docs) expect(doc.inside).toBe(true);
            }

            const found = cards["docs-found"];
            // Titled with what was done, the question under it: never as if the docs answered it.
            expect(found).toMatchObject({
              state: "done",
              title: "Searched OpenBot's docs",
              caption:
                "For “What's the difference between a routine and a goal”",
            });
            expect(found?.docs.map((doc) => doc.id)).toEqual(
              ANSWERS.search.results.map((one) => one.id),
            );
            // Where it is, its own heading, and Read more to that heading on the page, in a new tab.
            expect(found?.docs[0]).toMatchObject({
              place: "Routines › Creating one",
              heading: "The box",
              readMore: {
                href: ANSWERS.search.results[0]?.link,
                target: "_blank",
                label: "Read more about The box in OpenBot's docs",
              },
            });
            expect(found?.docs[1]).toMatchObject({
              place: "Routines",
              heading: "One list",
            });
            // A long passage is cut to a few lines, with Show all; Markdown is drawn, never shown.
            expect(found?.docs.some((doc) => doc.showAll)).toBe(true);
            expect(found?.text).not.toContain("**");
            expect(found?.text).not.toContain("| --- |");

            const section = cards["docs-section"];
            expect(section).toMatchObject({
              state: "done",
              title: "What an admin can close",
              caption: "From OpenBot's docs.",
            });
            // A section read whole is not cut.
            expect(section?.docs).toHaveLength(1);
            expect(section?.docs[0]?.showAll).toBe(false);
            expect(section?.text).toContain("Members do it themselves");

            const none = cards["docs-none"];
            expect(none).toMatchObject({
              state: "done",
              title: "Searched OpenBot's docs",
              caption: "Nothing found.",
              docs: [],
            });
            expect(none?.text).toContain(
              "Nothing in OpenBot's docs matches this.",
            );

            expect(cards["docs-running"]).toMatchObject({
              state: "running",
              title: "Searching OpenBot's docs",
              caption: "Reading…",
              docs: [],
            });
            expect(cards["docs-refused"]).toMatchObject({
              state: "refused",
              caption: "Not read",
              docs: [],
            });
            expect(cards["docs-refused"]?.text).not.toContain("Refused.");
            expect(cards["docs-failed"]).toMatchObject({
              state: "failed",
              caption: "Couldn't be read",
              docs: [],
            });

            // how_do_i's links name each screen in sentence case: "Open a Bot's page", never
            // "Open A Bot's page" (found in the end-to-end check, 7 Dec 2026).
            const links = await page
              .locator('[data-part="guide-done"] [data-screen-link]')
              .allTextContents();
            expect(links.map((link) => link.trim())).toEqual([
              "Open Scout's Routines",
              "Open a Bot's page",
            ]);

            // Read more is drawn as every settings card's link is: primary, medium, small, not
            // underlined until hovered. Its arrow is a link out of OpenBot's, not a screen's chevron.
            const looks = await page.evaluate(() => {
              const probe = document.createElement("span");
              probe.className = "text-primary";
              document.body.append(probe);
              const primary = getComputedStyle(probe).color;
              probe.remove();
              return [...document.querySelectorAll("a[data-read-more]")].map(
                (link) => {
                  const style = getComputedStyle(link);
                  return {
                    primary: style.color === primary,
                    weight: style.fontWeight,
                    size: style.fontSize,
                    underlined: style.textDecorationLine.includes("underline"),
                    arrow:
                      link
                        .querySelector("svg")
                        ?.classList.contains("icon-arrow-up-right") ?? false,
                  };
                },
              );
            });
            const [screenLink] = await screenLinkLooks(page);
            expect(looks.length).toBe(6);
            for (const look of looks)
              expect(look).toEqual({
                primary: true,
                weight: screenLink?.weight ?? "500",
                size: screenLink?.size ?? "",
                underlined: false,
                arrow: true,
              });
          } finally {
            await page.close();
          }
        }, 90_000);
});
