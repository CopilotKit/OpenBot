import { type ReactNode, useCallback, useMemo, useState } from "react";

/**
 * Keep every control, Bot name and group member in the page. Tab, find, group aria-controls and
 * the rail's drag all need the real rows in order. The expensive part of a long list is the SVG
 * inside each orb. In a list longer than a page, one observer draws only the orbs near the view.
 * Rows keep their size, including their full hit targets, whether the drawing is there or not.
 */
export function useOrbWindow(count: number) {
  const long = count > 100;
  return useMemo(() => {
    if (!long || typeof IntersectionObserver === "undefined") return;
    const draw = new WeakMap<Element, (near: boolean) => void>();
    let observer: IntersectionObserver | undefined;
    return (slot: HTMLElement, show: (near: boolean) => void) => {
      observer ??= new IntersectionObserver(
        (entries) => {
          for (const entry of entries)
            draw.get(entry.target)?.(entry.isIntersecting);
        },
        {
          // On the desktop the list scrolls. On a phone it is the panel's body.
          root: slot.closest(".rail-list, .side-panel-body"),
          rootMargin: "720px 0px",
        },
      );
      draw.set(slot, show);
      observer.observe(slot);
      return () => {
        observer?.unobserve(slot);
        draw.delete(slot);
      };
    };
  }, [long]);
}

export type OrbWindow = ReturnType<typeof useOrbWindow>;

export function RailOrb({
  children,
  className,
  watch,
}: {
  children: ReactNode;
  className: string;
  watch: OrbWindow;
}) {
  const [near, show] = useState(false);
  const attach = useCallback(
    (slot: HTMLSpanElement | null) => (slot ? watch?.(slot, show) : undefined),
    [watch],
  );
  return (
    <span
      aria-hidden="true"
      className={className}
      ref={watch ? attach : undefined}
    >
      {!watch || near ? children : null}
    </span>
  );
}
