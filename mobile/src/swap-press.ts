import { useEffect, useMemo, useReducer, useRef } from "react";
import {
  type SwapGate,
  swapAnswered,
  swapGate,
  swapPainted,
  swapPressed,
  swapRefuses,
  swapSettlesIn,
  swapShows,
  swapTurned,
} from "./shared-copy/swap-press";

/**
 * ONE TAP OF A CONTROL THAT TURNS INTO ITS OPPOSITE IN PLACE: OpenBot Mobile's hold on the rule in
 * shared/swap-press.ts (its copy in ./shared-copy), as the web app's `useSwapPress` holds it
 * (app/src/lib/swap-press.ts). Send that becomes Stop the Bot is the one a double tap reaches most.
 *
 * `action` names what the control does now. A tap made through `press` is going until what it runs
 * settles, and once it has turned the control into another action, that action ignores a tap for a
 * second. `pending` is a tap going elsewhere that this control waits on too. Controls that take
 * turns in one place name it (`place`, `SEND_SPOT`): one drawn, or turned, within a second of a tap
 * there appeared under that tap, and ignores a tap for a second too. `inert` is when the control
 * ignores a tap; `busy` is while a tap is going.
 */
export type SwapPress = {
  busy: boolean;
  inert: boolean;
  press: (act: () => unknown) => void;
};

export { SEND_SPOT } from "./shared-copy/swap-press";

export function useSwapPress(
  action: string | undefined,
  options: {
    pending?: boolean;
    disabled?: boolean;
    place?: string;
    /** When a tap made elsewhere last turned what this control stands for (Stop beside Take control). */
    turnedAt?: number | null;
  } = {},
): SwapPress {
  const now = Date.now();
  // Drawn for the first time within a second of a tap in its place: it appeared under that tap.
  const gate = useRef<SwapGate>(swapGate(action, now, options.place ?? null));
  // A tap going elsewhere when last drawn: what it turned the control into settles too.
  const pendingBefore = useRef(false);
  // Settled as it is drawn, so the tap that lands next reads it. The same action again changes nothing.
  gate.current = swapTurned(
    swapShows(
      gate.current,
      action,
      now,
      pendingBefore.current || options.pending === true,
    ),
    options.turnedAt ?? null,
    now,
  );
  pendingBefore.current = options.pending === true;
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const live = useRef(options);
  live.current = options;

  /*
   * The second counts from the frame that shows what the control settles into, after layout and that
   * frame's paint (the next frame's callback), so a tap just under a second after it shows always misses.
   */
  const drawnSince = gate.current.since;
  const stamped = useRef<number | null>(null);
  useEffect(() => {
    if (drawnSince === null || drawnSince === stamped.current) return;
    let next = 0;
    const first = requestAnimationFrame(() => {
      next = requestAnimationFrame(() => {
        const painted = swapPainted(gate.current, Date.now());
        if (painted === gate.current) return;
        gate.current = painted;
        stamped.current = painted.since;
        redraw();
      });
    });
    return () => {
      cancelAnimationFrame(first);
      cancelAnimationFrame(next);
    };
  }, [drawnSince]);

  const settling = swapSettlesIn(gate.current, Date.now());
  useEffect(() => {
    if (settling <= 0) return;
    const timer = setTimeout(redraw, settling);
    return () => clearTimeout(timer);
  }, [settling]);

  const press = useMemo(
    () => (act: () => unknown) => {
      if (live.current.disabled || live.current.pending) return;
      if (swapRefuses(gate.current, Date.now())) return;
      gate.current = swapPressed(gate.current, Date.now());
      redraw();
      // A failure is the action's own to say; only the busy state ends here, whatever the answer.
      void Promise.resolve()
        .then(act)
        .finally(() => {
          gate.current = swapAnswered(gate.current);
          redraw();
        });
    },
    [],
  );

  const busy = gate.current.going || options.pending === true;
  return { busy, inert: busy || settling > 0, press };
}
