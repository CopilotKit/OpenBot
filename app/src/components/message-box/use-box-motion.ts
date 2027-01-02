import { type RefObject, useLayoutEffect } from "react";
import { EASE_OUT } from "@/lib/motion";

type Place = "home" | "conversation";
type Position = {
  place: Place;
  bounds: DOMRect;
  at: number;
  viewport: number;
};

// The route replaces the page, but its one main landmark stays. Remember only the departing
// box's rectangle, never an editor, its text or its selection. A slow load opens in place.
const departing = new WeakMap<Element, Position>();
const viewportHeight = () =>
  window.visualViewport?.height ?? window.innerHeight;
const glide = "cubic-bezier(0.32, 0.72, 0, 1)";

/**
 * The prototype's dock(): move the real box and its one glass to their new resting rectangle,
 * with the transcript already laid out at the destination. The controls stay at native size.
 * A line wrapping changes the shape once. Further typing, streaming and rerenders do nothing.
 */
export function useBoxMotion(ref: RefObject<HTMLElement | null>, place: Place) {
  useLayoutEffect(() => {
    const stack = ref.current;
    const form = stack?.querySelector<HTMLElement>("form[data-glass]");
    const glass = stack?.querySelector<HTMLElement>(
      '[data-slot="message-box-glass"]',
    );
    const bar = form?.querySelector<HTMLElement>('[data-slot="composer-bar"]');
    const input = bar?.querySelector<HTMLElement>(
      '[data-slot="composer-input"]',
    );
    if (
      !stack ||
      !form?.animate ||
      !glass ||
      !bar ||
      !input ||
      typeof ResizeObserver === "undefined"
    )
      return;
    const main = stack.closest("main");
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const prior = main && departing.get(main);
    if (main) departing.delete(main);
    let active: Animation[] = [];
    const finish = () => {
      for (const animation of active) animation.cancel();
      active = [];
    };

    const move = (from: DOMRect, to: DOMRect, priorInput?: DOMRect) => {
      if (
        motion.matches ||
        stack.hasAttribute("data-question") ||
        !to.width ||
        !to.height ||
        !from.width ||
        !from.height
      )
        return;
      const dx = from.left - to.left;
      const dy = from.top - to.top;
      if (Math.abs(dx) + Math.abs(dy) + Math.abs(from.height - to.height) < 1)
        return;
      finish();
      const timing = { duration: priorInput ? 180 : 300, easing: glide };
      const rect = (bounds: DOMRect, transform: string) => ({
        transform,
        height: `${bounds.height}px`,
        width: `${bounds.width}px`,
        overflow: "clip",
      });
      const frames = [
        rect(from, `translate(${dx}px, ${dy}px)`),
        rect(to, "none"),
      ];
      const height = `${to.height}px`;
      // Reserve the final layout height. Only the two painted surfaces change shape, so the
      // overlap and the transcript's scroll anchor don't change on each frame.
      active = [
        stack.animate([{ height }, { height }], timing),
        form.animate(frames, timing),
        glass.animate(frames, timing),
      ];
      if (!priorInput) {
        // The page's usual fade would hide the first half of the move.
        for (const animation of stack
          .closest(".page-arrival")
          ?.getAnimations() ?? []) {
          if (
            animation instanceof CSSAnimation &&
            animation.animationName === "page-arrive"
          )
            animation.finish();
        }
        active.push(
          // A moving WebKit backdrop can drop the blur. As in the prototype, frost the
          // travelling box until it clears the text behind it. No extra backdrop filter.
          glass.animate(
            [
              {
                backgroundColor:
                  "color-mix(in srgb, var(--composer-face) 92%, transparent)",
              },
              { backgroundColor: "transparent" },
            ],
            { duration: timing.duration, easing: "ease-in" },
          ),
          bar.animate([{ opacity: 0.45 }, { opacity: 1 }], {
            duration: 165,
            easing: `cubic-bezier(${EASE_OUT})`,
          }),
        );
      } else {
        // Slide the first line out from between the controls before revealing the rest.
        // A clip rather than a changing line width keeps the live text from rewrapping.
        const next = input.getBoundingClientRect();
        const shift = priorInput.left - next.left;
        const right = Math.max(0, next.width - priorInput.width);
        const bottom = Math.max(0, next.height - priorInput.height);
        const start = {
          transform: `translateX(${shift}px)`,
          clipPath: `inset(0 ${right}px ${bottom}px 0)`,
        };
        active.push(
          input.animate(
            [
              start,
              { ...start, offset: 0.4 },
              { transform: "none", clipPath: "inset(0)" },
            ],
            timing,
          ),
        );
        // The controls already sit on the bottom edge. Keep them there while the top moves.
        for (const controls of bar.querySelectorAll(
          '[data-slot^="composer-bar-"]',
        )) {
          active.push(
            controls.animate(
              [{ transform: `translateY(${-dy}px)` }, { transform: "none" }],
              timing,
            ),
          );
        }
      }
    };

    let last:
      | { bounds: DOMRect; input: DOMRect; full: boolean; viewport: number }
      | undefined;
    const sizes = new ResizeObserver(() => {
      if (active.some((a) => a.playState === "running")) return;
      const bounds = form.getBoundingClientRect();
      const full = form.hasAttribute("data-full");
      const editor = input.getBoundingClientRect();
      if (
        !last &&
        prior &&
        prior.place !== place &&
        performance.now() - prior.at < 500 &&
        prior.viewport === viewportHeight()
      ) {
        move(prior.bounds, bounds);
      } else if (
        last &&
        full !== last.full &&
        last.bounds.width === bounds.width
      ) {
        move(last.bounds, bounds, last.input);
      }
      last = { bounds, full, input: editor, viewport: viewportHeight() };
    });
    sizes.observe(stack);
    // Keys, IME and popup anchors always operate on the live, settled editor.
    const settle = (event: PointerEvent | KeyboardEvent) => {
      finish();
      if (last && (!("key" in event) || event.key === "Enter")) {
        // The page can move the box without resizing it (a keyboard or the phone tabs).
        last.bounds = form.getBoundingClientRect();
        last.viewport = viewportHeight();
      }
    };
    stack.addEventListener("keydown", settle, true);
    stack.addEventListener("compositionstart", finish, true);
    stack.addEventListener("pointerdown", settle, true);
    window.visualViewport?.addEventListener("resize", finish);
    motion.addEventListener("change", finish);
    return () => {
      if (main && last && !motion.matches) {
        // Use the last painted position. At cleanup the shell may have removed the phone
        // tabs already, so measuring the departing box again would start it 38px too low.
        departing.set(main, {
          place,
          bounds: active.some((a) => a.playState === "running")
            ? form.getBoundingClientRect()
            : last.bounds,
          at: performance.now(),
          viewport: last.viewport,
        });
      }
      sizes.disconnect();
      finish();
      stack.removeEventListener("keydown", settle, true);
      stack.removeEventListener("compositionstart", finish, true);
      stack.removeEventListener("pointerdown", settle, true);
      window.visualViewport?.removeEventListener("resize", finish);
      motion.removeEventListener("change", finish);
    };
  }, [ref, place]);
}
