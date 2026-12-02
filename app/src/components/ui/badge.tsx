import { mergeProps } from "@base-ui/react/merge-props";
import { useRender } from "@base-ui/react/use-render";
import { cva, type VariantProps } from "class-variance-authority";

import { cn } from "@/lib/utils";

/*
 * shadcn's badge (Base UI): a pill, in shadcn's one size, 20px with `text-xs`.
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
 * deepen its fill, and its keyboard focus is the button's solid ring. Disabled is half strength.
 */
const badgeVariants = cva(
  "group/badge inline-flex h-5 w-fit shrink-0 items-center justify-center gap-1 overflow-hidden rounded-full border border-transparent px-2 py-0.5 text-xs font-medium whitespace-nowrap transition-[color,background-color,border-color,box-shadow] duration-150 ease-out outline-none focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 aria-disabled:pointer-events-none aria-disabled:opacity-50 has-data-[icon=inline-end]:pr-1.5 has-data-[icon=inline-start]:pl-1.5 [&>svg]:pointer-events-none [&>svg]:size-3!",
  {
    variants: {
      variant: {
        default:
          "bg-primary text-primary-foreground [a,button]:hover:bg-primary/80",
        secondary:
          "bg-secondary text-secondary-foreground [a,button]:hover:bg-[color-mix(in_oklch,var(--secondary),var(--foreground)_5%)]",
        destructive:
          "bg-destructive/10 text-destructive [a,button]:hover:bg-destructive/20",
        success:
          "bg-success/10 pl-1.5 text-foreground before:size-1.5 before:shrink-0 before:rounded-full before:bg-success before:content-[''] has-data-[icon=inline-start]:before:hidden [&>svg]:text-success [a,button]:hover:bg-success/20",
        warning:
          "bg-warning/10 pl-1.5 text-foreground before:size-1.5 before:shrink-0 before:rounded-full before:bg-warning before:content-[''] has-data-[icon=inline-start]:before:hidden [&>svg]:text-warning [a,button]:hover:bg-warning/20",
        outline: "border-border text-foreground [a,button]:hover:bg-muted",
        ghost: "[a,button]:hover:bg-muted",
        link: "text-primary underline-offset-4 [a,button]:hover:underline",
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
        className: cn(badgeVariants({ variant }), className),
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
