/**
 * Written by scripts/generate-mobile-shared.ts from shared/swap-press.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * A CONTROL THAT TURNS INTO ITS OPPOSITE IN PLACE NEVER TAKES A SECOND PRESS BY ACCIDENT: the one rule the web app and
 * OpenBot Mobile (a word-for-word copy, scripts/generate-mobile-shared.ts) keep for every such control. Take control
 * that becomes Hand back, Send that becomes Stop, Pause that becomes Turn on, Record that becomes Stop.
 *
 * Seen in real use: a person pressed Hand back, the server answered within a third of a second, and the same button
 * under their pointer turned into an enabled Take control. The second click of their double click, or a press made
 * because nothing showed the first one had landed, took the computer back from the Bot. Cursor's users report the same
 * of its Accept that turns into Stop (forum.cursor.com/t/accept-stop-shouldnt-be-in-the-same-place-ux-bug/114879).
 *
 * Two parts, as the leaders guard it:
 *
 *  - BUSY FROM THE PRESS UNTIL THE ANSWER. A press that is still going is a control that is busy: it says so (a
 *    spinner and "Handing back…", Apple's "Checking out…"; developer.apple.com/design/human-interface-guidelines/buttons),
 *    reads as busy and disabled to a screen reader, and keeps focus (Base UI's loading button:
 *    `focusableWhenDisabled`). Every press until the answer is ignored where it lands, never by a render that comes
 *    too late. Polaris's `loading` button disables itself the same way.
 *  - WHAT A PRESS TURNED IT INTO SETTLES BEFORE IT ACTS. Once a press of the control has turned it into another action,
 *    a press in the next `SWAP_SETTLE_MS` is ignored: it is the rest of the same double click, aimed at what was there.
 *    GOV.UK Frontend's button ignores a click that quickly follows one that went, for one second (`preventDoubleClick`,
 *    DEBOUNCE_TIMEOUT_IN_SECONDS = 1); browsers guard their own buttons that appear under a pointer the same way
 *    (Chromium's InputEventActivationProtector, 500 ms after a prompt shows; Firefox's security dialogs, 1000 ms,
 *    `security.dialog_enable_delay`). The second counts from the turn, so a slow answer can't eat it. A press after
 *    that is meant, and does what the control says. A control that turned without a press of it (the Bot finished, a
 *    poll) takes a press at once: nothing was aimed at what it was.
 *  - WHAT APPEARS UNDER A PRESS, IN ITS PLACE, SETTLES TOO, whatever control there was pressed. Seen in real use: a
 *    double click on Send in a new subthread opened the subthread's own screen, whose box was drawn afresh, and its
 *    Stop the Bot appeared under the pointer 0.4 s after the click, taking a press at once. Controls that take turns in
 *    one place name it (`place`: the message box's send spot, which Send, Stop and the driver bar's buttons share; the
 *    Computer panel's spot). A
 *    control drawn for the first time, or turned into another action, within `SWAP_SETTLE_MS` of a press of a control
 *    in its place (`swapPressNoted`) settles for a second from then, as Chromium's guard counts from when the prompt
 *    shows, not from which button made it. A control anywhere else takes a press at once: nothing was aimed at it.
 *    The second counts from the frame that shows it (`swapPainted`), so a press just under a second always misses.
 *
 * Imports nothing, so OpenBot Mobile's copy is this file word for word.
 */

/** How long what a press turned a control into ignores presses: GOV.UK's second, Firefox's default. */
export const SWAP_SETTLE_MS = 1000;

/** The message box's send spot: Send, Stop the Bot, and the driver bar's Take over and Stop that take its place. */
export const SEND_SPOT = "send-spot";

/** The Computer panel's control spot: Take control and Hand back, and any control drawn beside them there (Stop). */
export const PANEL_SPOT = "panel-spot";

/**
 * The decision dock's job controls: Take over, and the Stop beside it that slides into its spot once the take over
 * lands (an approval stays asked, so its card stays with Stop and no Take over). Seen in real use: a second press of
 * the dock's Take over went to the server too, and was refused as "changed hands".
 */
export const DOCK_SPOT = "dock-spot";

