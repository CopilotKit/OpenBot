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
 * `muted`, `success` and `warning` are ours, beside shadcn's variants and never in place of one:
 * `muted` for a quiet state ("Paused"), `success` for what worked or is working ("Connected"),
 * `warning` for one that wants a look ("Needs review").
 *
 * SUCCESS AND WARNING ARE A DOT AND A TINT, and the words are `foreground`. As words, `success`
 * and `warning` fall under 4.5:1 in light once their 10% tint is under them on the page, a muted
 * row or the sidebar (success 4.05 to 4.48, warning 4.33 and 4.44), and a color that fails as text
 * is not rescued with a second token (docs/design-system.md). The dot carries the color: 3:1 or
 * more on its tint. A leading icon takes the dot's place and its color. `destructive` reads as
 * text on its tint everywhere, 5.15:1 or more, so an error badge keeps its colored words, as the
 * button's `destructive` does.
 *
 * A CHIP IS THE SAME BADGE, rendered as a link or a button (`render`). Only then does the pointer
 * change it, and only then can the keyboard reach it. Disabled is half strength.
 */
const badgeVariants = cva(
  "inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-all focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 aria-invalid:border-destructive [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground [a,button]:hover:bg-primary/80",
        secondary:
          "bg-secondary text-secondary-foreground [a,button]:hover:bg-secondary/80",
        destructive:
          "bg-destructive/10 text-destructive [a,button]:hover:bg-destructive/20",
        outline:
          "border-border text-foreground [a,button]:hover:bg-muted [a,button]:hover:text-muted-foreground",
        ghost:
          "[a,button]:hover:bg-muted [a,button]:hover:text-muted-foreground",
        link: "text-primary underline-offset-4 [a,button]:hover:underline",
        muted: "bg-muted text-muted-foreground",
        success:
          "bg-success/10 pl-1.5 text-foreground before:size-1.5 before:shrink-0 before:rounded-full before:bg-success before:content-[''] has-data-[icon=inline-start]:before:hidden [&>svg]:text-success [a,button]:hover:bg-success/20",
        warning:
          "bg-warning/10 pl-1.5 text-foreground before:size-1.5 before:shrink-0 before:rounded-full before:bg-warning before:content-[''] has-data-[icon=inline-start]:before:hidden [&>svg]:text-warning [a,button]:hover:bg-warning/20",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Badge({
  className,
  variant = "default",
  render,
  ...props
}: useRender.ComponentProps<"span"> & VariantProps<typeof badgeVariants>) {
  return useRender({
    defaultTagName: "span",
    props: mergeProps<"span">(
      {
        className: cn(badgeVariants({ className, variant })),
      },
      props,
    ),
    render,
    state: {
      slot: "badge",
      variant,
    },
  });
}

export { Badge, badgeVariants };
