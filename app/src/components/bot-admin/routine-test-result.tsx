import { Link } from "@tanstack/react-router";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconClock,
  IconInfoCircle,
} from "@/components/icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import type { BotRoutineTestRecord } from "@/lib/bot-routines/queries";
import {
  DRAFT_NOTE,
  previewWords,
  simulatedWords,
  testedWhen,
  testFinished,
  unfinishedTitle,
} from "@/lib/bot-routines/test-words";
import { cn } from "@/lib/utils";

/**
 * The blue note on a drafted routine, until it is switched on: the prototype's draft bar, in the
 * app's own in-progress color (a 10% tint under its own words, as a badge draws it).
 */
export function DraftNote({
  className,
  note = DRAFT_NOTE,
}: {
  className?: string;
  /** Its words: from a description by default, or from the app event a trigger was made from. */
  note?: string;
}) {
  return (
    <p
      className={cn(
        "flex items-start gap-2 rounded-md bg-in-progress/10 px-3 py-2 text-in-progress text-sm",
        className,
      )}
      data-draft-note=""
    >
      <IconInfoCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
      <span className="min-w-0">{note}</span>
    </p>
  );
}

/** "Open the test conversation", where the test has one. */
function OpenConversation({ id }: { id: string | null }) {
  if (!id) return null;
  return (
    <Link
      className="w-fit font-medium underline underline-offset-2"
      data-test-conversation=""
      params={{ channelId: id }}
      to="/channel/$channelId"
    >
      Open the test conversation
    </Link>
  );
}

/**
 * One test of a routine as its tester reads it: green when it ran (what it started with, the
 * condition's answer, that the preview went only to you, how many writes were simulated), amber
 * while it waits on you in its conversation, red with the reason when it failed or was stopped, and
 * a quiet line while it runs.
 *
 * Drawn the same on Routines & triggers and on `build_bot_routine`'s card in a conversation.
 */
export function RoutineTestResult({
  test,
  className,
}: {
  test: BotRoutineTestRecord;
  className?: string;
}) {
  if (test.status === "running")
    return (
      <p
        aria-live="polite"
        className={cn(
          "flex items-center gap-2 text-muted-foreground text-sm",
          className,
        )}
        data-test-status="running"
        role="status"
      >
        <IconClock aria-hidden className="size-4" />
        Testing now, as you. The result comes only to you.
      </p>
    );
  if (testFinished(test.status)) {
    const simulated = simulatedWords(test);
    return (
      <Alert
        className={className}
        data-test-status={test.status}
        role="status"
        variant="success"
      >
        <IconCircleCheck aria-hidden />
        <AlertTitle>{testedWhen(test)}</AlertTitle>
        <AlertDescription className="flex flex-col gap-1">
          {test.input ? <span>{test.input}</span> : null}
          {test.gate.words ? (
            <span data-gate={test.gate.answer}>{test.gate.words}</span>
          ) : null}
          {/* Its condition said no: it stopped there, so nothing was posted, not even a preview. */}
          {test.status === "succeeded" ? (
            <span>{previewWords(test)}</span>
          ) : null}
          {simulated ? <span data-simulated-writes="">{simulated}</span> : null}
          <OpenConversation id={test.conversationId} />
        </AlertDescription>
      </Alert>
    );
  }
  const waiting = test.status === "waiting";
  return (
    <Alert
      className={className}
      data-test-status={test.status}
      variant={waiting ? "warning" : "destructive"}
    >
      {waiting ? <IconClock aria-hidden /> : <IconAlertTriangle aria-hidden />}
      <AlertTitle>{unfinishedTitle(test.status)}</AlertTitle>
      <AlertDescription className="flex flex-col gap-1">
        {test.why ? <span>{test.why}</span> : null}
        <OpenConversation id={test.conversationId} />
      </AlertDescription>
    </Alert>
  );
}
