import {
  type SwapGate,
  swapAnswered,
  swapGate,
  swapPressed,
  swapRefuses,
  swapSettlesIn,
  swapShows,
  swapTurned,
} from "@openbot/shared/swap-press";
import { useEffect, useMemo, useReducer, useRef } from "react";

/**
 * ONE PRESS OF A CONTROL THAT TURNS INTO ITS OPPOSITE IN PLACE: the web app's hold on the rule in
 * shared/swap-press.ts, for every such control (Take control and Hand back, Send and Stop, Pause and
 * Turn on, Record and Stop). OpenBot Mobile keeps the same rule (mobile/src/swap-press.ts).
 *
 * `action` names what the control does now. A press made through `press` is going until what it runs
 * settles, and once it has turned the control into another action, that action ignores a press for a
 * second. `pending` is a press going elsewhere that this control waits on too (the computer's one
 * wheel, pressed from the panel, a card or the full-size view). A press that goes some other way (a
 * form's submit button) is told to the gate with `pressed`. Either way the control is busy: disabled,
 * yet still holding focus, and `aria-busy`.
 *
 * Spread `button` on the Button. `disabled` there is the control's own reason to be off (nothing to
 * take, someone else holds it), drawn as any disabled button is; busy and settling keep the button's
 * look, with the caller's spinner and "Handing back…" while busy.
 */
export type SwapPress = {
  /** A press is going: from the press until its answer. */
  busy: boolean;
  /** A press now is ignored: busy, or a press only just turned the control into what it shows. */
  inert: boolean;
  /** Runs `act` unless a press is ignored now. The control is busy until what `act` returns settles. */
  press: (act: () => unknown) => void;
  /** Tells the gate of a press that went without `press` (a submit button's click). */
  pressed: () => void;
  /** For the Button: off while inert (keeping focus, as Base UI's loading button does), and busy while busy. */
  button: {
    disabled: boolean;
    focusableWhenDisabled: boolean;
    "aria-busy": true | undefined;
  };
};

export function useSwapPress(
  action: string | undefined,
  options: {
    pending?: boolean;
    disabled?: boolean;
    /** When a press made elsewhere last turned what this control stands for (the wheel's `turnedAt`). */
    turnedAt?: number | null;
  } = {},
): SwapPress {
  const gate = useRef<SwapGate>(swapGate(action));
  // A press going elsewhere when last drawn: what it turned the control into settles too.
  const pendingBefore = useRef(false);
  /*
   * What the control shows is settled here, as it is drawn: the press that lands next reads it where
   * it lands, never a render later. The same action again changes nothing, so drawing twice is safe.
   * A control drawn only now, in a screen the press opened, settles from the turn as well.
   */
  const now = Date.now();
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

  const settling = swapSettlesIn(gate.current, Date.now());
  // Drawn again when the settling ends, so the control reads as ready once it takes a press.
  useEffect(() => {
    if (settling <= 0) return;
    const timer = setTimeout(redraw, settling);
    return () => clearTimeout(timer);
  }, [settling]);

  const handlers = useMemo(
    () => ({
      press(act: () => unknown) {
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
      pressed() {
        gate.current = swapAnswered(swapPressed(gate.current, Date.now()));
      },
    }),
    [],
  );

  const busy = gate.current.going || options.pending === true;
  const inert = busy || settling > 0;
  return {
    busy,
    inert,
    press: handlers.press,
    pressed: handlers.pressed,
    button: {
      disabled: inert || options.disabled === true,
      focusableWhenDisabled: inert,
      "aria-busy": busy || undefined,
    },
  };
}
