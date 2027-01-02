import type { ReactNode } from "react";
import { IconLoader2 } from "@/components/icons";

/**
 * A control's words while a press of it is going (lib/swap-press.ts): the spinner in place of its icon and its verb
 * as under way ("Handing back…"), as the design draws a button at work (its `aria-busy` button, the Loading icon
 * turning) and as Apple's guidelines put it ("Checkout" becomes "Checking out…" beside the indicator). Otherwise the
 * control's own icon and words, unchanged. The spinner stands still where motion is reduced.
 */
export function SwapLabel({
  busy,
  busyWords,
  children,
}: {
  busy: boolean;
  busyWords: string;
  children: ReactNode;
}) {
  if (!busy) return <>{children}</>;
  return (
    <>
      <IconLoader2
        aria-hidden
        className="motion-safe:animate-spin"
        data-icon="inline-start"
      />
      {busyWords}
    </>
  );
}
