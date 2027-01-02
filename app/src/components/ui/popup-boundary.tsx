"use client";

import {
  createContext,
  type ReactNode,
  type RefObject,
  useContext,
  useMemo,
} from "react";

/**
 * WHERE A POPUP OPENED INSIDE A PART OF THE PAGE MAY BE DRAWN: across that part, side to side, and
 * anywhere in the window top to bottom.
 *
 * Base UI places a popup inside its `collisionBoundary`, the window by default: it flips the popup
 * to the trigger's other end when it would cross the boundary's side, and shifts it in when neither
 * end fits (https://base-ui.com/react/components/popover, Positioner: `collisionBoundary`,
 * `collisionAvoidance`). The message box's popups, placed against the window alone, hung past the
 * box's side on a wide window. Inside a `PopupBoundary`, the popover, menu and combobox primitives
 * take the part's own sides as that boundary, so every popup opened in it keeps to them with the
 * same flip and shift, and a popup that names its own `collisionBoundary` keeps that one.
 *
 * The boundary is a rectangle read each time the popup is placed (Floating UI reads a rectangle
 * boundary's `x`, `y`, `width` and `height` as it places), so it follows the part as the window
 * resizes. Top to bottom it is the window, so a popup above or below the part is never pushed over
 * it. With no part drawn it is the window itself, as Base UI's own default.
 */
export interface PopupRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

const PopupBoundaryContext = createContext<PopupRect | undefined>(undefined);

/** The sides `part()` has, read as the popup is placed, with the window's top and foot. */
export function acrossOf(part: () => Element | null | undefined): PopupRect {
  const sides = () => {
    const drawn = part()?.getBoundingClientRect();
    return drawn && drawn.width > 0
      ? { x: drawn.left, width: drawn.width }
      : { x: 0, width: window.innerWidth };
  };
  return {
    get x() {
      return sides().x;
    },
    get y() {
      return 0;
    },
    get width() {
      return sides().width;
    },
    get height() {
      return window.innerHeight;
    },
  };
}

/**
 * Every popup opened inside `children` keeps to the sides of the element in `holder` that matches
 * `select`, or of `holder` itself with no `select`.
 */
export function PopupBoundary({
  holder,
  select,
  children,
}: {
  holder: RefObject<HTMLElement | null>;
  select?: string;
  children: ReactNode;
}) {
  const boundary = useMemo(
    () =>
      acrossOf(() =>
        select ? holder.current?.querySelector(select) : holder.current,
      ),
    [holder, select],
  );
  return (
    <PopupBoundaryContext.Provider value={boundary}>
      {children}
    </PopupBoundaryContext.Provider>
  );
}

/** The boundary a popup here keeps to, or Base UI's own (the window's) outside a `PopupBoundary`. */
export function usePopupBoundary(): PopupRect | undefined {
  return useContext(PopupBoundaryContext);
}
