import { useState } from "react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";

/** Past this many characters a reason opens to three lines, with Show all for the rest. */
const LONG = 220;

/**
 * WHY IT WAS HELD BACK, beside the item wherever it shows as held back: the Chief of Staff's own
 * reason for it, or what it said at the end of the look. As Gmail says on each message why it went to
 * spam, a person never reads "Held back" without the reason. Never blank: a server sends "No reason
 * given" when the Chief of Staff said nothing, and an older server sends nothing, read the same way.
 */
export function HeldWhy({
  why,
  className,
}: {
  why: string | null | undefined;
  className?: string;
}) {
  const said = why?.trim() || "No reason given";
  const long = said.length > LONG;
  const [whole, setWhole] = useState(false);
  return (
    <div className={cn("flex flex-col items-start gap-0.5", className)}>
      <p
        className={cn(
          "whitespace-pre-line text-muted-foreground text-xs [overflow-wrap:anywhere]",
          long && !whole && "line-clamp-3",
        )}
        data-held-why
      >
        {said}
      </p>
      {long ? (
        <Button
          aria-expanded={whole}
          className="h-auto px-0 text-xs"
          onClick={() => setWhole((open) => !open)}
          size="xs"
          variant="link"
        >
          {whole ? "Show less" : "Show all"}
        </Button>
      ) : null}
    </div>
  );
}
