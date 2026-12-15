// The recording mark on a plain page, for recording-mark.browser.test.ts: content/indicator.ts as the content script
// draws it, reached from the page through `__showIndicator`.
import { showIndicator } from "../../src/content/indicator";

(globalThis as { __showIndicator?: typeof showIndicator }).__showIndicator =
  showIndicator;
