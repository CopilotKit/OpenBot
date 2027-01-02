import { requireBrowserGuest } from "../../scripts/local-browser/policy";
/**
 * The recording mark (content/indicator.ts) in a real Chromium: how often it asks the browser what lies under it.
 *
 * It looked at the page every 2 s for as long as a tab was recorded, about 150 hit tests (elementsFromPoint) a look,
 * whatever the page did, and once more on every resize event. Now it looks when the page's size or DOM changes, in the
 * next frame and no more than once every LOOK_MS for DOM changes, and never while the page is hidden. Counted here on
 * Document.prototype.elementsFromPoint, the browser's own hit test, which the mark calls.
 *
 * Needs Playwright's Chromium, so it runs only when asked:
 *   OPENBOT_APP_BROWSER=1 bun test extension/tests/recording-mark.browser.test.ts
 */
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import path from "node:path";
import type { Browser, Page } from "playwright-core";
import { BROWSER_TEARDOWN_MS } from "../../app/tests/browser-teardown";
import { LOOK_MS } from "../src/content/indicator";

const asked = process.env.OPENBOT_APP_BROWSER === "1";
if (asked) requireBrowserGuest();

const PAGE = `<!doctype html>
<html><head><title>Inbox</title><style>body { margin: 0; font: 14px sans-serif; } main { padding: 80px 24px; }</style></head>
<body><main><h1>Inbox</h1><p>Nothing new.</p></main></body></html>`;

describe.skipIf(!asked)("the recording mark in a real page", () => {
  let browser: Browser | null = null;
  let bundle = "";

  beforeAll(async () => {
    const built = await Bun.build({
      entrypoints: [path.join(import.meta.dir, "support", "indicator-page.ts")],
      target: "browser",
      format: "iife",
      define: { "import.meta.env.RECORDER_VARIANT": JSON.stringify("release") },
    });
    expect(built.success).toBe(true);
    bundle = (await built.outputs[0]?.text()) ?? "";
    const { chromium } = await import("playwright-core");
    // The CI job installs full Chromium without the headless shell.
    browser = await chromium.launch({ channel: "chromium" });
  }, 60_000);

  afterAll(async () => {
    await browser?.close();
  }, BROWSER_TEARDOWN_MS);

  /** A page showing the mark, with the browser's hit tests counted from before it was drawn. */
  async function markedPage(): Promise<Page> {
    if (!browser) throw new Error("No browser");
    const page = await browser.newPage({
      viewport: { width: 1280, height: 800 },
    });
    await page.setContent(PAGE);
    await page.addScriptTag({ content: bundle });
    await page.evaluate(() => {
      const scope = window as unknown as Record<string, unknown>;
      const hitTest = Document.prototype.elementsFromPoint;
      scope.__hits = 0;
      Document.prototype.elementsFromPoint = function (x: number, y: number) {
        scope.__hits = (scope.__hits as number) + 1;
        return hitTest.call(this, x, y);
      };
      const show = scope.__showIndicator as (options: object) => object;
      scope.__mark = show({
        view: { site: "mail.example.test", excluded: false },
        choose: () => {},
        stop: () => {},
      });
    });
    return page;
  }
  const hits = (page: Page) =>
    page.evaluate(
      () => (window as unknown as Record<string, number>).__hits ?? 0,
    );
  const edge = (page: Page) =>
    page.evaluate(() => {
      const mark = (window as unknown as Record<string, { root: ShadowRoot }>)
        .__mark;
      return mark?.root.querySelector<HTMLElement>(".mark")?.dataset.edge;
    });

  test("a page that changes nothing has no hit test after the one that placed the mark", async () => {
    const page = await markedPage();
    const placed = await hits(page);
    // One look: four spots, a hit test every 24 px across the mark, at its top, middle and bottom.
    expect(placed).toBeGreaterThan(100);
    await page.waitForTimeout(3 * LOOK_MS + 500);
    expect(await hits(page)).toBe(placed);
    await page.close();
  }, 30_000);

  test("a banner the page draws under the mark moves it within LOOK_MS, with one look", async () => {
    const page = await markedPage();
    expect(await edge(page)).toBe("top");
    const placed = await hits(page);
    // A help bar across the top of the page, with a link and a close button where the mark hangs.
    await page.evaluate(() => {
      const bar = document.createElement("div");
      bar.style.cssText =
        "position: fixed; top: 0; left: 0; right: 0; height: 40px; display: flex; justify-content: space-around; align-items: center; background: #eee;";
      for (let n = 0; n < 12; n++) {
        const link = document.createElement("a");
        link.href = "#";
        link.textContent = `Help ${n}`;
        bar.append(link);
      }
      document.body.append(bar);
    });
    await page.waitForFunction(
      () =>
        (
          window as unknown as Record<string, { root: ShadowRoot }>
        ).__mark?.root.querySelector<HTMLElement>(".mark")?.dataset.edge ===
        "bottom",
      undefined,
      { timeout: LOOK_MS + 1_000 },
    );
    expect(await hits(page)).toBe(placed * 2);
    await page.close();
  }, 30_000);

  test("a page whose DOM changes ten times a second is looked at once every LOOK_MS at most", async () => {
    const page = await markedPage();
    const placed = await hits(page);
    await page.evaluate(() => {
      const list = document.createElement("ul");
      document.body.append(list);
      let tick = 0;
      setInterval(() => {
        tick += 1;
        list.append(document.createElement("li"));
        list.className = `tick-${tick}`;
      }, 100);
    });
    await page.waitForTimeout(5 * LOOK_MS);
    const looks = (await hits(page)) / placed - 1;
    expect(looks).toBeGreaterThanOrEqual(3);
    expect(looks).toBeLessThanOrEqual(6);
    await page.close();
  }, 30_000);

  test("a hidden page is not looked at while it changes, and once when it is shown", async () => {
    const page = await markedPage();
    const placed = await hits(page);
    await page.evaluate(() => {
      const scope = window as unknown as Record<string, unknown>;
      scope.__visibility = "hidden";
      Object.defineProperty(document, "visibilityState", {
        configurable: true,
        get: () => scope.__visibility,
      });
      document.dispatchEvent(new Event("visibilitychange"));
      let tick = 0;
      scope.__ticking = setInterval(() => {
        tick += 1;
        document.body.append(document.createElement("p"));
        document.body.className = `tick-${tick}`;
      }, 100);
    });
    await page.waitForTimeout(2 * LOOK_MS + 500);
    expect(await hits(page)).toBe(placed);
    await page.evaluate(() => {
      const scope = window as unknown as Record<string, unknown>;
      clearInterval(scope.__ticking as number);
      scope.__visibility = "visible";
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await page.waitForTimeout(500);
    expect(await hits(page)).toBe(placed * 2);
    await page.close();
  }, 30_000);
});
