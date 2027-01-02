import { IconChevronLeft, IconChevronRight } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Progress } from "@/components/ui/progress";
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import type {
  BotRunTraceConversationRun,
  BotRunTraceStep,
} from "@/lib/api/generated/model";
import {
  cacheFigures,
  cacheReadShare,
  cacheShareWords,
  conversationRunWords,
  NOT_REPORTED,
  prefixChangeWords,
} from "@/lib/bot-audit/words";

/*
 * A MODEL CALL'S CACHE, AND A CONVERSATION'S OTHER RUNS, on a run's Agent trace: Bot Admin's
 * (run-trace.tsx) and Bot settings' (bot-settings/bot-run-trace.tsx) alike.
 *
 * Under each model call, what its prompt cache did: read, written, the input that was neither, and
 * the output, with the share read as a bar, and where its prompt first changed against the
 * conversation's previous call ("Tools changed", "Prompt kept, only added to"). So whether a
 * conversation's cache held can be read call by call, as Claude Code's own usage records show it.
 * Above the trace, the run's place in its conversation with the runs either side, so every run has
 * its trace, not only the one that started the conversation. What anybody wrote is never here: the
 * server sends counts.
 */

/** A model call's cache card. Nothing for a step that isn't a model call with tokens. */
export function TraceCache({ step }: { step: BotRunTraceStep }) {
  const tokens = step.tokens;
  if (step.kind !== "model" || !tokens) return null;
  const share = cacheReadShare(tokens);
  const reason = prefixChangeWords(step.prefixChange);
  return (
    <div
      className="flex min-w-0 flex-col gap-2"
      data-prefix-change={step.prefixChange ?? ""}
      data-slot="trace-cache"
    >
      <dl className="grid grid-cols-2 gap-x-3 gap-y-1 sm:grid-cols-4">
        {cacheFigures(tokens).map((figure) => (
          <div className="flex min-w-0 flex-col" key={figure.label}>
            <dt className="text-muted-foreground text-xs">{figure.label}</dt>
            <dd className="font-medium text-sm tabular-nums">
              {figure.value ?? <NotReported />}
            </dd>
          </div>
        ))}
      </dl>
      {share === null ? null : (
        <div className="flex items-center gap-2">
          <Progress
            aria-label={cacheShareWords(tokens)}
            className="min-w-0 flex-1"
            value={Math.round(share * 100)}
          />
          <span className="text-muted-foreground text-xs tabular-nums">
            {cacheShareWords(tokens)}
          </span>
        </div>
      )}
      {reason ? (
        <Badge className="self-start" variant="muted">
          {reason}
        </Badge>
      ) : null}
    </div>
  );
}

/** A count the provider left out: a dash to the eye, "Not reported" to a screen reader and on hover. */
function NotReported() {
  return (
    <Tooltip>
      <TooltipTrigger
        render={
          <span
            aria-label={NOT_REPORTED}
            className="text-muted-foreground"
            role="img"
          />
        }
      >
        —
      </TooltipTrigger>
      <TooltipContent>{NOT_REPORTED}</TooltipContent>
    </Tooltip>
  );
}

/**
 * "Run 2 of 5" with the runs before and after it in the conversation, each opening its own trace.
 * Nothing for a run that is its conversation's only one.
 */
export function TraceRunPager({
  run,
  onOpen,
}: {
  run: BotRunTraceConversationRun | null | undefined;
  onOpen: (runId: string) => void;
}) {
  if (!run || run.of < 2) return null;
  const { previousRunId, nextRunId } = run;
  return (
    <nav
      aria-label="Runs in this conversation"
      className="flex flex-wrap items-center gap-2"
      data-slot="trace-runs"
    >
      <Button
        aria-label="Previous run"
        disabled={!previousRunId}
        onClick={() => previousRunId && onOpen(previousRunId)}
        size="sm"
        variant="outline"
      >
        <IconChevronLeft data-icon="inline-start" />
        Previous
      </Button>
      <span
        aria-current="page"
        className="text-muted-foreground text-sm tabular-nums"
      >
        {conversationRunWords(run)}
      </span>
      <Button
        aria-label="Next run"
        disabled={!nextRunId}
        onClick={() => nextRunId && onOpen(nextRunId)}
        size="sm"
        variant="outline"
      >
        Next
        <IconChevronRight data-icon="inline-end" />
      </Button>
    </nav>
  );
}
