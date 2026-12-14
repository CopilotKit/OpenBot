import type {
  PDFDocumentLoadingTask,
  PDFDocumentProxy,
  RenderTask,
} from "pdfjs-dist/legacy/build/pdf.mjs";
import { useEffect, useRef, useState } from "react";
import useMeasure from "react-use-measure";
import { MOST_PDF_PAGES } from "@/lib/channels/file-preview";
// Before PDF.js loads: what it calls that Safari 16 lacks.
import "./pdf-shims";

/**
 * A PDF's pages, drawn in the page by PDF.js (Mozilla's, which Firefox's own viewer is).
 *
 * WHY NOT THE BROWSER'S OWN VIEWER. On a computer the browser has one, but on an iPhone or iPad a PDF
 * in a frame shows its first page and nothing more (WebKit bug 253671), and opening the file itself
 * from the Home Screen app puts it over the app with no way back (WebKit bug 236943, the trap
 * `save-on-phone.ts` exists for). PDF.js draws every page the same way in every browser, and its
 * code is loaded only when somebody opens a PDF. Its legacy build, because the app runs in Safari 16
 * (`older-safari-build.test.ts`) and the modern one needs newer.
 *
 * Each page is drawn when it comes near the screen, at the width it is shown at and the screen's
 * sharpness (at most 2x, which a phone's 3x can't tell apart for a document), so a long report
 * doesn't draw forty pages to show one. Past {@link MOST_PDF_PAGES} pages the viewer says the rest is
 * in the download.
 */

type PdfJs = typeof import("pdfjs-dist/legacy/build/pdf.mjs");

/**
 * PDF.js, loaded once, reading in its own worker. Where a worker can't start (a page whose host
 * refuses one), it reads on the page's thread instead, as PDF.js does when it is handed its worker's
 * code (`globalThis.pdfjsWorker`): slower for a large file, but the file still shows.
 */
let loaded: Promise<PdfJs> | undefined;
function pdfjs(): Promise<PdfJs> {
  loaded ??= import("pdfjs-dist/legacy/build/pdf.mjs").then(async (lib) => {
    try {
      lib.GlobalWorkerOptions.workerPort = new Worker(
        new URL("./pdf-worker.ts", import.meta.url),
        { type: "module" },
      );
    } catch {
      (globalThis as { pdfjsWorker?: unknown }).pdfjsWorker = await import(
        "pdfjs-dist/legacy/build/pdf.worker.mjs"
      );
    }
    return lib;
  });
  return loaded;
}

/** The pages of a PDF read into `bytes`; `onFailed` when it isn't a PDF PDF.js can read. */
export function PdfPages({
  bytes,
  name,
  onPages,
  onFailed,
}: {
  bytes: ArrayBuffer;
  name: string;
  /** Told how many pages the file has, once it is read. */
  onPages?: (count: number) => void;
  onFailed: () => void;
}) {
  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);
  const [measure, { width }] = useMeasure();
  const told = useRef({ onPages, onFailed });
  told.current = { onPages, onFailed };

  useEffect(() => {
    let cancelled = false;
    let task: PDFDocumentLoadingTask | undefined;
    void pdfjs()
      .then((lib) => {
        if (cancelled) return null;
        // A copy: PDF.js hands its buffer to its worker, and the kept bytes must stay readable.
        task = lib.getDocument({ data: new Uint8Array(bytes.slice(0)) });
        return task.promise;
      })
      .then((read) => {
        if (cancelled || !read) return;
        setPdf(read);
        told.current.onPages?.(read.numPages);
      })
      .catch(() => {
        if (!cancelled) told.current.onFailed();
      });
    return () => {
      cancelled = true;
      setPdf(null);
      void task?.destroy();
    };
  }, [bytes]);

  const shown = pdf ? Math.min(pdf.numPages, MOST_PDF_PAGES) : 0;
  return (
    <div className="flex w-full flex-col items-center gap-3" ref={measure}>
      {pdf && width > 0
        ? Array.from({ length: shown }, (_, index) => (
            <PdfPage
              // biome-ignore lint/suspicious/noArrayIndexKey: a page's number is what it is
              key={index}
              name={name}
              number={index + 1}
              of={pdf.numPages}
              pdf={pdf}
              width={width}
            />
          ))
        : null}
    </div>
  );
}

/** One page, drawn once it is near the screen. */
function PdfPage({
  pdf,
  number,
  of,
  name,
  width,
}: {
  pdf: PDFDocumentProxy;
  number: number;
  of: number;
  name: string;
  width: number;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  // The draw now on the canvas, or the last one: settled, whether it finished or was cancelled.
  const drawing = useRef<Promise<void>>(Promise.resolve());
  // A US Letter page's shape until the page says its own, so the scroll doesn't jump much.
  const [shape, setShape] = useState(11 / 8.5);
  const [near, setNear] = useState(number <= 2);
  const [drawn, setDrawn] = useState(false);

  useEffect(() => {
    if (near || !frame.current) return;
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) {
          setNear(true);
          watcher.disconnect();
        }
      },
      { rootMargin: "800px 0px" },
    );
    watcher.observe(frame.current);
    return () => watcher.disconnect();
  }, [near]);

  useEffect(() => {
    if (!near) return;
    // A new width sizes the canvas again, which clears it: a blank sheet until this draw is done.
    setDrawn(false);
    let cancelled = false;
    let task: RenderTask | undefined;
    /*
     * ONE DRAW AT A TIME ON A CANVAS. A cancelled draw goes on painting until PDF.js reaches its next
     * step, and a new one started beside it on the same canvas drew the page upside down on black
     * (found by file-viewer-browser.test.tsx, as the viewer settled to its width). So each draw starts
     * once the one before it has stopped.
     */
    const run = drawing.current
      .then(() => (cancelled ? null : pdf.getPage(number)))
      .then((page) => {
        if (!page || cancelled || !canvas.current) return;
        const natural = page.getViewport({ scale: 1 });
        setShape(natural.height / natural.width);
        const sharpness = Math.min(window.devicePixelRatio || 1, 2);
        const viewport = page.getViewport({
          scale: (width / natural.width) * sharpness,
        });
        canvas.current.width = Math.floor(viewport.width);
        canvas.current.height = Math.floor(viewport.height);
        task = page.render({ canvas: canvas.current, viewport });
        return task.promise.then(() => {
          if (!cancelled) setDrawn(true);
        });
      })
      .catch(() => {
        // A page that won't draw stays a blank sheet; a cancelled draw is the next width's.
      });
    drawing.current = run;
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [pdf, near, number, width]);

  return (
    <div
      aria-label={`Page ${number} of ${of}, ${name}`}
      className={`w-full overflow-hidden rounded-md border border-border ${drawn ? "" : "animate-pulse bg-muted"}`}
      data-drawn={drawn ? "" : undefined}
      ref={frame}
      role="img"
      style={{ aspectRatio: `1 / ${shape}`, position: "relative" }}
    >
      {/*
       * Laid over the sheet, so the canvas's own size (twice the sheet's, for a sharp screen) never
       * widens what holds it: in the flow it did, the next draw was wider again, and the width ran
       * away until the canvas was too large to draw (found by file-viewer-browser.test.tsx). Written
       * on the element, so it holds before the stylesheet has loaded too.
       */}
      <canvas
        aria-hidden
        ref={canvas}
        style={{
          position: "absolute",
          inset: 0,
          width: "100%",
          height: "100%",
        }}
      />
    </div>
  );
}
