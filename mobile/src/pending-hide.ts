/**
 * Swiping an item away hides it at once and sends the hide a moment later, with Undo in between, as a phone's own lists
 * do for a swipe that can't be taken back once sent (Material's snackbar with Undo, Wear OS's undo after a full swipe).
 * The server keeps a hidden item off every list for 30 days and has no way to bring it back, so the moment is the only
 * way back, and it is the phone's.
 *
 * Only one hide waits at a time: a second swipe sends the first at once, so Undo always means the last one. Leaving the
 * screen sends what waits. Imports nothing that needs a phone, so the tests read it.
 */

/** How long Undo is offered before the hide is sent. */
export const UNDO_MS = 5000;

type Timers = {
  set: (run: () => void, ms: number) => unknown;
  clear: (handle: unknown) => void;
};

const realTimers: Timers = {
  set: (run, ms) => setTimeout(run, ms),
  clear: (handle) => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export type PendingHide = { id: string; title: string };

export function createPendingHides(
  send: (id: string) => Promise<unknown>,
  onFailed: (error: unknown) => void,
  timers: Timers = realTimers,
) {
  let waiting: { hide: PendingHide; handle: unknown } | null = null;
  /** Items hidden on this phone and not yet read back as gone: left off the list meanwhile. */
  const hidden = new Set<string>();
  const listeners = new Set<() => void>();
  let snapshot = {
    waiting: null as PendingHide | null,
    hidden: [] as string[],
  };
  const changed = () => {
    snapshot = { waiting: waiting?.hide ?? null, hidden: [...hidden] };
    for (const listener of [...listeners]) listener();
  };

  function commit() {
    if (!waiting) return;
    const { hide } = waiting;
    timers.clear(waiting.handle);
    waiting = null;
    changed();
    send(hide.id).catch((error) => {
      // Not hidden after all: back on the list, with why.
      hidden.delete(hide.id);
      changed();
      onFailed(error);
    });
  }

  return {
    /** Hide an item now, on this phone; the server is told once Undo has gone. */
    hide(hide: PendingHide) {
      if (waiting) commit();
      hidden.add(hide.id);
      waiting = { hide, handle: timers.set(commit, UNDO_MS) };
      changed();
    },
    /** Bring back the one waiting: nothing was sent. */
    undo() {
      if (!waiting) return;
      timers.clear(waiting.handle);
      hidden.delete(waiting.hide.id);
      waiting = null;
      changed();
    },
    /** Send what waits now: the screen is going. */
    flush: commit,
    /** Forget an id the server no longer lists: it is gone for good. */
    settled(ids: ReadonlySet<string>) {
      let any = false;
      for (const id of [...hidden])
        if (!ids.has(id) && waiting?.hide.id !== id) {
          hidden.delete(id);
          any = true;
        }
      if (any) changed();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    snapshot: () => snapshot,
  };
}

export type PendingHides = ReturnType<typeof createPendingHides>;
