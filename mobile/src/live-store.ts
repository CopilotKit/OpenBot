/**
 * The runs a conversation draws (./live-run.ts), held between its live socket and the screen. Every event is folded in
 * as it arrives, and what is drawn changes at most once a frame however many tokens arrived in it: a Bot writing fast
 * costs one drawing of the conversation each frame, not one for each word.
 *
 * Each part of the screen reads only what it draws ({@link useLive}), and is drawn again only when that changes: the
 * message box and the header don't follow every word.
 *
 * The frames are handed in, so a test can run them by hand.
 */
import { useCallback, useRef, useSyncExternalStore } from "react";
import type { LiveRuns } from "./live-run";

/** How the next frame is asked for, as requestAnimationFrame does it. */
export type Frames = {
  request(draw: () => void): number;
  cancel(frame: number): void;
};

const screenFrames: Frames = {
  request: (draw) => requestAnimationFrame(draw),
  cancel: (frame) => cancelAnimationFrame(frame),
};

export type LiveStore = {
  /** What is drawn now: at most a frame behind what was heard. */
  drawn(): LiveRuns;
  /** Everything heard, drawn or not. */
  heard(): LiveRuns;
  /** A change, drawn on the next frame with any others that come before it. */
  change(change: (runs: LiveRuns) => LiveRuns): void;
  /** A change drawn at once, with any still waiting for their frame. */
  changeNow(change: (runs: LiveRuns) => LiveRuns): void;
  subscribe(listener: () => void): () => void;
};

/** The same runs, as the same objects: a change that changed nothing draws nothing. */
const same = (one: LiveRuns, other: LiveRuns) =>
  one.length === other.length && one.every((run, at) => run === other[at]);

export function liveStore(frames: Frames = screenFrames): LiveStore {
  let heard: LiveRuns = [];
  let drawn = heard;
  let frame: number | null = null;
  const listeners = new Set<() => void>();
  const draw = () => {
    frame = null;
    if (drawn === heard) return;
    drawn = heard;
    for (const listener of listeners) listener();
  };
  const hear = (change: (runs: LiveRuns) => LiveRuns) => {
    const next = change(heard);
    if (!same(next, heard)) heard = next;
  };
  return {
    drawn: () => drawn,
    heard: () => heard,
    change(change) {
      hear(change);
      if (heard !== drawn && frame === null) frame = frames.request(draw);
    },
    changeNow(change) {
      hear(change);
      if (frame !== null) frames.cancel(frame);
      draw();
    },
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

/**
 * What a component draws of the live runs: `select` picks it from what is drawn, and the component is drawn again only
 * when the pick changes, as `alike` tells it. Give it a `select` that stays the same between drawings (a function of the
 * module, or a useCallback), so a pick isn't made again for nothing.
 */
export function useLive<T>(
  store: LiveStore,
  select: (runs: LiveRuns) => T,
  alike: (one: T, other: T) => boolean = Object.is,
): T {
  const last = useRef<{
    runs: LiveRuns;
    select: (runs: LiveRuns) => T;
    value: T;
  } | null>(null);
  const read = useCallback(() => {
    const runs = store.drawn();
    const kept = last.current;
    if (kept && kept.runs === runs && kept.select === select) return kept.value;
    const picked = select(runs);
    const value = kept && alike(kept.value, picked) ? kept.value : picked;
    last.current = { runs, select, value };
    return value;
  }, [store, select, alike]);
  return useSyncExternalStore(store.subscribe, read);
}
