import { createContext, useContext, useEffect, useRef } from "react";
import {
  PRINT_ERROR_ATTRIBUTE,
  PRINT_READY_ATTRIBUTE,
  type PrintReadyState,
} from "./contract";

/**
 * When the page is done drawing, told to the worker on `<html>`.
 *
 * Anything that draws later than its first render (Mermaid, a slide fitting its text, a chart that
 * measures) holds the page open with `hold()` and lets go when it has drawn. The page is ready when
 * nothing holds it, fonts have loaded, and every image has decoded. A failure anywhere is final: the
 * first sentence wins, and the page never says ready after it.
 */
export type Readiness = {
  /** Keep the page from being ready until the returned function is called. */
  hold: () => () => void;
  /** The page can't be exported; `sentence` says why, in words a person reads. */
  fail: (sentence: string) => void;
  failed: () => boolean;
  /** Resolves once nothing holds the page. */
  settled: () => Promise<void>;
};

export function createReadiness(
  root: HTMLElement = document.documentElement,
): Readiness {
  let holds = 0;
  let failure: string | null = null;
  let waiters: (() => void)[] = [];
  const wake = () => {
    if (holds > 0) return;
    const ready = waiters;
    waiters = [];
    for (const resolve of ready) resolve();
  };
  return {
    hold() {
      holds += 1;
      let released = false;
      return () => {
        if (released) return;
        released = true;
        holds -= 1;
        // A microtask later, so a hold taken in the same tick as a release keeps the page open.
        queueMicrotask(wake);
      };
    },
    fail(sentence) {
      if (failure !== null) return;
      failure = sentence;
      markPrint(root, "error", sentence);
    },
    failed: () => failure !== null,
    settled() {
      return new Promise<void>((resolve) => {
        waiters.push(resolve);
        queueMicrotask(wake);
      });
    },
  };
}

/** Write the outcome where the worker waits for it. */
export function markPrint(
  root: HTMLElement,
  state: PrintReadyState,
  sentence?: string,
) {
  root.setAttribute(PRINT_READY_ATTRIBUTE, state);
  if (sentence) root.setAttribute(PRINT_ERROR_ATTRIBUTE, sentence);
  else root.removeAttribute(PRINT_ERROR_ATTRIBUTE);
}

const NO_READINESS: Readiness = {
  hold: () => () => {},
  fail: () => {},
  failed: () => false,
  settled: () => Promise.resolve(),
};

export const ReadinessContext = createContext<Readiness>(NO_READINESS);

export function useReadiness(): Readiness {
  return useContext(ReadinessContext);
}

/**
 * Hold the page open while `work` runs after this component mounts. `work` gets an `alive` check so
 * a result that arrives after unmounting is dropped. Its failure fails the page with its sentence.
 */
export function useHeldWork(
  work: (alive: () => boolean) => Promise<void>,
  /** The work runs again when this changes: what it draws from, as one string. */
  key: string,
) {
  const readiness = useReadiness();
  const latest = useRef(work);
  latest.current = work;
  useEffect(() => {
    let alive = true;
    const release = readiness.hold();
    // The key names what the work reads; the work itself is the latest render's.
    void key;
    latest
      .current(() => alive)
      .catch((error: unknown) => {
        console.error(error);
        readiness.fail(
          error instanceof PrintFailure
            ? error.message
            : "Couldn't finish drawing this artifact for export.",
        );
      })
      .finally(release);
    return () => {
      alive = false;
      release();
    };
  }, [key, readiness]);
}

/** An error whose message is already the sentence the worker should report. */
export class PrintFailure extends Error {}

/** Two frames, so what was just committed has been laid out and painted. */
export function nextPaint(): Promise<void> {
  return new Promise((resolve) => {
    if (typeof requestAnimationFrame !== "function") {
      setTimeout(resolve, 0);
      return;
    }
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
}

/** The faces the page draws with, loaded before anything is measured. */
const FACES = [
  '400 16px "Figtree Variable"',
  '500 16px "Figtree Variable"',
  '600 16px "Figtree Variable"',
  'italic 400 16px "Figtree Variable"',
];

/** Every font loaded, so nothing is measured or pictured in a fallback face. */
export async function fontsLoaded(): Promise<void> {
  const fonts = typeof document !== "undefined" ? document.fonts : undefined;
  if (!fonts) return;
  // Asked for by name first: `ready` only waits for loads already started, and a face starts
  // loading when laid-out text needs it, which may not have happened yet.
  await Promise.all(FACES.map((face) => fonts.load(face).catch(() => [])));
  await fonts.ready;
}

/** Every image under `root` decoded. An image that can't be decoded fails the page. */
export async function imagesDecoded(root: ParentNode): Promise<void> {
  const images = [...root.querySelectorAll("img")];
  await Promise.all(
    images.map(async (image) => {
      if (!image.getAttribute("src")) return;
      if (typeof image.decode !== "function") return;
      try {
        await image.decode();
      } catch {
        throw new PrintFailure(
          `An image in this artifact couldn't be drawn${image.alt ? `: ${image.alt}` : ""}.`,
        );
      }
    }),
  );
}
