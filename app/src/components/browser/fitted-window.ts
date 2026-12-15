import { type RefObject, useLayoutEffect, useState } from "react";

/** What `fittedWidth` works from, every number measured from what is on screen at the frame's current width. */
export type FitMeasure = {
  /** The space the frame has: its width and height inside its padding. */
  space: { width: number; height: number };
  /** The frame's width. */
  frameWidth: number;
  /** The page's width: the browser's page spans it, at the browser's shape. Less than `frameWidth` by a border. */
  pageWidth: number;
  /** How much of the frame's height has to fit the space, the page's included. Everything else in it is bars. */
  fittedHeight: number;
};

/**
 * The frame's width at which its page, drawn at `ratio` (width over height), fills it and the part that has to fit
 * (`fittedHeight`) fits the space: as wide as the space allows while the bars above and below the page still fit its
 * height. The bars are what the frame holds besides the page, measured at its current width; they don't scale with it.
 *
 * `minWidth` is a floor, never wider than the space. Fitting a short space can otherwise spiral: a narrower frame wraps
 * more of what is above and below its page, which takes more height and narrows it again, until the page is too small
 * to use. Narrowing only ever wraps more, so the width settles rather than flipping between two; the floor stops it
 * settling too small, and the space scrolls instead.
 *
 * `largestPage` is the widest the page can be drawn without stretching its picture, in CSS pixels (`sharpPageWidth`).
 * A space wider than that gets a page exactly that wide, not rounded: a page a fraction of a pixel off its picture
 * has every pixel of it resampled, which blurs every letter (a 1% stretch did, measured 4 Dec 2026).
 */
export function fittedWidth(
  { space, frameWidth, pageWidth, fittedHeight }: FitMeasure,
  ratio: number,
  minWidth = 0,
  largestPage = Number.POSITIVE_INFINITY,
): number {
  const beside = frameWidth - pageWidth;
  const bars = fittedHeight - pageWidth / ratio;
  const page = Math.min(space.width - beside, (space.height - bars) * ratio);
  const floor = Math.min(minWidth, Math.floor(space.width));
  if (page >= largestPage) return Math.max(floor, largestPage + beside);
  return Math.max(0, floor, Math.floor(page + beside));
}

/**
 * The widest a live screen's page can be drawn without stretching its picture, in CSS pixels: the picture's own width,
 * `sharpest` device pixels, over the display's pixel ratio. 1280 on a display at 2, 1163.6 at 2.2 (a Mac's display
 * zoomed to 110%).
 *
 * The screen is drawn one picture pixel to one display pixel only at exactly this width. Wider, the browser stretches
 * every picture to fill it: on a display at 2 a window 1294 pixels wide stretched 2560 to 2588, 1.1%, which was enough
 * to blur every letter of the Bot's page (the screen read as low resolution, reported 4 Dec 2026). Narrower is fine:
 * the computer then sends pictures of the size the page is drawn at (`view-size`).
 */
export function sharpPageWidth(
  sharpest: number,
  pixelRatio = typeof window === "undefined" ? 1 : window.devicePixelRatio,
): number {
  return sharpest / (pixelRatio > 0 ? pixelRatio : 1);
}

/** Call `onChange` whenever the display's pixel ratio changes (a window moved to another display, or zoomed). */
function watchPixelRatio(onChange: () => void): () => void {
  if (typeof window === "undefined" || !window.matchMedia) return () => {};
  let query: MediaQueryList | null = null;
  const changed = () => {
    listen();
    onChange();
  };
  const listen = () => {
    query?.removeEventListener("change", changed);
    query = window.matchMedia(`(resolution: ${window.devicePixelRatio}dppx)`);
    query.addEventListener("change", changed);
  };
  listen();
  return () => query?.removeEventListener("change", changed);
}

/**
 * A window's laid-out width and height to the fraction of a pixel, before transforms: its computed size, its border
 * included (the app's boxes are all `border-box`). `offsetWidth` and `offsetHeight` round to whole pixels, and its page
 * is rarely a whole number of pixels tall (its width over the page's shape). The bars worked out from a rounded height
 * were off by up to half a pixel, a little differently at each width, and in WebKit the window could flip between two
 * widths a pixel apart for good, never coming to rest.
 */
function laidOut(element: HTMLElement): { width: number; height: number } {
  const style = getComputedStyle(element);
  const width = Number.parseFloat(style.width);
  const height = Number.parseFloat(style.height);
  return {
    width: Number.isFinite(width) ? width : element.offsetWidth,
    height: Number.isFinite(height) ? height : element.offsetHeight,
  };
}

/**
 * The width at which a browser window shows its whole page with nothing blank inside it (`fittedWidth`).
 *
 * The browser behind the window has a fixed shape (`ratio`), so its page is drawn at that shape. A window that simply
 * took the space it was given left a blank band under the page, or beside it, in any space of another shape. Here the
 * window is as wide as `area` allows while it still fits `area`'s height, so the page fills the window and whatever
 * space is left is outside it.
 *
 * `frame` is what is sized. By default it is the window itself: its page spans its full inner width, and the rest of
 * its height is its bars (tabs, toolbar, a notice, a status bar). `page` names the window inside a larger frame (a
 * column with a heading above the window), and the frame then has to fit only down to the window's bottom edge.
 * `below` is a part of the frame under the window that takes whatever height is left: it counts only at its CSS
 * `min-height`, so how much it holds never changes the window's size. Everything is measured rather than assumed,
 * because what the bars hold changes and a toolbar wraps on a narrow screen (and per openbot-screen-layout, a size is
 * measured, never taken from a Tailwind token).
 *
 * Undefined until the first measurement, and where nothing is laid out (a test's DOM), so the frame falls back to its
 * full width there. `shown` says whether the window is drawn at all, so measuring starts when it appears.
 */
