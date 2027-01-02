import { afterAll, beforeAll, describe } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { Browser, Locator, Page } from "playwright-core";
import { expectSettled } from "../../tests/support/settled-read";
import { browserBuild } from "./browser-bundle";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { still } from "./page-still";
import { stylesheet as appStylesheet } from "./page-style";
import { test } from "./renderer-crash";

/**
 * AN APPROVAL CARD FOR AN ACTION ON SOMETHING NAMED BY ITS ID SAYS WHAT IT IS, IN A REAL BROWSER, AT
 * A PHONE'S WIDTH AND A DESKTOP'S, IN LIGHT AND IN DARK.
 *
 * Found on staging (12 Dec 2026): a "Send draft on Gmail" card showed only the draft's id. The
 * conversation is approval-item-details.fixture.tsx, bundled with the app's own stylesheet: the Bot
 * sends a Gmail draft and deletes a Drive file, each by its id, and each waits on its card where the
 * transcript draws it.
 *
 * - The draft's card says who it goes to and its subject, before the draft's id, with a preview.
 * - The file's card names the file before its id.
 * - Neither is wider than the conversation's column.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/approval-item-details-browser.test.ts
 *
 * Chromium by default. OPENBOT_APP_ENGINES=chromium,webkit adds WebKit, the engine Safari and
 * OpenBot Desktop draw with on a Mac. With OPENBOT_APP_SHOTS=<dir> each case is saved as
 * approval-item-details-<engine>-<theme>-<width>.png, and the cards as a server that describes
 * nothing draws them as ...-before.png.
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
const ORIGIN = "http://openbot.test";
// Tall enough that both cards are in view at once, so each is shot whole.
const SIZES = [
  { width: 1440, height: 1600 },
  { width: 390, height: 2000 },
] as const;
const DRAFT_ID = "r-3635166802825465024";

/** The fixture bundled for the browser. `@/lib/marks` is Vite's `import.meta.glob`, so no marks. */
async function bundle(): Promise<string> {
  const built = await browserBuild({
    entrypoints: [join(import.meta.dir, "approval-item-details.fixture.tsx")],
    target: "browser",
    define: { "process.env.NODE_ENV": JSON.stringify("production") },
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

const browsers = new Map<string, Browser>();
let script = "";
let css = "";

/** The fixture's two conversations: a Gmail draft and a Drive file, or a Slack post and an edit. */
type Conversation = "mail" | "slack";
const SET_CARDS: Record<Conversation, [string, string]> = {
  mail: ["draft", "file"],
  slack: ["post", "edit"],
};

/** The conversation, styled from the first frame, once both cards are drawn. */
async function open(
  browser: Browser,
  theme: "light" | "dark",
  size: { width: number; height: number },
  set: Conversation,
  described = true,
): Promise<Page> {
  const page = await browser.newPage({
    viewport: size,
    reducedMotion: "reduce",
  });
  page.on("pageerror", (error) => console.error(error));
  await page.route(`${ORIGIN}/**`, (route) => {
    const path = new URL(route.request().url()).pathname;
    if (path === "/")
      return route.fulfill({
        contentType: "text/html",
        body: `<!doctype html><html lang="en"><head><meta charset="utf-8"><style>${css}</style></head><body><div id="root"></div><script type="module" src="/transcript.js"></script></body></html>`,
      });
    if (path === "/transcript.js")
      return route.fulfill({ contentType: "text/javascript", body: script });
    return route.fulfill({ status: 404, body: "{}" });
  });
  await page.goto(
    `${ORIGIN}/?theme=${theme}&set=${set}${described ? "" : "&item=0"}`,
  );
  try {
    await cards(page).nth(1).waitFor();
  } catch (error) {
    // What the page drew instead, so a failure says why.
    throw new Error(
      `The cards weren't drawn. The page reads: ${(await page.locator("body").innerText()).slice(0, 2000)}`,
      { cause: error },
    );
  }
  await still(page);
  return page;
}

const cards = (page: Page) =>
  page.getByRole("region", { name: "Waiting for your approval" });

beforeAll(async () => {
  if (!asked) return;
  script = await bundle();
  const playwright = await import("playwright-core");
  for (const engine of engines)
    browsers.set(
      engine,
      engine === "webkit"
        ? await playwright.webkit.launch()
        : // The CI job installs full Chromium without the headless shell.
          await playwright.chromium.launch({ channel: "chromium" }),
    );
  // The app's whole stylesheet, so every card is styled from its first frame.
  css = await appStylesheet();
}, 120_000);

afterAll(async () => {
  for (const browser of browsers.values()) await browser.close();
}, BROWSER_TEARDOWN_MS);

/** Whether an element's box keeps inside the window, and the page never scrolls sideways. */
async function fits(element: Locator) {
  return element.evaluate((node) => {
    const box = node.getBoundingClientRect();
    return (
      box.left >= -0.5 &&
      box.right <= window.innerWidth + 0.5 &&
      document.documentElement.scrollWidth <= window.innerWidth
    );
  });
}

/** Each card on its own, as the conversation draws it. */
async function shoot(page: Page, set: Conversation, name: string) {
  if (!shots) return;
  mkdirSync(shots, { recursive: true });
  for (const [index, card] of SET_CARDS[set].entries())
    await cards(page)
      .nth(index)
      .screenshot({ path: join(shots, `${name}-${card}.png`) });
}

const definitions = (card: Locator) =>
  card.getByRole("definition").allTextContents();

describe.skipIf(!asked)(
  "an approval card for an action on something named by its id",
  () => {
    for (const engine of engines)
      for (const theme of ["light", "dark"] as const)
        for (const size of SIZES)
          test(`${engine}, ${theme}, ${size.width}px: says what the id names, before the id`, async () => {
            const browser = browsers.get(engine);
            if (!browser) throw new Error(`no ${engine}`);
            const name = `approval-item-details-${engine}-${theme}-${size.width}`;
            for (const set of ["mail", "slack"] as const) {
              const before = await open(browser, theme, size, set, false);
              try {
                await shoot(before, set, `${name}-before`);
              } finally {
                await before.close();
              }
            }
            const page = await open(browser, theme, size, "mail");
            const slack = await open(browser, theme, size, "slack");
            try {
              await shoot(page, "mail", name);
              await shoot(slack, "slack", name);
              const [draft, file] = [cards(page).nth(0), cards(page).nth(1)];
              await expectSettled(() => definitions(draft)).toEqual([
                "sam.okafor@acme.example",
                "Q4 numbers",
                DRAFT_ID,
              ]);
              await expectSettled(() =>
                draft.getByRole("blockquote").textContent(),
              ).toContain("revenue for Q4");
              await expectSettled(
                async () => (await definitions(file))[0],
              ).toBe("Q4 board deck (old).pdf");
              // Slack's post names the channel, and its edit the message it changes, never their ids.
              const [post, edit] = [cards(slack).nth(0), cards(slack).nth(1)];
              await expectSettled(() => definitions(post)).toContain(
                "#bot-parity-testing",
              );
              await expectSettled(() => definitions(edit)).toEqual([
                "Pipeline update – week 50 (EB)",
              ]);
              await expectSettled(async () =>
                [await post.textContent(), await edit.textContent()].join(" "),
              ).not.toMatch(/C0CPQKJ2HTN|1797096216|markdown text:/);
              for (const card of [draft, file, post, edit])
                await expectSettled(() => fits(card)).toBe(true);
            } finally {
              await page.close();
              await slack.close();
            }
          }, 60_000);
  },
);
