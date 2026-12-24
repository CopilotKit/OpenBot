/// <reference types="vite/client" />

// Vite's own ambient types, which is where `import.meta.glob` is declared. Needed because the
// component gallery discovers its files rather than listing them (see lib/copilot/gallery-registry).

// PDF.js's worker ships no types. Loaded on the page's thread only where a worker can't start
// (components/channels/pdf-pages.tsx), which needs nothing of it but its handler.
declare module "pdfjs-dist/legacy/build/pdf.worker.mjs" {
  export const WorkerMessageHandler: unknown;
}
