import {
  IconAlertTriangle,
  IconCircleCheck,
  IconCircleDashed,
  IconCircleMinus,
  IconClock,
  IconHelpCircle,
  IconRefresh,
} from "@/components/icons";
import type { BotRequest, BotRequestReceipt } from "@/lib/api/generated/model";
import { type ReceiptOutcome, receiptWords } from "@/lib/requests/receipt";
import { cn } from "@/lib/utils";

/** The mark beside what came of it: a tick only where it was done. */
const MARKS: Record<ReceiptOutcome, typeof IconCircleCheck> = {
  done: IconCircleCheck,
  pending: IconClock,
  not_done: IconAlertTriangle,
  declined: IconCircleMinus,
  unknown: IconHelpCircle,
};

/**
 * HOW A CLOSED REQUEST CLOSED, DRAWN: the design's quiet receipt (a decision's `receipt` line in the
 * conversation, its mark and its words in the muted ink), with the facts the server recorded under it.
 *
 * - `full`, where the request itself is gone from view (the dock, what opens under an Inbox row): what
 *   was answered and, given, what it was about; who and where, and when; what came of it and the
 *   server's sentence about it; and, where a later answer from the app changed the outcome, when.
 * - `line`, beside something that already says what was answered (an Inbox row's title, a
 *   conversation's answered line): who and where, when, and what came of it, on one wrapping line.
 *
 * One group named by what was answered, whose state is on it for whatever reads it: `data-outcome`,
 * `data-via`, `data-corrected`, and each moment a `<time>` with its `dateTime`.
 */
export function RequestReceipt({
  request,
  receipt = request.receipt,
  subject,
  variant = "full",
  className,
}: {
  request: Pick<BotRequest, "id" | "state" | "askedFor" | "receipt">;
  /** The receipt to draw, where it isn't the request's own (a closed request's copy). */
  receipt?: BotRequestReceipt | null;
  /** What it was about, said after what was answered where nothing else on screen says it. */
  subject?: string | undefined;
  variant?: "full" | "line";
  className?: string;
}) {
  if (!receipt) return null;
  const words = receiptWords(request, receipt);
  // What came of it, in the person's words: the server's outcome sentence, never an error's.
  const cameOf = receipt.message;
  // Closed unanswered with nothing known to have come of it: an open circle, not a question mark.
  const Mark =
    request.state !== "answered" && words.outcomeKind === "unknown"
      ? IconCircleDashed
      : MARKS[words.outcomeKind];
  const facts = (
    <>
      {words.by ? <span>{words.by}</span> : null}
      {words.when ? (
        <time dateTime={receipt.closedAt}>{words.when}</time>
      ) : null}
    </>
  );
  const corrected = receipt.correctedAt ? (
    <p
      className="flex min-w-0 items-start gap-1.5"
      data-slot="request-receipt-corrected"
    >
      <IconRefresh aria-hidden className="mt-0.5 size-3.5 shrink-0" />
      <span className="min-w-0">
        Corrected{" "}
        {words.correctedWhen ? (
          <time dateTime={receipt.correctedAt}>{words.correctedWhen}</time>
        ) : null}{" "}
        when the app reported what happened.
      </span>
    </p>
  ) : null;

  return (
    // biome-ignore lint/a11y/useSemanticElements: a receipt is a named group of facts, not a form's fieldset.
    <div
      aria-label={
        words.outcome ? `${words.headline}. ${words.outcome}` : words.headline
      }
      className={cn(
        "flex min-w-0 flex-col gap-0.5 text-muted-foreground text-xs leading-normal",
        className,
      )}
      data-corrected={receipt.correctedAt ? "" : undefined}
      data-outcome={words.outcomeKind}
      data-request-id={request.id}
      data-slot="request-receipt"
      data-state={request.state}
      data-variant={variant}
      data-via={words.via}
      role="group"
    >
      {variant === "full" ? (
        <>
          <p className="flex min-w-0 items-start gap-1.5 text-sm">
            <Mark aria-hidden className="mt-0.5 size-4 shrink-0" />
            <span className="min-w-0 break-words">
              <span className="font-medium text-foreground">
                {words.headline}
              </span>
              {subject ? <span> · {subject}</span> : null}
            </span>
          </p>
          <p className="flex min-w-0 flex-wrap gap-x-1.5 ps-5.5 [&>*+*]:before:me-1.5 [&>*+*]:before:content-['·']">
            {facts}
          </p>
          {words.outcome || cameOf ? (
            <p className="min-w-0 break-words ps-5.5">
              {words.outcome ? (
                <span className="font-medium text-foreground">
                  {words.outcome}
                </span>
              ) : null}
              {cameOf ? (
                <span>
                  {words.outcome ? " · " : ""}
                  {cameOf}
                </span>
              ) : null}
            </p>
          ) : null}
          {corrected ? <div className="ps-5.5">{corrected}</div> : null}
        </>
      ) : (
        <>
          <p className="flex min-w-0 items-start gap-1.5">
            <Mark aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span className="flex min-w-0 flex-wrap gap-x-1.5 break-words [&>*+*]:before:me-1.5 [&>*+*]:before:content-['·']">
              {facts}
              {words.outcome ? (
                <span className="text-foreground">{words.outcome}</span>
              ) : null}
              {cameOf ? <span>{cameOf}</span> : null}
            </span>
          </p>
          {corrected}
        </>
      )}
    </div>
  );
}
