import { presses } from "./browser-bundle-shared";

/**
 * What browser-bundle.fixture.ts loads only when asked, with `import()`, as the app loads Mermaid or
 * PDF.js: in a chunk of its own once split. Its words are long enough to find in a bundle.
 */
export const LAZY_WORDS =
  "Drawn by the chunk the page loaded only when it was asked for";

export function drawLazy(into: HTMLElement) {
  into.textContent = `${LAZY_WORDS} (presses: ${presses.count})`;
}

/**
 * A worker beside the code, found from its own script's address, as the app finds PDF.js's worker
 * (pdf-pages.tsx): the test answers it on the page's origin, and writes what it says into `into`.
 */
export function startWorker(into: HTMLElement) {
  try {
    const worker = new Worker(
      new URL("./browser-bundle-worker.js", import.meta.url),
      { type: "module" },
    );
    worker.addEventListener("message", (event) => {
      into.textContent = String(event.data);
    });
  } catch (error) {
    into.textContent = `the worker did not start: ${String(error)}`;
  }
}
