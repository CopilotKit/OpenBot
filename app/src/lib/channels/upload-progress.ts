import { useSyncExternalStore } from "react";

/**
 * HOW FAR EACH FILE SENT IN PARTS HAS GOT, FOR ITS TILE ON THE COMPOSER, AND THE WAY TO STOP ONE.
 *
 * The SDK's attachment has no progress of its own, and its `onUpload` is handed a `File` and never
 * told which tile that file is drawn as. So the progress is kept here, by the `File` itself: the
 * upload writes to it (`trackUpload`), and the composer, which knows which `File` each tile stands
 * for (`usePlaceholderFiles`), reads it for that tile (`useUploadPercent`). Only a tile that is
 * showing a file's progress re-renders as it moves, and only when its whole percentage changes.
 *
 * A file sent in one request is never tracked: its tile keeps today's "Uploading…".
 */
type Tracked = {
  size: number;
  percent: number;
  controller: AbortController;
};

const tracked = new Map<File, Tracked>();
const cancelled = new WeakSet<File>();
const listeners = new Set<() => void>();

function changed() {
  for (const listener of listeners) listener();
}

/** Why an upload stopped: the person took its file off the composer. */
export class UploadCancelled extends Error {
  constructor(file: File) {
    super(`'${file.name}' was removed before it finished uploading.`);
    this.name = "UploadCancelled";
  }
}

/**
 * Start following one file's upload. `sent` reports the bytes the server has, or is being sent, so
 * far; `signal` is aborted when the person removes the file; `done` forgets it once it has settled.
 */
export function trackUpload(
  file: File,
  visit: AbortSignal,
): {
  sent: (bytes: number) => void;
  signal: AbortSignal;
  done: () => void;
} {
  const entry: Tracked = {
    size: file.size,
    percent: 0,
    controller: new AbortController(),
  };
  const leave = () => entry.controller.abort(visit.reason);
  visit.addEventListener("abort", leave, { once: true });
  tracked.set(file, entry);
  changed();
  return {
    sent: (bytes) => {
      /*
       * Whole percent, and never 100 until it has finished: a full bar on a file that isn't on the
       * strip yet reads as done while the server is still putting the parts together.
       */
      const percent = Math.min(
        99,
        Math.floor((bytes / Math.max(1, entry.size)) * 100),
      );
      if (percent === entry.percent || tracked.get(file) !== entry) return;
      entry.percent = percent;
      changed();
    },
    signal: entry.controller.signal,
    done: () => {
      visit.removeEventListener("abort", leave);
      if (tracked.get(file) !== entry) return;
      tracked.delete(file);
      changed();
    },
  };
}

/**
 * Stop the upload of a file the person took off the composer, so it no longer holds the line that
 * every file's parts share. A file that isn't being followed (sent in one request, or finished) is
 * left as it is: the composer gives back whatever it uploaded once its tile has gone.
 */
export function cancelUpload(file: File): void {
  const entry = tracked.get(file);
  if (!entry) return;
  cancelled.add(file);
  entry.controller.abort(new UploadCancelled(file));
}

/** Whether this file's upload was stopped because the person removed it, so no refusal is shown. */
export function wasCancelled(file: File): boolean {
  return cancelled.has(file);
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The whole percentage of this file that has gone, while it is sent in parts; otherwise nothing. */
export function uploadPercent(file: File | undefined): number | undefined {
  return file ? tracked.get(file)?.percent : undefined;
}

/** {@link uploadPercent}, kept current for a component. */
export function useUploadPercent(file: File | undefined): number | undefined {
  return useSyncExternalStore(
    subscribe,
    () => uploadPercent(file),
    () => undefined,
  );
}
