import { useCallback, useEffect, useRef, useState } from "react";
import { keyOf } from "@/lib/hotkeys/hotkeys";
import { UNDO_MS } from "@/lib/inbox/model";

/*
 * THE DISMISSED BAR'S CLOCK. It stays 6.5 s, and while the pointer is on it or focus is in it the
 * clock stops; leaving it starts a full 6.5 s again, so a person reaching for Undo never loses it
 * under their hand (the design's rule; Base UI's toast pauses where this starts again, so the bar is
 * our own). Cmd+Z or Ctrl+Z undoes it from anywhere on the page but a text field, where the key
 * belongs to the text.
 */

export type Undoable<T> = {
  /** What was dismissed, for the bar's words and for Undo. */
  value: T;
  /** Undo it: bring it back. */
  undo: () => void;
  /** The bar closed without Undo (its time ran out, or another dismiss replaced it). */
  settle?: () => void;
};

export function useUndo<T>() {
  const [shown, setShown] = useState<Undoable<T> | null>(null);
  const held = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const current = useRef<Undoable<T> | null>(null);
  current.current = shown;

  const stop = useCallback(() => {
    if (timer.current) clearTimeout(timer.current);
    timer.current = null;
  }, []);

  const close = useCallback(
    (how: "settle" | "undo") => {
      stop();
      const one = current.current;
      current.current = null;
      setShown(null);
      if (!one) return;
      if (how === "undo") one.undo();
      else one.settle?.();
    },
    [stop],
  );

  const start = useCallback(() => {
    stop();
    if (held.current) return;
    timer.current = setTimeout(() => close("settle"), UNDO_MS);
  }, [stop, close]);

  /** Show the bar for something just dismissed; one already shown settles first. */
  const offer = useCallback(
    (next: Undoable<T>) => {
      const before = current.current;
      stop();
      before?.settle?.();
      current.current = next;
      held.current = false;
      setShown(next);
    },
    [stop],
  );

  useEffect(() => {
    if (shown) start();
    return stop;
  }, [shown, start, stop]);

  // Leaving the page settles what is still on the bar, so a deferred dismiss is never lost.
  useEffect(
    () => () => {
      const one = current.current;
      current.current = null;
      one?.settle?.();
    },
    [],
  );

  useEffect(() => {
    if (!shown) return;
    const onKey = (event: KeyboardEvent) => {
      if (keyOf(event) !== "z" || event.shiftKey || event.altKey) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      if (inTextField(event.target)) return;
      event.preventDefault();
      close("undo");
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [shown, close]);

  /** The pointer or focus is on the bar: the clock stops until it leaves. */
  const hold = useCallback(
    (on: boolean) => {
      held.current = on;
      if (on) stop();
      else if (current.current) start();
    },
    [stop, start],
  );

  return {
    shown,
    offer,
    undo: () => close("undo"),
    dismissBar: () => close("settle"),
    hold,
  };
}

function inTextField(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  if (target.isContentEditable) return true;
  if (target instanceof HTMLTextAreaElement) return true;
  if (target instanceof HTMLInputElement)
    return !["button", "checkbox", "radio", "submit", "reset"].includes(
      target.type,
    );
  return false;
}
