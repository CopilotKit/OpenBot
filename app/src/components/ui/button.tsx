import { Button as ButtonPrimitive } from "@base-ui/react/button";
import { cva, type VariantProps } from "class-variance-authority";
import { isValidElement, useCallback, useState } from "react";

import { cn } from "@/lib/utils";

/*
 * A button has a control's corner, `rounded-md`, which follows `--radius` as every control does,
 * at every size. A call site squares one side off only to join two buttons into one control
 * (`rounded-r-none` beside `rounded-l-none`), and no size puts the corner back. Its label is
 * semibold.
 *
 * KEYBOARD FOCUS IS A SOLID RING, the same on every variant: the border turns `ring` and 3px more
 * of it are drawn outside, 4px in all. Outside, it is measured against what the button stands on,
 * which tokens/tests/contrast.test.ts holds at 3:1. Half strength (`ring-ring/50`) was 1.75:1 on the
 * page in light, and a ring drawn inside would sit on the fill, 2.3:1 on the dark theme's primary.
 *
 * `destructive` is a 20% fill in dark, as shadcn's is, and 25% under the pointer: a 10% red over the
 * dark blue-gray surfaces comes out gray, and 30% would take its words under 4.5:1
 * (docs/design-system.md, "Status fills").
 */
const buttonVariants = cva(
  "group/button inline-flex shrink-0 items-center justify-center rounded-md border border-transparent bg-clip-padding text-sm font-semibold whitespace-nowrap transition-[color,background-color,border-color,box-shadow,scale,opacity] duration-150 ease-[cubic-bezier(0.23,1,0.32,1)] outline-none select-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring active:not-aria-[haspopup]:scale-[0.97] motion-reduce:active:not-aria-[haspopup]:scale-none disabled:pointer-events-none disabled:opacity-50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4",
  {
    variants: {
      variant: {
        default: "bg-primary text-primary-foreground hover:bg-primary/80",
        outline:
          "border-border bg-background shadow-xs hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground",
        secondary:
          "bg-secondary text-secondary-foreground hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)] aria-expanded:bg-secondary aria-expanded:text-secondary-foreground",
        ghost:
          "hover:bg-muted hover:text-foreground aria-expanded:bg-muted aria-expanded:text-foreground",
        destructive:
          "bg-destructive/10 text-destructive hover:bg-destructive/20 dark:bg-destructive/20 dark:hover:bg-destructive/25",
        link: "text-primary underline-offset-4 hover:underline",
        // The new design's two finish fills (docs/design-system.md, "Bot finishes"), drawn in the
        // finish of the nearest `data-finish`: a request's Allow once, and a question's quick reply.
        bot: "bg-bot-action font-[570] text-bot-action-ink inset-ring-1 inset-ring-bot-stroke hover:bg-[color-mix(in_srgb,var(--bot-action)_93%,var(--foreground))] active:bg-[color-mix(in_srgb,var(--bot-action)_87%,var(--foreground))]",
        choice:
          "bg-bot-choice text-13 font-[550] text-bot-choice-ink inset-ring-1 inset-ring-bot-choice-edge hover:bg-bot-choice-hover hover:text-foreground",
      },
      size: {
        default:
          "h-9 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        xs: "h-6 gap-1 px-2 text-xs has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3",
        sm: "h-7 gap-1 px-2.5 text-[0.8rem] has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&_svg:not([class*='size-'])]:size-3.5",
        lg: "h-10 gap-1.5 px-2.5 has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2",
        icon: "size-8",
        "icon-xs": "size-6 [&_svg:not([class*='size-'])]:size-3",
        "icon-sm": "size-7",
        "icon-lg": "size-9",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

/**
 * A link a `Button` draws through `render`: an anchor with an address, as the browser and Base UI
 * itself tell one (`isValidLinkElement` in Base UI's useButton).
 */
function isLink(element: Element): boolean {
  return element instanceof HTMLAnchorElement && element.hasAttribute("href");
}

/** What a `render` element says before it is drawn: an anchor, or a router link with somewhere to go. */
function looksLikeLink(render: ButtonPrimitive.Props["render"]): boolean {
  if (!isValidElement<Record<string, unknown>>(render)) return false;
  return render.type === "a" || "href" in render.props || "to" in render.props;
}

function Button({
  className,
  variant = "default",
  size = "default",
  render,
  ref,
  onKeyDown,
  onKeyUp,
  /*
   * DIVERGES FROM UPSTREAM SHADCN. Base UI defaults `nativeButton` to `true`, which is right only
   * while the element really is a `<button>`. Six call sites here draw a router `Link` through
   * `render` instead — "New skill", "New agent", the sidebar's new-channel control, the two
   * empty-state returns, and `PageShell`'s back button, which is five routes in every state each of
   * them has — and every one of them warned at render that it had been told to expect a native
   * button and found an anchor. It was not only noise: Base UI was putting `type="button"` on an
   * anchor, which means nothing there, and withholding the `role="button"` and Space-to-activate
   * handling a non-button needs in order to behave like one.
   *
   * Replacing the element is exactly the case where the default is wrong, so the default follows
   * `render`, once here rather than at every call site. Passing `render` is not proof the result is
   * a non-button, only that we can no longer assume it is one, so a call site drawing a real
   * `<button>` through `render` passes `nativeButton` back explicitly — `combobox.tsx` is the one
   * that does.
   */
  nativeButton = render === undefined,
  ...props
}: ButtonPrimitive.Props & VariantProps<typeof buttonVariants>) {
  /*
   * A BUTTON THAT DRAWS A LINK IS A LINK. About a hundred call sites draw a router `Link` or an `<a>`
   * through `render`: every Back, "New skill", a row's arrow, the empty states' way on. Base UI's
   * Button gives whatever it draws `role="button"` and makes Space press it, so each of those
   * anchors told a screen reader "button" while it went to another address. Links navigate and
   * buttons act (WAI-ARIA APG, "Link" and "Button" patterns; MDN, ARIA button role): a link is
   * announced as one, listed in a screen reader's links, opened in a new tab by a middle click, and
   * Space scrolls the page rather than following it. Base UI's own docs say a link is not to be drawn
   * through Button's `render`, and shadcn's draw one with `buttonVariants` on the anchor.
   *
   * So the look stays the Button's (its classes and data attributes), and what it is follows what
   * was drawn. Whether it is a link is read from the element itself once it is in the page, because
   * a `render` can be a function or a component of our own (`PlaceLink`, `ReportLink`) that only the
   * element says is an anchor; an `<a>` or a router `Link` passed as an element is known before it is
   * drawn. A link keeps no role of Base UI's and none of its key handling, only the caller's.
   */
  const [drawsLink, setDrawsLink] = useState(() => looksLikeLink(render));
  const measured = useCallback(
    // Typed as Base UI types it; what is drawn may be an anchor, which is what this asks.
    (element: HTMLButtonElement | null) => {
      if (!element) return;
      setDrawsLink(isLink(element));
      if (typeof ref === "function") {
        const cleanup = ref(element);
        if (typeof cleanup === "function") return cleanup;
        return () => {
          ref(null);
        };
      }
      if (ref) {
        ref.current = element;
        return () => {
          ref.current = null;
        };
      }
    },
    [ref],
  );
  const drawn: Pick<ButtonPrimitive.Props, "onKeyDown" | "onKeyUp" | "role"> =
    drawsLink
      ? {
          // Said, rather than left out, so it takes the place of Base UI's `role="button"`.
          role: undefined,
          onKeyDown: (event) => {
            onKeyDown?.(event);
            event.preventBaseUIHandler();
          },
          onKeyUp: (event) => {
            onKeyUp?.(event);
            event.preventBaseUIHandler();
          },
        }
      : { onKeyDown, onKeyUp };
  return (
    <ButtonPrimitive
      data-slot="button"
      /*
       * For the new design's page stylesheet (components/layout/redesign-page.css), which sizes a
       * page's buttons by it. Not `data-size`: `has-data-[size=sm]` on an item group would match it.
       */
      data-button-size={size ?? undefined}
      // And colours a page's danger by it (`destructive`), under the same name for the same reason.
      data-button-variant={variant ?? undefined}
      className={cn(buttonVariants({ variant, size, className }))}
      nativeButton={nativeButton}
      ref={measured}
      render={render}
      {...drawn}
      {...props}
    />
  );
}

export { Button, buttonVariants };
