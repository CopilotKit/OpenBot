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
