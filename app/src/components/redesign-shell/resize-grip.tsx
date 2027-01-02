import { useRef } from "react";

/**
 * THE FRAME'S ONE RESIZE GRIP, on the side panel's left edge and on the subthread list's right edge:
 * drag it to resize, click it to switch between a wide column and the default, or press the arrow
 * keys for 32px at a time. Drawn as the design's `#panelSize`: a 24px hit area over the edge with a
 * 3px by 34px bar in it (panel.css `.side-panel-grip`).
 *
 * A drag of less than 3px is a click. While it is dragged the width follows the pointer (`size`);
 * let go, it is kept (`settle`, where the column remembers its width).
 */
export function ResizeGrip({
  label,
  controls,
  className,
  widens,
  at,
  size,
  settle,
  toggle,
  now,
}: {
  label: string;
  /** The id of the column it resizes. */
  controls: string;
  className?: string;
  /** The arrow key that makes the column wider: → for a column on the left, ← for one on the right. */
  widens: "ArrowLeft" | "ArrowRight";
  /** The width a pointer at `clientX` asks for. */
  at: (clientX: number) => number;
  /** Draw the column at the width asked for (held to its bounds by the column). */
  size: (asked: number) => void;
  /** Keep the width asked for, once a drag or a key has settled on it. */
  settle?: (asked: number) => void;
  /** A click: the wide column, or back to the default. */
  toggle: () => void;
  /** The column's width now, for the keys. */
  now: () => number;
}) {
  const origin = useRef(0);
  const dragged = useRef(false);
  const last = useRef<number | null>(null);
  return (
    <button
      aria-controls={controls}
      aria-label={label}
      className={className ? `side-panel-grip ${className}` : "side-panel-grip"}
      onClick={(event) => {
        if (dragged.current && event.detail) return;
        toggle();
      }}
      onKeyDown={(event) => {
        if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
        event.preventDefault();
        const asked = now() + (event.key === widens ? 32 : -32);
        size(asked);
        settle?.(asked);
      }}
      onPointerDown={(event) => {
        origin.current = event.clientX;
        dragged.current = false;
        last.current = null;
        event.currentTarget.setPointerCapture(event.pointerId);
      }}
      onPointerMove={(event) => {
        if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
        if (Math.abs(event.clientX - origin.current) < 3) return;
        dragged.current = true;
        last.current = at(event.clientX);
        size(last.current);
      }}
      onPointerUp={() => {
        if (dragged.current && last.current !== null) settle?.(last.current);
      }}
      title="Drag to resize or click to toggle width"
      type="button"
    />
  );
}