export function useFittedWidth(
  area: RefObject<HTMLElement | null>,
  frame: RefObject<HTMLElement | null>,
  ratio: number,
  {
    shown = true,
    minWidth = 0,
    page,
    below,
    sharpest,
  }: {
    shown?: boolean;
    minWidth?: number;
    page?: RefObject<HTMLElement | null>;
    below?: RefObject<HTMLElement | null>;
    /** The width of the sharpest picture the page is drawn from, in device pixels: the page is never wider than that draws 1:1 (`sharpPageWidth`). */
    sharpest?: number;
  } = {},
): number | undefined {
  const [width, setWidth] = useState<number>();
  useLayoutEffect(() => {
    const outer = area.current;
    const inner = frame.current;
    if (!shown || !outer || !inner || typeof ResizeObserver === "undefined")
      return;
    const fit = () => {
      // The window the page fills: the frame itself, unless it is a column with the window inside it.
      const browser = page?.current ?? inner;
      const style = getComputedStyle(outer);
      const space = {
        width:
          outer.clientWidth -
          Number.parseFloat(style.paddingLeft) -
          Number.parseFloat(style.paddingRight),
        height:
          outer.clientHeight -
          Number.parseFloat(style.paddingTop) -
          Number.parseFloat(style.paddingBottom),
      };
      if (space.width <= 0 || space.height <= 0 || browser.clientWidth <= 0)
        return;
      const box = laidOut(inner);
      let fittedHeight = box.height;
      if (browser !== inner) {
        const top = inner.getBoundingClientRect().top;
        const bottom = browser.getBoundingClientRect().bottom;
        fittedHeight = bottom - top;
        const under = below?.current;
        if (under)
          fittedHeight +=
            under.getBoundingClientRect().top -
            bottom +
            (Number.parseFloat(getComputedStyle(under).minHeight) || 0);
      }
      const next = fittedWidth(
        {
          space,
          frameWidth: box.width,
          pageWidth: browser.clientWidth,
          fittedHeight,
        },
        ratio,
        minWidth,
        sharpest === undefined ? undefined : sharpPageWidth(sharpest),
      );
      setWidth((current) => (current === next ? current : next));
    };
    const observer = new ResizeObserver(fit);
    // The window and what is under it too: in a frame of fixed height, a notice in the window changes only those.
    for (const element of [outer, inner, page?.current, below?.current])
      if (element) observer.observe(element);
    // A display of another pixel ratio changes how wide the page can be drawn 1:1, and no size on the page with it.
    const unwatch = sharpest === undefined ? () => {} : watchPixelRatio(fit);
    fit();
    return () => {
      observer.disconnect();
      unwatch();
    };
  }, [area, frame, ratio, shown, minWidth, page, below, sharpest]);
  return width;
}

/**
 * The height a browser window takes when it spans the whole width of `area`, its page at `ratio` (width over height)
 * and its bars as they are now: as tall as it can ever be there. A space taller than this only holds blank under it.
 *
 * For a space given the height left over (a phone, where the window takes the full width and is still shorter than
 * what is left): the space is held to this height, so what comes after the window sits right under it. Measured, as
 * `useFittedWidth` is; undefined until the first measurement.
 */
export function useFullWidthHeight(
  area: RefObject<HTMLElement | null>,
  frame: RefObject<HTMLElement | null>,
  ratio: number,
  { shown = true, sharpest }: { shown?: boolean; sharpest?: number } = {},
): number | undefined {
  const [height, setHeight] = useState<number>();
  useLayoutEffect(() => {
    const outer = area.current;
    const inner = frame.current;
    if (!shown || !outer || !inner || typeof ResizeObserver === "undefined")
      return;
    const measure = () => {
      const style = getComputedStyle(outer);
      const spaceWidth =
        outer.clientWidth -
        Number.parseFloat(style.paddingLeft) -
        Number.parseFloat(style.paddingRight);
      if (spaceWidth <= 0 || inner.clientWidth <= 0) return;
      // The page spans the window's inner width; the window's border is beside it and its bars above it.
      const box = laidOut(inner);
      const beside = box.width - inner.clientWidth;
      const bars = box.height - inner.clientWidth / ratio;
      // No wider than its page can be drawn 1:1 (`useFittedWidth`), so no taller either.
      const pageWidth = Math.min(
        spaceWidth - beside,
        sharpest === undefined
          ? Number.POSITIVE_INFINITY
          : sharpPageWidth(sharpest),
      );
      const next = Math.ceil(pageWidth / ratio + bars);
      setHeight((current) => (current === next ? current : next));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(outer);
    observer.observe(inner);
    const unwatch =
      sharpest === undefined ? () => {} : watchPixelRatio(measure);
    measure();
    return () => {
      observer.disconnect();
      unwatch();
    };
  }, [area, frame, ratio, shown, sharpest]);
  return height;
}
