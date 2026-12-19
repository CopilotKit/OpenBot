/**
 * PDF.js's worker, which reads a PDF off the page's thread (`pdf-pages.tsx`). Started as
 * `new Worker(new URL("./pdf-worker.ts", import.meta.url))`, so the app's bundler builds it beside the
 * app, with nothing to copy by hand. Its legacy build, as the page's is, for Safari 16, after what
 * that build calls and Safari 16 lacks (`pdf-shims.ts`).
 */
import "./pdf-shims";
import "pdfjs-dist/legacy/build/pdf.worker.mjs";
