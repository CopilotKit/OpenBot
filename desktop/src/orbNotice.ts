/*
 * A click on the setup window's orb: a short "I noticed you". The orb swells a little and its bloom
 * comes up, then it settles back by itself, about half a second in all. Only the whole orb moves
 * (its scale) and the bloom behind it; its drawing never does. Delight only: nothing else happens
 * on the click.
 */

/** The orb at the top of the reaction: a little larger, its bloom fully up. */
export const NOTICED = { scale: 1.08, glow: 1 } as const;

/** Up to the noticed look, quick. */
export const NOTICE_RISE_MS = 150;
/** Back to rest, slower, so it settles rather than snaps. */
export const NOTICE_SETTLE_MS = 350;
export const NOTICE_MS = NOTICE_RISE_MS + NOTICE_SETTLE_MS;

const easeOutCubic = (x: number) => 1 - (1 - x) ** 3;
const easeInOutCubic = (x: number) =>
  x < 0.5 ? 4 * x ** 3 : 1 - (-2 * x + 2) ** 3 / 2;

/** How far into the reaction the orb is at `t` ms after it started: 0 at rest, 1 fully noticed. */
export function noticeLevel(t: number): number {
  if (t <= 0 || t >= NOTICE_MS) return 0;
  if (t < NOTICE_RISE_MS) return easeOutCubic(t / NOTICE_RISE_MS);
  return 1 - easeInOutCubic((t - NOTICE_RISE_MS) / NOTICE_SETTLE_MS);
}

/**
 * Where a click `t` ms into a reaction picks it up: still rising, it carries on; settling, it goes
 * back to the point on the rise at the level the orb is at now, so the orb swells again from where
 * it is. It never jumps, and two clicks never add up to a bigger reaction.
 */
export function noticeAgain(t: number): number {
  if (t < NOTICE_RISE_MS) return Math.max(t, 0);
  if (t >= NOTICE_MS) return 0;
  const level = noticeLevel(t);
  return NOTICE_RISE_MS * (1 - Math.cbrt(1 - level));
}

/** The orb's look at a level of the reaction, between rest and noticed. */
export function noticeLook(level: number): { scale: number; glow: number } {
  const mix = (from: number, to: number) => from + (to - from) * level;
  return { scale: mix(1, NOTICED.scale), glow: mix(0, NOTICED.glow) };
}

/** The look of the orb at rest, as custom properties on its box. */
export function restingLook(): Record<string, string> {
  return lookProperties(noticeLook(0));
}

function lookProperties(look: ReturnType<typeof noticeLook>) {
  return {
    "--orb-glow": String(look.glow),
    "--orb-scale": String(look.scale),
  };
}

/**
 * Makes a click on `box` give the reaction, and returns what stops listening. Under reduced motion a
 * click does nothing.
 */
export function noticeOnClick(box: HTMLElement): () => void {
  // The document's own timeline, which runs as the animations do: a page that holds its clock
  // still (the workbench's) must not leave the orb noticing for ever.
  const now = () =>
    Number(box.ownerDocument.timeline?.currentTime ?? performance.now());
  let start = 0;
  let frame = 0;

  const draw = (level: number) => {
    for (const [name, value] of Object.entries(
      lookProperties(noticeLook(level)),
    ))
      box.style.setProperty(name, value);
  };

  const tick = () => {
    const t = now() - start;
    if (t >= NOTICE_MS) {
      draw(0);
      frame = 0;
      return;
    }
    draw(noticeLevel(t));
    frame = requestAnimationFrame(tick);
  };

  const onClick = () => {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return;
    const at = now();
    if (frame) {
      start = at - noticeAgain(at - start);
      return;
    }
    start = at;
    frame = requestAnimationFrame(tick);
  };

  box.addEventListener("click", onClick);
  return () => {
    box.removeEventListener("click", onClick);
    if (frame) cancelAnimationFrame(frame);
  };
}
