import type { Page } from "playwright-core";

/**
 * Watches a page for a size watcher that resizes what it watches in the same frame, for the browser
 * tests: install it before the page loads, read it at the end, and expect it empty.
 *
 * A ResizeObserver is told about an element once a frame, after layout. If a callback then changes
 * the layout of something observed (writes a height that the watched box follows, say), the browser
 * lays out again and tells that observer about the same element a second time in the same frame. That
 * is the pattern behind "ResizeObserver loop completed with undelivered notifications": past a depth
 * the browser gives up and raises it as a page error. Whether it gets that far depends on timing (in
 * WebKit it came in three of four runs of the same test, and only with screenshots on), so waiting for
 * the error alone lets the defect pass by luck. The second notice in one frame comes every time, so
 * this records that instead, and names the element.
 *
 * FOUND: Base UI's toast sets the toast's height from its content's size, and the app's toast content
 * filled the toast's height (`h-full`), so it resized again in the same frame (toast.tsx says more).
 */
export async function watchResizeLoops(
  page: Page,
): Promise<() => Promise<string[]>> {
  await page.addInitScript(installResizeLoopWatch);
  return () =>
    page.evaluate(
      () =>
        (window as unknown as { __resizeLoops?: string[] }).__resizeLoops ?? [],
    );
}

/** Runs in the page, before its own scripts: wraps ResizeObserver to note each repeat in one frame. */
function installResizeLoopWatch() {
  const kept = window as unknown as { __resizeLoops?: string[] };
  kept.__resizeLoops = [];
  let frame = 0;
  const tick = () => {
    frame += 1;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const name = (element: Element) => {
    const slot = element.getAttribute("data-slot");
    const classes = [...element.classList].slice(0, 3).join(".");
    return `${element.localName}${slot ? `[data-slot=${slot}]` : ""}${classes ? `.${classes}` : ""}`;
  };
  const Native = window.ResizeObserver;
  window.ResizeObserver = class extends Native {
    constructor(callback: ResizeObserverCallback) {
      /** The frame this observer was last told about each element in. */
      const told = new WeakMap<Element, number>();
      super((entries, observer) => {
        for (const { target } of entries) {
          if (told.get(target) === frame)
            kept.__resizeLoops?.push(
              `${name(target)} was resized again in the frame its size watcher ran`,
            );
          told.set(target, frame);
        }
        callback(entries, observer);
      });
    }
  };
}
