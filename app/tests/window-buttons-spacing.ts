import { join } from "node:path";
import type { Page } from "playwright-core";
import { browserBuild } from "./browser-bundle";

/**
 * How the page sits around the Mac window's close, minimise and zoom buttons, by the desktop
 * workbench's Spacing check (desktop/workbench/spacing.ts), on the page as a real browser drew it:
 *
 * - clearance: nothing of the page, and no edge or rounded corner of a card, within 8px of them;
 * - fit and column: the column they sit over (the app's strip) holds them with room on each side,
 *   and in a rail of icons they sit over its middle, over the orb;
 * - row: what is beside them is on their row, and no card's corner starts beside them, above their
 *   middle.
 *
 * Each issue is "<rule>: <sentence>"; none means the corner is right. Covering content alone missed
 * a card's edge: on 1.2.21 the panel's card started 72px in, under the zoom button, and nothing
 * under the buttons was a control or words.
 */
let bundled: Promise<string> | undefined;

function bundle(): Promise<string> {
  bundled ??= (async () => {
    const built = await browserBuild({
      entrypoints: [join(import.meta.dir, "window-buttons-spacing.page.ts")],
      target: "browser",
    });
    if (!built.success) throw new AggregateError(built.logs, "bundle failed");
    const script = built.outputs.find(
      (output) => output.kind === "entry-point",
    );
    if (!script) throw new Error("bundle has no entry point");
    return script.text();
  })();
  return bundled;
}

export async function windowButtonsSpacing(page: Page): Promise<string[]> {
  await page.addScriptTag({ content: await bundle(), type: "module" });
  await page.waitForFunction(() => "windowButtonsSpacing" in window);
  return page.evaluate(() => window.windowButtonsSpacing());
}
