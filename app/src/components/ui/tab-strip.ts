import { type Ref, useCallback, useRef } from "react";

/** Room kept beside the picked tab when it is scrolled into view, so the edge's fade doesn't cover it. */
const BESIDE = 28;

/**
 * A TAB STRIP THAT DOESN'T FIT scrolls sideways (the new design's rule, redesign-page.css): this keeps
 * the picked tab in view whenever it changes or the strip is resized, marks a strip whose tabs don't
 * fit (`data-overflows`, the one that scrolls), and each edge with more tabs behind it
 * (`data-more-start`, `data-more-end`) for the fade that says so. A strip that fits is left as it is. Chrome's tabs
 * guidance does the same: a scrolling tab list, and the selected tab scrolled into view on every
 * change (developer.chrome.com/docs/modern-web-guidance/guides/ui-components/tabs).
 *
 * The strip is the list itself. Returns its ref, merged with the caller's own.
 *
 * It sits beside the primitives, importing React alone, because Tabs uses it: a primitive that
 * imports from the app's lib/ is left out of the artifacts kit (app/scripts/build-artifacts-kit.ts).
 */
export function useTabStrip<T extends HTMLElement>(
  own?: Ref<T>,
): (list: T | null) => void {
  const stop = useRef<(() => void) | null>(null);
  return useCallback(
    (list: T | null) => {
      if (typeof own === "function") own(list);
      else if (own) own.current = list;
      stop.current?.();
      stop.current = null;
      if (!list) return;

      const mark = () => {
        const end = list.scrollWidth - list.clientWidth;
        list.toggleAttribute("data-overflows", end > 1);
        list.toggleAttribute("data-more-start", end > 1 && list.scrollLeft > 1);
        list.toggleAttribute(
          "data-more-end",
          end > 1 && list.scrollLeft < end - 1,
        );
      };
      const reveal = () => {
        mark();
        const picked = list.querySelector<HTMLElement>(
          "[aria-current=page], [aria-selected=true], [data-active]",
        );
        if (picked && list.scrollWidth > list.clientWidth) {
          const strip = list.getBoundingClientRect();
          const tab = picked.getBoundingClientRect();
          if (tab.left < strip.left + BESIDE)
            list.scrollLeft += tab.left - strip.left - BESIDE;
          else if (tab.right > strip.right - BESIDE)
            list.scrollLeft += tab.right - strip.right + BESIDE;
        }
        mark();
      };

      reveal();
      list.addEventListener("scroll", mark, { passive: true });
      const resized = new ResizeObserver(reveal);
      // A web font, zoom or extra text spacing can move the selected tab while
      // the strip stays the same width. Use the same observer for the tabs.
      const watchTabs = () => {
        resized.disconnect();
        resized.observe(list);
        for (const tab of list.querySelectorAll('[role="tab"]'))
          resized.observe(tab);
      };
      watchTabs();
      const picked = new MutationObserver((changes) => {
        if (changes.some((change) => change.type === "childList")) watchTabs();
        reveal();
      });
      picked.observe(list, {
        subtree: true,
        childList: true,
        attributeFilter: ["aria-current", "aria-selected", "data-active"],
      });
      stop.current = () => {
        list.removeEventListener("scroll", mark);
        resized.disconnect();
        picked.disconnect();
      };
    },
    [own],
  );
}
