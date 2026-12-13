import { cva, type VariantProps } from "class-variance-authority";
import type * as React from "react";

import { cn } from "@/lib/utils";

/*
 * shadcn's Alert: a notice that stands in the page, with an icon, a title, a description and an
 * action, drawn as the design's Notifications draw a toast (a tint, the icon on a tile of its own,
 * the action on the right).
 *
 * IT SITS IN THE PAGE, so it has a card's corner and a card's hairline in `border`, and no shadow.
 * The design's toast floats over the app; that is `toast.tsx`, not this.
 *
 * `success` and `warning` are ours, beside shadcn's `default` and `destructive`. Every status is a
 * 10% tint, and its color is on the icon and its tile; the words are `foreground`, so they read on
 * the tint wherever the alert stands. `success` and `warning` fall under 4.5:1 as words on their
 * tint in light (components/ui/badge.tsx), and a red title over a red tint is shouting. `default`
 * is a card with `muted-foreground` words under the title, as shadcn draws it.
 *
 * In dark, `destructive` and `warning` are a 20% tint, as shadcn's dark fills are: at 10% over the
 * dark blue-gray surfaces a red came out gray (docs/design-system.md, "Status fills").
 */
const alertVariants = cva(
  "group/alert relative grid w-full grid-cols-[minmax(0,1fr)] items-center gap-x-3 gap-y-0.5 rounded-lg border border-border px-4 py-3 text-left text-sm has-[>svg]:grid-cols-[auto_minmax(0,1fr)] has-data-[slot=alert-action]:grid-cols-[minmax(0,1fr)_auto] has-[>svg]:has-data-[slot=alert-action]:grid-cols-[auto_minmax(0,1fr)_auto] has-data-[slot=alert-description]:[&>svg]:row-span-2 [&>svg]:size-8 [&>svg]:shrink-0 [&>svg]:self-start [&>svg]:rounded-md [&>svg]:p-2",
  {
    variants: {
      variant: {
        default: "bg-card text-card-foreground [&>svg]:bg-muted",
        destructive:
          "bg-destructive/10 text-foreground *:data-[slot=alert-description]:text-foreground [&>svg]:bg-destructive/10 [&>svg]:text-destructive dark:bg-destructive/20",
        success:
          "bg-success/10 text-foreground *:data-[slot=alert-description]:text-foreground [&>svg]:bg-success/10 [&>svg]:text-success",
        warning:
          "bg-warning/10 text-foreground *:data-[slot=alert-description]:text-foreground [&>svg]:bg-warning/10 [&>svg]:text-warning dark:bg-warning/20",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  },
);

function Alert({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof alertVariants>) {
  return (
    <div
      data-slot="alert"
      data-variant={variant}
      role="alert"
      className={cn(alertVariants({ variant }), className)}
      {...props}
    />
  );
}

function AlertTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-title"
      className={cn(
        "min-w-0 font-medium group-has-[>svg]/alert:col-start-2 [&_a]:underline [&_a]:underline-offset-3",
        className,
      )}
      {...props}
    />
  );
}

function AlertDescription({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-description"
      className={cn(
        "min-w-0 text-muted-foreground text-sm text-pretty group-has-[>svg]/alert:col-start-2 [&_a]:underline [&_a]:underline-offset-3 [&_p:not(:last-child)]:mb-4",
        className,
      )}
      {...props}
    />
  );
}

/** What the alert asks for, on its right: a button or two. */
function AlertAction({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="alert-action"
      className={cn(
        "col-end-[-1] row-span-2 row-start-1 flex shrink-0 items-center gap-2",
        className,
      )}
      {...props}
    />
  );
}

export { Alert, AlertAction, AlertDescription, AlertTitle };
