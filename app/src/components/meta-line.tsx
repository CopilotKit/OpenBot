import { Children, type ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * A line of small facts joined by "·", such as who made something, whose it is and how many files it
 * has, any of which may be missing. Only the parts given are drawn, so a missing one never leaves two
 * separators side by side, and when the line wraps no line starts or ends with a "·".
 *
 * Every part carries its own separator in front of it, and the row starts one separator's width to the
 * left of the line's box, which hides what is outside it: the separator of whichever part starts a
 * line, the first part's included, is out of sight. The separators are hidden from screen readers.
 */
export function MetaLine({
  children,
  parts: given,
  className,
  ...rest
}: {
  /** The parts as children, in order. */
  children?: ReactNode;
  /** Or as a list built elsewhere, such as a row's `meta`, which needs no keys. */
  parts?: readonly ReactNode[];
  className?: string;
} & React.HTMLAttributes<HTMLDivElement>) {
  // toArray already leaves out null, undefined and booleans; an empty string is nothing too.
  const parts = (
    given
      ? given.filter(
          (part) =>
            part !== null &&
            part !== undefined &&
            typeof part !== "boolean" &&
            part !== "",
        )
      : Children.toArray(children)
  ).filter((part) => part !== "");
  if (parts.length === 0) return null;
  return (
    <div
      className={cn("min-w-0 overflow-hidden text-muted-foreground", className)}
      data-meta-line
      {...rest}
    >
      <div className="-ml-3 flex flex-wrap items-center gap-y-1">
        {parts.map((part, index) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the parts are fixed per line, in order.
          <span className="flex min-w-0 items-center" key={index}>
            <span
              aria-hidden
              className="w-3 shrink-0 text-center"
              data-meta-separator
            >
              ·
            </span>
            {part}
          </span>
        ))}
      </div>
    </div>
  );
}
