import { createContext, useMemo, useState } from "react";
import { useRedesign } from "@/lib/deployment/queries";
import { type ReadingHeader, useReadingHeader } from "./reading-header";

/**
 * THE CONVERSATION'S HEADER STEPS ASIDE WHILE THE PERSON READS, ON A PHONE (`useReadingHeader`).
 *
 * The header is the conversation screen's (the route's), and the transcript's scroller is drawn far
 * below it (`ChatTranscript`). The screen provides `TranscriptScrollerReport`; the transcript reports
 * its scroller through it, and marks itself (`data-phone-transcript`, `data-phone-transcript-content`)
 * only where one is provided, so a screen with no reading header draws as it always has.
 */
export const TranscriptScrollerReport = createContext<
  ((scroller: HTMLElement | null) => void) | null
>(null);

export type ConversationReading = ReadingHeader & {
  /** The new design is on: the screen spreads the props and provides the report. */
  on: boolean;
  report: (scroller: HTMLElement | null) => void;
};

export function useConversationReading(): ConversationReading {
  const on = useRedesign();
  const [scroller, setScroller] = useState<HTMLElement | null>(null);
  // A new object for each scroller, so the header follows a transcript drawn again.
  const scrollerRef = useMemo(() => ({ current: scroller }), [scroller]);
  const reading = useReadingHeader(scrollerRef, {
    enabled: on && scroller !== null,
  });
  return { ...reading, on, report: setScroller };
}