/** Where one control stands: what it does now, whether that is settling, and its last press. */
export type SwapGate = {
  /** What the control does now, as its caller names it ("take", "release"). */
  action: string | undefined;
  /** When a press of the control turned it into `action`; `null` when no press did. */
  since: number | null;
  /** A press of it is still going: sent, and not answered yet. */
  going: boolean;
  /** When it was last pressed, a press that went; `null` before any. */
  pressedAt: number | null;
  /** The place it takes turns in with other controls (the message box's send spot); `null` when it has its own. */
  place: string | null;
};

/**
 * A control just drawn at `now` in `place`. What it shows first is what the person saw, so it takes a press at once,
 * unless a control in the same place was pressed within the last second: then it appeared under that press, and
 * settles.
 */
export function swapGate(
  action: string | undefined,
  now?: number,
  place: string | null = null,
): SwapGate {
  const under = now !== undefined && swapPressedLately(place, now);
  return {
    action,
    since: under ? now : null,
    going: false,
    pressedAt: null,
    place,
  };
}

/** When a control in each place was last pressed. */
const lastPress = new Map<string, number>();

/** Notes a press in `place` at `now`: what appears or turns there in the next second settles. */
export function swapPressNoted(place: string | null, now: number): void {
  if (place !== null) lastPress.set(place, now);
}

/** Forgets every press, as a page just loaded has none. */
export function swapPressForgotten(): void {
  lastPress.clear();
}

/** Whether a control in `place` was pressed within the second before `now`. A control with no place has only its own. */
export function swapPressedLately(place: string | null, now: number): boolean {
  if (place === null) return false;
  const at = lastPress.get(place);
  return at !== undefined && now - at < SWAP_SETTLE_MS;
}

/**
 * The gate once the control shows `action` at `now`. The same action changes nothing. Another one settles when a press
 * turned it: one of this control still going, or one that went within the last second, or `elsewhere`, a press of
 * the same thing from another place that was going until now (the computer's one wheel, pressed from the panel), or a
 * press of another control in its place within the last second.
 */
export function swapShows(
  gate: SwapGate,
  action: string | undefined,
  now: number,
  elsewhere = false,
): SwapGate {
  if (gate.action === action) return gate;
  const pressed =
    gate.going ||
    elsewhere ||
    swapPressedLately(gate.place, now) ||
    (gate.pressedAt !== null && now - gate.pressedAt < SWAP_SETTLE_MS);
  return { ...gate, action, since: pressed ? now : null };
}

/**
 * The gate once the thing the control stands for was turned `at`, by a press made somewhere else: the computer's wheel
 * handed back from the full-size screen, or taken from the panel, which opens that screen with Hand back in it. What
 * the control shows then is the press's doing wherever it is drawn, a control drawn only now included, so it settles
 * for the rest of the second from the turn. `null`, or a turn over a second ago, changes nothing.
 */
export function swapTurned(
  gate: SwapGate,
  at: number | null,
  now: number,
): SwapGate {
  if (at === null || now - at >= SWAP_SETTLE_MS) return gate;
  if (gate.since !== null && gate.since >= at) return gate;
  return { ...gate, since: at };
}

/**
 * The gate once what the control settles into was painted `at`: its second counts from when the person could first
 * see it, never from the render before that frame. Counted from the render, a press 999 ms after Take control
 * appeared on screen still took control in WebKit, the render having come some 40 ms before the paint. Only moves the
 * settle later; a control that isn't settling is left as it is.
 */
export function swapPainted(gate: SwapGate, at: number): SwapGate {
  if (gate.since === null || gate.since >= at) return gate;
  return { ...gate, since: at };
}

/** The gate once a press of the control went at `now`, and is going until its answer. Noted for its place. */
export function swapPressed(gate: SwapGate, now: number): SwapGate {
  swapPressNoted(gate.place, now);
  return { ...gate, going: true, pressedAt: now };
}

/** The gate once the press that was going has its answer. */
export function swapAnswered(gate: SwapGate): SwapGate {
  return { ...gate, going: false };
}

/** How long what the control shows still ignores presses, from `now`: 0 once it takes them. */
export function swapSettlesIn(gate: SwapGate, now: number): number {
  if (gate.since === null) return 0;
  return Math.max(0, gate.since + SWAP_SETTLE_MS - now);
}

/** Whether a press at `now` is ignored: one is still going, or a press only just turned the control into this. */
export function swapRefuses(gate: SwapGate, now: number): boolean {
  return gate.going || swapSettlesIn(gate, now) > 0;
}
