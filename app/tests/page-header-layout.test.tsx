import { afterAll, describe, expect } from "bun:test";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import type { Browser } from "playwright-core";
import { renderToStaticMarkup } from "react-dom/server";
import { compile } from "tailwindcss";
import { PageAddButton } from "@/components/layout/page-shell";
import { PageHeader } from "@/components/layout/page-parts";
import { launchBrowserEngines, selectedEngines } from "./browser-engines";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { test } from "./renderer-crash";

/**
 * A page's title never breaks inside a word to make room for its button.
 *
 * Found looking at Admin's Connectors on a narrow window: beside "Add custom MCP connector" the title
 * read "Connector" over "s". The button goes under a title whose words don't fit beside it, on every
 * page (`PageHeader`), and stays beside one whose words do. A name with nowhere to break still breaks
 * at the edge, and nothing runs past it.
 *
 *   OPENBOT_APP_BROWSER=1 OPENBOT_APP_ENGINES=chromium,webkit bun test app/tests/page-header-layout.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it also saves each as page-header-<width>-<engine>.png.
 */
const asked = process.env.OPENBOT_APP_BROWSER === "1";
const shots = process.env.OPENBOT_APP_SHOTS;
const APP = join(import.meta.dir, "..");

const CASES = [
  { name: "one-word", title: "Connectors", button: "Add custom MCP connector" },
  { name: "short", title: "Bots", button: "New Bot" },
  {
    name: "many-words",
    title: "Everything the finance team keeps an eye on",
    button: "New Bot",
  },
  { name: "unbroken", title: "a".repeat(160), button: "New Bot" },
] as const;

/** Where the button sits, by case and width: under the title only where a word wouldn't fit beside it. */
const UNDER: Record<number, string[]> = {
  320: ["one-word", "unbroken"],
  1024: ["unbroken"],
};

function packageStylesheet(id: string): string {
  const name = id.startsWith("@")
    ? id.split("/").slice(0, 2).join("/")
    : (id.split("/")[0] ?? id);
  const dir = [
    join(APP, "node_modules", name),
    join(APP, "..", "node_modules", name),
  ].find(existsSync);
  if (!dir) throw new Error(`no package ${name}`);
  const pkg = JSON.parse(readFileSync(join(dir, "package.json"), "utf8"));
  const entry = pkg.exports?.[`.${id.slice(name.length)}`];
  return join(
    dir,
    typeof entry === "string"
      ? entry
      : (entry?.style ?? entry?.default ?? pkg.main ?? "index.css"),
  );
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

const markup = CASES.map(
  ({ name, title, button }) =>
    `<div data-case="${name}" class="p-4">${renderToStaticMarkup(
      <PageHeader
        action={
          <PageAddButton onClick={() => undefined}>{button}</PageAddButton>
        }
        title={title}
      />,
    )}</div>`,
).join("");

const engines = selectedEngines(process.env.OPENBOT_APP_ENGINES);
const opened: [string, Browser][] = [];
let css = "";
if (asked) {
  const { chromium, webkit } = await import("playwright-core");
  await launchBrowserEngines(
    { chromium, webkit },
    process.env.OPENBOT_APP_ENGINES,
    opened,
  );
  css = await stylesheet([
    ...new Set(
      [...markup.matchAll(/class="([^"]*)"/g)].flatMap((match) =>
        (match[1] ?? "").replaceAll("&amp;", "&").split(/\s+/),
      ),
    ),
  ]);
}

afterAll(async () => {
  for (const [, browser] of opened) await browser.close();
}, BROWSER_TEARDOWN_MS);

describe.skipIf(!asked)("a page's title beside its button", () => {
  for (const engine of engines)
    for (const width of [320, 1024])
      test(`${engine}, ${width}px: no word is split for the button`, async () => {
        const browser = opened.find(([name]) => name === engine)?.[1];
        if (!browser) throw new Error(`no ${engine}`);
        const page = await browser.newPage({
          viewport: { width, height: 800 },
        });
        try {
          await page.setContent(
            `<!doctype html><html lang="en"><head><style>${css}</style></head><body class="bg-background text-foreground">${markup}</body></html>`,
          );
          await still(page);
          const found = await page.evaluate(() =>
            [...document.querySelectorAll<HTMLElement>("[data-case]")].map(
              (box) => {
                const title = box.querySelector("h1") as HTMLElement;
                const button = box.querySelector("button") as HTMLElement;
                const words = title.firstChild as Text;
                // A word on two lines is drawn as two boxes.
                const split = [...words.data.matchAll(/\S+/g)].filter(
                  (word) => {
                    const range = document.createRange();
                    range.setStart(words, word.index);
                    range.setEnd(words, word.index + word[0].length);
                    return range.getClientRects().length > 1;
                  },
                ).length;
                return {
                  name: box.dataset.case ?? "",
                  split,
                  under:
                    button.getBoundingClientRect().top >=
                    title.getBoundingClientRect().bottom,
                  past: box.scrollWidth > box.clientWidth,
                };
              },
            ),
          );
          if (shots) {
            mkdirSync(shots, { recursive: true });
            await page.screenshot({
              path: join(shots, `page-header-${width}-${engine}.png`),
            });
          }
          expect(found).toEqual(
            CASES.map(({ name }) => ({
              name,
              // 160 letters with no space have to break at the edge, wherever they are.
              split: name === "unbroken" ? 1 : 0,
              under: (UNDER[width] ?? []).includes(name),
              past: false,
            })),
          );
        } finally {
          await page.close();
        }
      }, 60_000);
});
