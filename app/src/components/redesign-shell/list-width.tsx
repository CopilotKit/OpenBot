import { type CSSProperties, type ReactNode, useState } from "react";
import { useDevicePreference } from "@/lib/sidebar-layout/device";
import { ResizeGrip } from "./resize-grip";
import { LIST_ID } from "./shell-state";

/**
 * THE LIST'S WIDTH, dragged on its right edge and remembered on this device, as today's sidebar's
 * edge was (`components/ui/sidebar.tsx`, `SidebarRail`). Until it is dragged the list is the design's
 * `--threadWidth`, `clamp(256px, 25vw - 50px, 320px)` (shell.css `--shell-list`), which follows the
 * window. Dragged, it keeps the width asked for, between:
 *
 * - `LIST_MIN`: the design's narrowest list, 256px. Narrower, a row's title, time and tools no longer
 *   fit the row the design draws.
 * - `LIST_MAX`: today's widest sidebar, 480px, past which a list stops being a column beside the work
 *   and becomes the work; and never more than `LIST_SHARE` of the window, which zooming in makes
 *   fewer pixels wide. The design's 320px is where its default stops growing, not a limit on a person.
 */
export const LIST_MIN = 256;
export const LIST_MAX = 480;
export const LIST_SHARE = 0.4;
/** The device preference it is kept under (lib/sidebar-layout/device.ts). */
export const LIST_WIDTH_KEY = "list-width";

/** A width asked for, held between the list's narrowest and widest in a window `windowWidth` wide. */
export function listWidth(asked: number, windowWidth: number): number {
  const widest = Math.max(
    LIST_MIN,
    Math.min(LIST_MAX, Math.floor(windowWidth * LIST_SHARE)),
  );
  return Math.round(Math.min(widest, Math.max(LIST_MIN, asked)));
}

/** A kept width within bounds, or none: a value of the wrong shape, or out of bounds, is the default. */
function keptWidth(stored: unknown): number | null | undefined {
  if (stored === null) return null;
  return typeof stored === "number" &&
    Number.isFinite(stored) &&
    stored >= LIST_MIN &&
    stored <= LIST_MAX
    ? stored
    : undefined;
}

/** The list's column: the one element the list or Settings' navigation draws as it. */
const column = () =>
  document.getElementById(LIST_ID)?.firstElementChild as HTMLElement | null;

/**
 * The list's width as the frame draws it, and its grip. `style` sets `--shell-list` on the frame
 * while a width is kept or dragged, held to the window by CSS as the window resizes or zooms; with
 * none, the design's own. Every column drawn at the list's width (Settings' navigation too) follows.
 */
export function useListWidth(): {
  style: CSSProperties | undefined;
  grip: (shown: boolean) => ReactNode;
} {
  const [kept, keep] = useDevicePreference<number | null>(
    LIST_WIDTH_KEY,
    null,
    keptWidth,
  );
  // While a drag moves, drawn at once and kept only when it is let go.
  const [dragged, setDragged] = useState<number | null>(null);
  const width = dragged ?? kept;
  const style =
    width === null
      ? undefined
      : ({
          "--shell-list": `clamp(${LIST_MIN}px, ${width}px, ${LIST_SHARE * 100}vw)`,
        } as CSSProperties);
  const grip = (shown: boolean) =>
    shown ? (
      <ResizeGrip
        at={(clientX) => {
          const list = column();
          if (!list) return clientX;
          return clientX - list.getBoundingClientRect().left;
        }}
        className="shell-list-grip"
        controls={LIST_ID}
        label="Toggle wider list"
        now={() => column()?.offsetWidth ?? LIST_MIN}
        settle={(asked) => {
          setDragged(null);
          keep(listWidth(asked, window.innerWidth));
        }}
        size={(asked) => setDragged(listWidth(asked, window.innerWidth))}
        toggle={() => {
          setDragged(null);
          keep(kept === null ? listWidth(LIST_MAX, window.innerWidth) : null);
        }}
        widens="ArrowRight"
      />
    ) : null;
  return { style, grip };
}
