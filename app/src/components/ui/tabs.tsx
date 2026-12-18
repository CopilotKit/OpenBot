import { Tabs as TabsPrimitive } from "@base-ui/react/tabs";
import { cva, type VariantProps } from "class-variance-authority";
import * as React from "react";
import { cn } from "@/lib/utils";

/*
 * `min-w-0`: in a row (a page's `nav` is one), the tabs take the width they are given, not the width
 * of every label laid end to end, so a row of tabs wider than its column scrolls inside itself.
 */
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
        "group/tabs flex min-w-0 gap-2 data-horizontal:flex-col",
        className,
      )}
      {...props}
    />
  );
}

/*
 * A row of `line` tabs (a page's tabs: a Bot's, Bot admin's, Bots', Apps') scrolls sideways inside
 * itself when it is wider than its column, as Material's scrollable tabs and GitHub's underline nav
 * do, and with no scrollbar drawn, as theirs: the tab cut at the edge says there is more. Found in
 * dogfooding (17 Dec 2026): at 360px a Bot's page cut its fourth tab off at the window's edge, with
 * no way to reach it. It starts at the left (`justify-start`), so the first tab can't be scrolled
 * past. A row that fits is drawn exactly as before.
 *
 * Its box reaches 2px lower than the row (`h-8.5`, `pb-[5px]`, `-mb-0.5`), so the open tab's
 * underline, 1.5px under the row, is drawn whole inside a box that scrolls, and nothing around it
 * moves. A `default` list (a segmented control) is left as it is: it is kept to a few short choices.
 */
const tabsListVariants = cva(
  "group/tabs-list inline-flex w-fit items-center justify-center rounded-lg p-[3px] text-muted-foreground group-data-horizontal/tabs:h-8 group-data-vertical/tabs:h-fit group-data-vertical/tabs:flex-col data-[variant=line]:rounded-none",
  {
    variants: {
      variant: {
        default: "bg-muted",
        line: "gap-1 bg-transparent [scrollbar-width:none] group-data-horizontal/tabs:-mb-0.5 group-data-horizontal/tabs:h-8.5 group-data-horizontal/tabs:max-w-full group-data-horizontal/tabs:justify-start group-data-horizontal/tabs:overflow-x-auto group-data-horizontal/tabs:pb-[5px] [&::-webkit-scrollbar]:hidden",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

/**
 * The open tab is scrolled into view, inside the list and nowhere else, when the page opens on it
 * and whenever another tab opens, as the web's tabs guidance has it (`scrollIntoView` with `nearest`,
 * https://developer.chrome.com/docs/modern-web-guidance/guides/ui-components/tabs). Moved by hand
 * rather than with `scrollIntoView`, which would scroll the page as well. A list that fits never
 * moves.
 */
function useOpenTabInView(list: React.RefObject<HTMLDivElement | null>) {
  React.useEffect(() => {
    const row = list.current;
    if (!row) return;
    const reveal = () => {
      if (row.scrollWidth <= row.clientWidth) return;
      const open = row.querySelector("[role=tab][aria-selected=true]");
      if (!open) return;
      const tab = open.getBoundingClientRect();
      const edge = row.getBoundingClientRect();
      if (tab.left < edge.left) row.scrollLeft -= edge.left - tab.left;
      else if (tab.right > edge.right) row.scrollLeft += tab.right - edge.right;
    };
    reveal();
    const opened = new MutationObserver(reveal);
    opened.observe(row, {
      attributes: true,
      attributeFilter: ["aria-selected"],
      subtree: true,
    });
    // The labels take their width once the font is in, and the column changes with the window.
    const resized = new ResizeObserver(reveal);
    resized.observe(row);
    for (const tab of row.children) resized.observe(tab);
    return () => {
      opened.disconnect();
      resized.disconnect();
    };
  }, [list]);
}

function TabsList({
  className,
  variant = "default",
  ref,
  ...props
}: TabsPrimitive.List.Props & VariantProps<typeof tabsListVariants>) {
  const own = React.useRef<HTMLDivElement | null>(null);
  useOpenTabInView(own);
  const refs = React.useCallback(
    (element: HTMLDivElement | null) => {
      own.current = element;
      if (typeof ref === "function") ref(element);
      else if (ref) ref.current = element;
    },
    [ref],
  );
  return (
    <TabsPrimitive.List
      data-slot="tabs-list"
      data-variant={variant}
      className={cn(tabsListVariants({ variant }), className)}
      ref={refs}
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
