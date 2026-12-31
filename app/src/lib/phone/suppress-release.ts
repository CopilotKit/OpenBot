/**
 * AFTER A GESTURE, THE FINGER THAT LIFTS PRESSES NOTHING.
 *
 * A phone browser can turn the end of a swipe or a pull into a click on whatever is under the finger
 * when it lifts: a row's revealed action, a sheet's first row. Only that one synthesized click is
 * swallowed: a new touch, or the window losing focus, ends the guard at once, so a real tap
 * right after works. A click from a keyboard (detail 0) is never swallowed.
 *
 * The prototype's rule (phoneGestures.suppressRelease): 420ms after the finger lifts.
 */

/** How long after the finger lifts its click is still swallowed (ms). */
export const RELEASE_GUARD_MS = 420;

/**
 * Swallow the click the browser may make under the finger that ends a gesture.
 *
 * @param lifted The finger is already up (the gesture ended on pointerup); otherwise the guard waits
 *   for the pointer to lift before its time starts.
 */
export function suppressRelease(lifted = false, win: Window = window): void {
  const abort = new AbortController();
  const capture = { capture: true, signal: abort.signal };
  const clear = () => abort.abort();
  win.addEventListener("pointerdown", clear, capture);
  win.addEventListener(
    "click",
    (event) => {
      if (event.detail) {
        event.preventDefault();
        event.stopImmediatePropagation();
      }
      clear();
    },
    capture,
  );
  const expire = () => {
    const timer = setTimeout(clear, RELEASE_GUARD_MS);
    abort.signal.addEventListener("abort", () => clearTimeout(timer));
  };
  if (lifted) expire();
  else
    for (const type of ["pointerup", "pointercancel"] as const)
      win.addEventListener(type, expire, { ...capture, once: true });
  // Opening a dialog blurs the element under the finger; only the window itself losing focus counts.
  win.addEventListener("blur", clear, { signal: abort.signal });
}
