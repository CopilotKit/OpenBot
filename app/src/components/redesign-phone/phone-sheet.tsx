import { Drawer } from "@base-ui/react/drawer";
import { animate } from "motion";
import {
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
} from "react";
import { suppressRelease } from "@/lib/phone/suppress-release";
import { cn } from "@/lib/utils";

/**
 * A SHEET FROM THE BOTTOM OF A PHONE: a row's options, a message's options, a short form.
 *
 * Base UI's Drawer gives it the dialog: the role and name, the focus trap, Escape and a press outside
 * to close, focus back to where it came from. Pulling it down closes it, from its header only: the
 * body scrolls as ever (the design's rule, "Only the header accepts a pull to dismiss"). Base UI's own
 * swipe is switched off (`data-base-ui-swipe-ignore`) because its distance to close can't be set, and
 * the design's is exact (prototype phoneGestures.start, 20585-20651):
 *
 * - the pull starts after 7px down and 1.35 times more down than across; more than 8px across first,
 *   or 7px up, and it is not a pull;
 * - it closes at clamp(60px, 29% of the sheet's height, 122px), or past 36px faster than 640px/s, and
 *   never when the finger moves back up faster than 480px/s; a speed counts only if the finger moved
 *   in the last 95ms;
 * - the backdrop fades as it goes (1 - distance / limit x 0.45, at least 0.1);
 * - let go short of that, it springs back (stiffness 750, damping 52, mass 0.86), and a second pull
 *   catches it on the way.
 */

/** How far a pull must go to close a sheet this tall (px). */
export function pullLimit(height: number): number {
  return Math.min(122, Math.max(60, height * 0.29));
}

/** The backdrop's strength at this pull. */
export function pullShade(position: number, limit: number): number {
  return Math.min(1, Math.max(0.1, 1 - (position / limit) * 0.45));
}

/** Whether a pull let go here, at this speed (px/s, down is positive), closes the sheet. */
export function pullCloses(
  position: number,
  limit: number,
  speed: number,
): boolean {
  return (position >= limit || (position > 36 && speed > 640)) && speed > -480;
}

export const PULL_SPRING = { stiffness: 750, damping: 52, mass: 0.86 };

export type PhoneSheetProps = {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** The sheet's name, said by a screen reader; also its heading unless `header` replaces it. */
  title: string;
  /** What the header shows in place of the title (a row's preview, for one). */
  header?: ReactNode;
  /** Controls at the header's end (Close, an action). */
  actions?: ReactNode;
  /** A list of options (a denser glass, 8px sides) or a form (21px sides). */
  kind?: "menu" | "form";
  /** Where focus goes when the sheet closes; by default the control that opened it. */
  finalFocus?: RefObject<HTMLElement | null>;
  className?: string;
  children: ReactNode;
};

