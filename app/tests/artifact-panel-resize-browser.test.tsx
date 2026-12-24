import { describe, expect } from "bun:test";
import type { Locator, Page } from "playwright-core";
import { PAGE_ID } from "./artifacts-api";
import {
  conversation,
  inViewer,
  open,
  restyle,
  shoot,
  shots,
  THEMES,
  WIDE,
  withArtifactsBrowser,
} from "./artifacts-screens.harness";
import { ownBrowsersAsked } from "./browser-engines";
import { test } from "./renderer-crash";
import { steadyBox } from "../../tests/support/steady-box";

/**
 * An artifact open beside a conversation, in the same right-hand pane as the canvas, is resized by dragging the line
 * between them: the real conversation screen and the real artifact viewer, holding a page artifact in its sandboxed
 * frame, so the drag passes over a frame of another origin.
 *
 *   OPENBOT_APP_BROWSER=1 bun test app/tests/artifact-panel-resize-browser.test.tsx
 *
 * With OPENBOT_APP_SHOTS=<dir> it saves the pane before and after a drag, 1440 and 1024 wide, light and dark. The
 * same pane in WebKit, dragged over a frame, is detail-pane-resize-browser.test.tsx.
 */
// Opens its own browser, so it runs where Chromium is selected (browser-engines.ts).
const asked = ownBrowsersAsked();
withArtifactsBrowser(asked);

const LAPTOP = { width: 1024, height: 768 };
const ARTIFACT_PANE = 560;

const line = (page: Page) =>
  page.getByRole("separator", { name: "Resize the panel" });

function sides(page: Page) {
  return page.evaluate(() => {
    const width = (selector: string) =>
      Math.round(
        document.querySelector(selector)?.getBoundingClientRect().width ?? 0,
      );
    return {
      conversation: width('[data-slot="conversation-header"]'),
      pane: width('[data-slot="detail-pane"]'),
      frame: width("[data-slot=artifact-page-frame]"),
    };
  });
}

/** Drags the line by `by` pixels from its middle (to the left is negative, and widens the pane), over the frame. */
async function dragBy(page: Page, handle: Locator, by: number) {
  const box = await steadyBox(handle);
  if (!box) throw new Error("no line to drag");
  const from = { x: box.x + box.width / 2, y: box.y + box.height / 2 };
  await page.mouse.move(from.x, from.y);
  await page.mouse.down();
  await page.mouse.move(from.x + by, from.y, { steps: 8 });
  await page.mouse.up();
  await restyle(page);
}

const framed = (page: Page) =>
  inViewer(page).locator("[data-slot=artifact-page-frame]").waitFor();

describe.skipIf(!asked)("an artifact beside the conversation", () => {
  test("its pane is dragged wider over the page's frame, the frame reflows with it, and the width is kept across a reload", async () => {
    const { page } = await open({
      entry: "conversation",
      path: conversation(`?artifact=${PAGE_ID}`),
      theme: "light",
      window: WIDE,
      ready: framed,
    });
    try {
      const before = await sides(page);
      expect(before.pane).toBe(ARTIFACT_PANE);
      // The page's frame sits inside the pane, under the line's drag.
      expect(before.frame).toBeGreaterThan(0);

      // Within the room the app's sidebar leaves: the conversation still has more than its floor.
      await dragBy(page, line(page), -80);
      const after = await sides(page);
      expect(after.pane).toBe(ARTIFACT_PANE + 80);
      expect(after.conversation).toBe(before.conversation - 80);
      expect(after.frame).toBe(before.frame + 80);

      // As far as it goes: the conversation keeps its 400px beside the sidebar.
      await dragBy(page, line(page), -WIDE.width);
      const widest = await sides(page);
      expect(widest.conversation).toBe(400);
      expect(widest.pane).toBeGreaterThan(after.pane);

      await page.reload();
      await framed(page);
      await restyle(page);
      expect((await sides(page)).pane).toBe(widest.pane);
    } finally {
      await page.close();
    }
  }, 60_000);

  test.skipIf(!shots)(
    "screenshots: the artifact pane before and after its line is dragged, 1440 and 1024 wide, light and dark",
    async () => {
      for (const theme of THEMES)
        for (const window of [WIDE, LAPTOP]) {
          const { page } = await open({
            entry: "conversation",
            path: conversation(`?artifact=${PAGE_ID}`),
            theme,
            window,
            ready: framed,
          });
          try {
            const name = `artifact-pane-resize-${theme}-${window.width}`;
            await shoot(page, `${name}-before`);
            // Too little room beside the conversation: a sheet over it, as before, with no line.
            if ((await line(page).count()) === 0) continue;
            await dragBy(page, line(page), window.width === 1024 ? -100 : -300);
            await page.mouse.move(10, 400);
            await shoot(page, `${name}-after`);
          } finally {
            await page.close();
          }
        }
    },
    180_000,
  );
});
