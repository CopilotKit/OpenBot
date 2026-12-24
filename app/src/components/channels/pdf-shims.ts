import { anySignal, deferred } from "@/lib/older-browsers";

/**
 * WHAT PDF.JS CALLS THAT SAFARI 16.0 DOESN'T HAVE, PUT IN PLACE BEFORE IT LOADS.
 *
 * The file viewer draws a PDF with PDF.js's legacy build (`pdf-pages.tsx`), made for older browsers.
 * It brings core-js for most of what it needs (`Promise.try`, `URL.parse`, `Uint8Array.fromBase64`),
 * but not `Promise.withResolvers` (Safari 17.4), which it calls the moment a PDF is opened, nor
 * `AbortSignal.any` (Safari 17.4). On a Mac whose Safari is older than 17.4, and in OpenBot Desktop
 * there, a PDF would not open. Found by file-viewer-browser.test.tsx, which opens a PDF with them
 * taken away. So each is put in place here, only where the browser lacks it, from the app's own
 * (`lib/older-browsers.ts`), in the page and in PDF.js's worker, before PDF.js is loaded.
 */
const promise = Promise as PromiseConstructor & {
  withResolvers?: unknown;
};
if (typeof promise.withResolvers !== "function")
  Object.defineProperty(Promise, "withResolvers", {
    configurable: true,
    writable: true,
    value: deferred,
  });

const signal = AbortSignal as typeof AbortSignal & { any?: unknown };
if (typeof signal.any !== "function")
  Object.defineProperty(AbortSignal, "any", {
    configurable: true,
    writable: true,
    value: anySignal,
  });