export function PhoneSheet({
  open,
  onOpenChange,
  title,
  header,
  actions,
  kind = "menu",
  finalFocus,
  className,
  children,
}: PhoneSheetProps) {
  const popup = useRef<HTMLDivElement | null>(null);
  const backdrop = useRef<HTMLDivElement | null>(null);
  const settling = useRef<{ stop: () => void } | null>(null);
  const offset = useRef(0);

  const place = useCallback((position: number, limit: number) => {
    offset.current = position;
    const el = popup.current;
    if (!el) return;
    el.style.translate = position ? `0 ${position}px` : "";
    backdrop.current?.style.setProperty(
      "--phone-sheet-shade",
      String(pullShade(position, limit)),
    );
  }, []);

  const restore = useCallback(() => {
    settling.current?.stop();
    settling.current = null;
    offset.current = 0;
    popup.current?.style.removeProperty("translate");
    popup.current?.removeAttribute("data-pulling");
    backdrop.current?.removeAttribute("data-pulling");
    backdrop.current?.style.removeProperty("--phone-sheet-shade");
  }, []);

  // A sheet opens where it should, whatever the last one was left at.
  useEffect(() => {
    if (open) restore();
  }, [open, restore]);

  const onHeaderPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const el = popup.current;
      if (
        !el ||
        !open ||
        !event.isPrimary ||
        event.pointerType !== "touch" ||
        event.button !== 0 ||
        (event.target as Element).closest(
          "a,button,summary,textarea,input,select,[contenteditable]",
        ) ||
        Math.abs((window.visualViewport?.scale ?? 1) - 1) > 0.02
      )
        return;
      const reduce = window.matchMedia(
        "(prefers-reduced-motion: reduce)",
      ).matches;
      // A second pull catches a sheet still springing back.
      const initial = settling.current ? offset.current : 0;
      settling.current?.stop();
      settling.current = null;
      if (!initial) restore();
      const id = event.pointerId;
      const x = event.clientX;
      const y = event.clientY;
      const limit = pullLimit(el.offsetHeight);
      let active = false;
      let position = initial;
      let speed = 0;
      let last = 0;
      let time = event.timeStamp;
      const abort = new AbortController();
      const options = { capture: true, passive: true, signal: abort.signal };

      const springBack = (from: number, velocity: number) => {
        if (from < 1 || reduce || !el.isConnected) {
          restore();
          return;
        }
        const run = animate(from, 0, {
          type: "spring",
          ...PULL_SPRING,
          velocity: Math.min(320, Math.max(-900, velocity)),
          onUpdate: (value) => {
            if (value < 0.5) return;
            place(value, limit);
          },
          onComplete: restore,
        });
        settling.current = { stop: () => run.stop() };
      };

      const finish = (ev?: PointerEvent) => {
        if (ev && ev.pointerId !== id) return;
        abort.abort();
        if (!active) {
          if (initial) springBack(initial, 0);
          return;
        }
        if (ev?.type === "pointerup") suppressRelease(true);
        if (!ev || ev.type !== "pointerup" || ev.timeStamp - time > 95)
          speed = 0;
        const done =
          ev?.type === "pointerup" && pullCloses(position, limit, speed);
        if (done) {
          // Keep the live offset through the exit; the next open starts clean.
          onOpenChange(false);
          return;
        }
        springBack(position, speed);
      };

      const move = (ev: PointerEvent) => {
        if (ev.pointerId !== id) return;
        const d = ev.clientY - y;
        const other = Math.abs(ev.clientX - x);
        if (!active) {
          if ((other > 8 && other > Math.abs(d)) || (d < -7 && !initial))
            return finish();
          if (Math.abs(d) < 7 || Math.abs(d) < other * 1.35) return;
          active = true;
          el.setAttribute("data-pulling", "");
          backdrop.current?.setAttribute("data-pulling", "");
        }
        if (other > Math.max(72, d)) return finish();
        const dt = ev.timeStamp - time;
        if (dt > 0) {
          speed = (1000 * (d - last)) / dt;
          time = ev.timeStamp;
          last = d;
        }
        position = Math.max(0, initial + d);
        place(position, limit);
      };
      const cancel = () => finish();

      window.addEventListener("pointermove", move, options);
      for (const type of ["pointerup", "pointercancel"] as const)
        window.addEventListener(type, finish, options);
      el.addEventListener("lostpointercapture", cancel, options);
      for (const type of ["resize", "pagehide", "keydown"] as const)
        window.addEventListener(type, cancel, options);
      // A second finger ends the pull; the first finger's own press already started it.
      window.addEventListener(
        "pointerdown",
        (ev) => {
          if (ev.pointerId !== id) cancel();
        },
        options,
      );
      window.addEventListener("blur", cancel, { signal: abort.signal });
      document.addEventListener("visibilitychange", cancel, options);
    },
    [open, onOpenChange, place, restore],
  );

  return (
    <Drawer.Root
      open={open}
      onOpenChange={(next) => onOpenChange(next)}
      swipeDirection="down"
    >
      <Drawer.Portal>
        <Drawer.Backdrop ref={backdrop} className="phone-sheet-backdrop" />
        <Drawer.Popup
          ref={popup}
          className={cn("phone-sheet", className)}
          data-kind={kind}
          data-base-ui-swipe-ignore=""
          finalFocus={finalFocus}
        >
          <div
            className="phone-sheet-head"
            data-phone-sheet-head=""
            onPointerDown={onHeaderPointerDown}
          >
            {header ?? (
              <Drawer.Title className="phone-sheet-title">{title}</Drawer.Title>
            )}
            {header ? (
              <Drawer.Title className="sr-only">{title}</Drawer.Title>
            ) : null}
            {actions ? (
              <div className="phone-sheet-actions">{actions}</div>
            ) : null}
          </div>
          <div className="phone-sheet-body">{children}</div>
        </Drawer.Popup>
      </Drawer.Portal>
    </Drawer.Root>
  );
}
