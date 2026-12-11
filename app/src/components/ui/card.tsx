import type * as React from "react";

import { cn } from "@/lib/utils";

/*
 * A card on the page: flat, with a hairline border in both themes (docs/app-guidelines.md, "The
 * look"). Its top edge is `border-lit`: lit from above, brighter than the sides in dark and fainter in
 * light, which reads as a raised surface where a uniform line reads as a drawn box. For a box that holds one thing, such as a Bot's tile. A list of rows is `PageRows` and a
 * form is `PageCard`.
 *
 * DIVERGES FROM UPSTREAM SHADCN: no padding, gap or shadow of its own. A call site keeps the size
 * it already draws at, so moving a hand-drawn card onto this changes how it looks, never how big.
 */
function Card({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card"
      className={cn(
        "rounded-lg border border-border border-t-border-lit bg-card text-card-foreground",
        className,
      )}
      {...props}
    />
  );
}

function CardHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-header"
      className={cn("flex flex-col gap-1", className)}
      {...props}
    />
  );
}

function CardTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-title"
      className={cn("font-medium text-sm leading-snug", className)}
      {...props}
    />
  );
}

function CardDescription({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  );
}

function CardContent({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="card-content" className={className} {...props} />;
}

function CardFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="card-footer"
      className={cn("flex items-center gap-2", className)}
      {...props}
    />
  );
}

export {
  Card,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
};
