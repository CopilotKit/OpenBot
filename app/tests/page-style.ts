import type { Page } from "playwright-core";

/*
 * A TEST'S STYLESHEET GOES ON THE PAGE WITHOUT A HANDLE TO IT.
 *
 * `page.addStyleTag` hands back a handle to the `<style>` element it adds, and Playwright then sends
 * that handle's description (`previewUpdated`) a moment later, on its own. With a file's tests side
 * by side (`describe.concurrent`), Playwright's client now and then received that update for an
 * element it held no record of, and threw "Cannot find object to \"previewUpdated\"" outside any
 * test, which fails the whole run although every test passed (11 December: runs 48866454335,
 * 48871449200 and 48875327173, in free-runs-heads-up-layout and plan-notices-layout). No test reads
 * the handle, so none is made: the element is added in the page, and nothing comes back.
 */
export async function addStyle(page: Page, css: string): Promise<void> {
  await page.evaluate((content) => {
    const style = document.createElement("style");
    style.textContent = content;
    document.head.appendChild(style);
  }, css);
}
