/*
 * WHAT NEWER BROWSERS HAVE BUILT IN, WRITTEN FOR SAFARI 16.0.
 *
 * OpenBot is built for Safari 16.0, Chrome 107 and Firefox 104 (`build.target` in app/vite.config.ts),
 * and OpenBot Desktop on a Mac draws with that Mac's own Safari. The build rewrites newer syntax for
 * them but adds nothing that is missing: a function an older browser doesn't have is simply not
 * there, and calling it throws "… is not a function". These three are each a few lines, so the app
 * uses them rather than the browser's own. app/tests/older-safari-build.test.ts fails on a call to
 * one of the browser's in the built app.
 */

/**
 * Whether `value` is a whole address, as `URL.canParse(value)` says (Safari 17, Chrome 120). Asks
 * `new URL` instead, as MDN's fallback for `URL.canParse` does.
 */
export function parsesAsUrl(value: string): boolean {
  try {
    return new URL(value) instanceof URL;
  } catch {
    return false;
  }
}

/** A promise and the two functions that settle it. */
export type Deferred<T> = {
  promise: Promise<T>;
  resolve: (value: T | PromiseLike<T>) => void;
  reject: (reason?: unknown) => void;
};

/** `Promise.withResolvers()` (Safari 17.4, Chrome 119): a promise to be settled from outside. */
export function deferred<T>(): Deferred<T> {
  let resolve!: Deferred<T>["resolve"];
  let reject!: Deferred<T>["reject"];
  const promise = new Promise<T>((settle, fail) => {
    resolve = settle;
    reject = fail;
  });
  return { promise, resolve, reject };
}

/**
 * `AbortSignal.any(signals)` (Safari 17.4, Chrome 116): a signal that aborts as soon as any of
 * `signals` does, with that one's reason.
 */
export function anySignal(signals: readonly AbortSignal[]): AbortSignal {
  const controller = new AbortController();
  const aborted = signals.find((signal) => signal.aborted);
  if (aborted) {
    controller.abort(aborted.reason);
    return controller.signal;
  }
  const stop = (event: Event) => {
    for (const signal of signals) signal.removeEventListener("abort", stop);
    controller.abort((event.target as AbortSignal).reason);
  };
  for (const signal of signals) signal.addEventListener("abort", stop);
  return controller.signal;
}
