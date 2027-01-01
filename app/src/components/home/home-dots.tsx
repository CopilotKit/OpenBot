import { type RefObject, useEffect, useRef } from "react";
import { HOME_RINGS } from "@/lib/home-dots";

/**
 * THE NEW DESIGN'S HOME FIELD: two sparse rings of dots round Home's message box (the design's
 * `#homeField`), in place of today's orb field. It covers `holder` (the page, which doesn't scroll)
 * and follows the message box inside `area` wherever the layout and a scroll put it, as the design's
 * `placeField` does. The rings turn slowly where motion is allowed; with less transparency or more
 * contrast asked for, there is none (home-dots.css). Decorative: hidden from a screen reader.
 */
export function HomeDots({
  holder,
  area,
}: {
  holder: RefObject<HTMLElement | null>;
  area: RefObject<HTMLElement | null>;
}) {
  const field = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = field.current;
    const page = holder.current;
    const inside = area.current;
    if (!el || !page || !inside) return;
    const box = () =>
      inside.querySelector<HTMLElement>('[data-slot="composer"]') ?? inside;
    const place = () => {
      const composer = box().getBoundingClientRect();
      const frame = el.getBoundingClientRect();
      el.style.setProperty("--field-width", `${composer.width}px`);
      el.style.setProperty("--field-box", `${composer.height}px`);
      el.style.setProperty(
        "--field-center",
        `${composer.top - frame.top + composer.height / 2}px`,
      );
      el.toggleAttribute("data-placed", composer.width > 0);
    };
    const sizes = new ResizeObserver(place);
    sizes.observe(page);
    sizes.observe(inside);
    sizes.observe(box());
    // A scroll inside the page moves the box, not the field.
    page.addEventListener("scroll", place, { capture: true, passive: true });
    place();
    return () => {
      sizes.disconnect();
      page.removeEventListener("scroll", place, { capture: true });
    };
  }, [holder, area]);

  return (
    <div
      aria-hidden="true"
      className="home-dots"
      data-slot="home-dots"
      ref={field}
    >
      <svg aria-hidden="true" focusable="false" viewBox="0 0 1000 1000">
        {HOME_RINGS.map((ring, k) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: two fixed rings, inner then outer.
          <g key={k}>
            {ring.map((dot) => (
              <circle
                cx={dot.x}
                cy={dot.y}
                key={`${dot.x},${dot.y}`}
                opacity={dot.opacity}
                r={dot.r}
              />
            ))}
          </g>
        ))}
      </svg>
    </div>
  );
}
