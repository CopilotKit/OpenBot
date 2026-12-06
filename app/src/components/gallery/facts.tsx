import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * Facts read as label and value, one pair a line: a record's fields, what an approval is about, a
 * form's answers once sent.
 *
 * Plain rows on the card that holds them, with no box or fill of their own. An approval's facts used
 * to sit in a grey panel inside the card, a box in a box, while a record's same facts sat bare; now
 * every card a Bot draws shows them one way. A label wraps rather than being cut off, since a form's
 * question can be a sentence and the value means little without it.
 */
export function Facts({
  className,
  children,
}: {
  className?: string;
  children: ReactNode;
}) {
  return (
    <dl
      className={cn(
        "grid grid-cols-[minmax(0,10rem)_1fr] gap-x-4 gap-y-2 text-sm",
        className,
      )}
      data-slot="gallery-facts"
    >
      {children}
    </dl>
  );
}

export function Fact({
  label,
  children,
}: {
  label: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="contents" data-slot="gallery-fact">
      <dt className="break-words text-muted-foreground">{label}</dt>
      {/* A value wraps: cut off, it could hide the very thing being reported. */}
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}
