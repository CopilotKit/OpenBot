import type { Page } from "playwright-core";

/**
 * Each button or link at the top of a region whose box covers the words of a title there, as
 * `"<button>" over "<title>"`: empty when every head's title shows clear of its buttons.
 *
 * A title is measured by its own words as drawn, not its box: a title's box can run the whole row,
 * and a truncated title's hidden words are cut to what its clipping boxes show (an ellipsis's). A
 * button inside the title, or the title inside a button, is the title's own, not over it.
 *
 * Point it at any head: `scope` is the region (the new design's page column by default; the
 * Settings frame, a side panel, a dialog), and `band` how far down from its top a head reaches.
 */
export function headOverlaps(
  page: Page,
  {
    scope = ".shell-main",
    band = 80,
    titles = "h1, h2, #pageHeading, [data-slot=page-title]",
  }: { scope?: string; band?: number; titles?: string } = {},
): Promise<string[]> {
  return page.evaluate(
    ({ scope, band, titles: titleSelector }) => {
      const region = document.querySelector(scope);
      if (!region) return [`no ${scope}`];
      const bottom = region.getBoundingClientRect().top + band;
      const shows = (element: Element) => {
        const box = element.getBoundingClientRect();
        const css = getComputedStyle(element);
        return (
          box.width > 0 &&
          box.height > 0 &&
          box.top < bottom &&
          css.visibility !== "hidden" &&
          Number(css.opacity) > 0
        );
      };
      const buttons = [...region.querySelectorAll("button, a[href]")].filter(
        shows,
      );
      const titles = [...region.querySelectorAll(titleSelector)].filter(shows);
      const named = (element: Element) =>
        element.getAttribute("aria-label") ||
        element.textContent?.trim().slice(0, 30) ||
        element.localName;
      /** The part of a text's box that shows: cut to every box above it that clips. */
      const shown = (text: Text) => {
        const words = document.createRange();
        words.selectNodeContents(text);
        return [...words.getClientRects()].flatMap((box) => {
          let [left, top, right, under] = [
            box.left,
            box.top,
            box.right,
            box.bottom,
          ];
          for (
            let above = text.parentElement;
            above && above !== region;
            above = above.parentElement
          ) {
            if (getComputedStyle(above).overflowX === "visible") continue;
            const clip = above.getBoundingClientRect();
            left = Math.max(left, clip.left);
            top = Math.max(top, clip.top);
            right = Math.min(right, clip.right);
            under = Math.min(under, clip.bottom);
          }
          return right - left > 0 && under - top > 0
            ? [{ left, top, right, bottom: under }]
            : [];
        });
      };
      const out: string[] = [];
      for (const title of titles) {
        const texts: Text[] = [];
        const walk = document.createTreeWalker(title, NodeFilter.SHOW_TEXT);
        for (let node = walk.nextNode(); node; node = walk.nextNode())
          texts.push(node as Text);
        const boxes = texts.flatMap(shown);
        for (const button of buttons) {
          if (button.contains(title) || title.contains(button)) continue;
          const by = button.getBoundingClientRect();
          const hit = boxes.some(
            (box) =>
              Math.min(box.right, by.right) - Math.max(box.left, by.left) >
                0.5 &&
              Math.min(box.bottom, by.bottom) - Math.max(box.top, by.top) > 0.5,
          );
          if (hit) out.push(`"${named(button)}" over "${named(title)}"`);
        }
      }
      return out;
    },
    { scope, band, titles },
  );
}
