import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/*
 * shadcn's Badge, in its Base UI flavor. Three edits, all to the look (docs/app-guidelines.md):
 * the corner is `rounded-full`, the step for round things, where shadcn writes `rounded-4xl`; the
 * `dark:` overrides are gone, since every token already carries its dark value; and keyboard focus
 * is the button's solid ring, with no halo over it.
 *
 * `muted`, `success`, `warning` and `in-progress` are ours, beside shadcn's variants and never in
 * place of one: `muted` for a quiet state ("Paused"), `success` for what worked or is working
 * ("Connected"), `warning` for one that wants a look ("Needs review"), `in-progress` for one still
 * going.
 *
 * A STATUS IS ITS COLOR'S WORDS ON ITS 10% TINT, as the design's kit draws every badge, in 12px
 * regular words. tokens/tests/contrast.test.ts holds each status's words at 4.5:1 on its tint over
 * the page, a card, a menu, a muted row and the sidebar, in light and dark; light `warning` is the
 * kit's warning/25 so that it does on a muted row. Unlike an alert or a button, a badge keeps its
 * 10% tint in dark: its color is its words, and at shadcn's dark 20% they fall to 3.9:1 on a muted
 * row (docs/design-system.md, "Status fills").
 *
 * A CHIP IS THE SAME BADGE, rendered as a link or a button (`render`). Only then does the pointer
 * change it, its tint deepening to 12% as the design's chip does, and only then can the keyboard
 * reach it. Disabled is half strength.
 *
 * TWO SIZES. `default` is shadcn's, 20px with 12px words, for a state beside a name. `lg` is the
 * kit's chip, 32px with 14px words, for a row of chips a person presses to filter a list (the
 * Templates' categories). A size of our own beside shadcn's, never in its place.
 */
const badgeVariants = cva(
  "inline-flex w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent font-normal whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 aria-invalid:border-destructive [&>svg]:pointer-events-none",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground [a,button]:hover:bg-primary/80",
        secondary:
          "bg-secondary text-secondary-foreground [a,button]:hover:bg-secondary/80",
        destructive:
          "bg-destructive/10 text-destructive [a,button]:hover:bg-destructive/12",
        outline:
          "border-border text-foreground [a,button]:hover:bg-muted [a,button]:hover:text-muted-foreground",
        ghost:
          "[a,button]:hover:bg-muted [a,button]:hover:text-muted-foreground",
        link: "text-primary underline-offset-4 [a,button]:hover:underline",
        muted: "bg-muted text-muted-foreground",
        success: "bg-success/10 text-success [a,button]:hover:bg-success/12",
        warning: "bg-warning/10 text-warning [a,button]:hover:bg-warning/12",
        "in-progress":
          "bg-in-progress/10 text-in-progress [a,button]:hover:bg-in-progress/12",
      },
      size: {
        default:
          "h-5 px-2 py-0.5 text-xs has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&>svg]:size-3!",
        lg: "h-8 px-3 text-sm has-data-[icon=inline-end]:pr-2 has-data-[icon=inline-start]:pl-2 [&>svg]:size-4!",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  },
);

function Badge({
  className,
  variant = "default",
  size = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ className, variant, size })),
      },
      props,
    ),
    render,
    state: {
      slot: "badge",
      variant,
      size,
    },
  });
}

export { Badge, badgeVariants };
