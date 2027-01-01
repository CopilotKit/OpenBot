import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cva, type VariantProps } from "class-variance-authority";
import { type Ref, useCallback, useRef } from "react";
import { cn } from "@/lib/utils";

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
 */
function useTabStrip<T extends HTMLElement>(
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

function Tabs({
  className,
  orientation = "horizontal",
  ...props
}: TabsPrimitive.Root.Props) {
  return (
    <TabsPrimitive.Root
      data-slot="tabs"
      data-orientation={orientation}
      className={cn(
        "group/tabs flex gap-2 data-horizontal:flex-col",
        className,
      )}
      {...props}
    />
  );
}

const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-horizontal/tabs:h-8 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

/*
 * A list too wide for its place scrolls sideways with the picked tab kept in view and a fade at each
 * edge with more behind it (`useTabStrip`; the new design's rule is in redesign-page.css).
 */
function TabsList({
  className,
  variant = "default",
  ref,
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants>) {
  const strip = useTabStrip(ref);
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      ref={strip}
      {...props}
    />
  );
}

/*
 * A tab has the control corner (`rounded-md`) on a list with the card corner (`rounded-lg`), as
 * the design draws them, so both follow `--radius`. The words are regular, in `muted-foreground`. The chosen tab is flat: a `card` on the
 * list's `muted`, with `foreground` words, no line and no shadow. Under the pointer a tab not
 * chosen takes the list's fill a step darker, as a `secondary` button does. Keyboard focus is the
 * button's solid ring. The `line` variant keeps shadcn's underline and draws no fill.
 */
function TabsTrigger({ className, ...props }: TabsPrimitive.Tab.Props) {
  return (
    <TabsPrimitive.Tab
      data-slot="tabs-trigger"
      className={cn(
        "relative inline-flex h-[calc(100%-1px)] flex-1 items-center justify-center gap-1.5 rounded-md border border-transparent px-1.5 py-0.5 text-sm font-normal whitespace-nowrap text-muted-foreground transition-[color,background-color,border-color,box-shadow] group-data-vertical/tabs:w-full group-data-vertical/tabs:justify-start hover:text-foreground group-data-[variant=default]/tabs-list:hover:not-data-active:bg-[color-mix(in_oklch,var(--muted),var(--foreground)_5%)] focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 has-data-[icon=inline-end]:pr-1 has-data-[icon=inline-start]:pl-1 aria-disabled:pointer-events-none aria-disabled:opacity-50 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
        "group-data-[variant=line]/tabs-list:bg-transparent group-data-[variant=line]/tabs-list:data-active:border-transparent group-data-[variant=line]/tabs-list:data-active:bg-transparent",
        "data-active:bg-card data-active:text-foreground",
        "after:absolute after:bg-foreground after:opacity-0 after:transition-opacity group-data-horizontal/tabs:after:inset-x-0 group-data-horizontal/tabs:after:bottom-[-5px] group-data-horizontal/tabs:after:h-0.5 group-data-vertical/tabs:after:inset-y-0 group-data-vertical/tabs:after:-right-1 group-data-vertical/tabs:after:w-0.5 group-data-[variant=line]/tabs-list:data-active:after:opacity-100",
        className,
      )}
      {...props}
    />
  );
}

// A focused panel shows the same solid ring as a focused tab.
function TabsContent({ className, ...props }: TabsPrimitive.Panel.Props) {
  return (
    <TabsPrimitive.Panel
      data-slot="tabs-content"
      className={cn(
        "flex-1 rounded-md text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring",
        className,
      )}
      {...props}
    />
  );
}

export { Tabs, TabsContent, TabsList, TabsTrigger, tabsListVariants };
