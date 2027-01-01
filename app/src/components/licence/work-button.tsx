import type { ComponentProps } from "react";
import { Button } from "@/components/ui/button";
import { stopIfReadOnly, useReadOnly } from "@/lib/licence/read-only";
import { cn } from "@/lib/utils";

/*
 * Looks off and says it is, and still takes the press, which opens the dialog that says why. Truly
 * disabled, it could tell nobody why, and a keyboard would skip it.
 */
const OFF = "cursor-not-allowed opacity-50";

/**
 * A button that starts a Bot's work (Run now, Try again, Work on it): `Button`, off while OpenBot is
 * read-only for want of a payment. The one to use for anything that starts a Bot, or that the server
 * refuses while nobody has paid, such as inviting somebody.
 *
 * Used up free runs are another matter, with a dialog of their own: a press that starts a run asks
 * `stopIfNeedsCard` as well.
 */
export function WorkButton({
  className,
  onClick,
  starts = true,
  ...props
}: ComponentProps<typeof Button> & {
  /** False while a press opens work already under way, which stays open to read. */
  starts?: boolean;
}) {
  const off = useReadOnly() && starts;
  return (
    <Button
      {...props}
      aria-disabled={off || undefined}
      className={cn(className, off && OFF)}
      onClick={(event) => {
        if (starts && stopIfReadOnly()) return;
        onClick?.(event);
      }}
    />
  );
}

/** The same for a whole row that is one press, drawn through an `Item`'s `render`. */
export function WorkRow({
  className,
  onClick,
  ...props
}: ComponentProps<"button">) {
  const off = useReadOnly();
  return (
    <button
      {...props}
      aria-disabled={off || undefined}
      className={cn(className, off && OFF)}
      onClick={(event) => {
        if (stopIfReadOnly()) return;
        onClick?.(event);
      }}
      type="button"
    />
  );
}
