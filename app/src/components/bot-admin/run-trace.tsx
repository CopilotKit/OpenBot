import { callPurposeLabel } from "@openbot/shared/call-purposes";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { IconChevronDown, IconChevronLeft } from "@/components/icons";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { BotRunTrace, BotRunTraceStep } from "@/lib/api/generated/model";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import {
  type BotTraceFormat,
  botRunTraceQueryOptions,
  downloadBotRunTrace,
} from "@/lib/bot-audit/queries";
import {
  durationWords,
  stepKindWords,
  stepPayload,
  stepWords,
  traceChips,
  traceMeta,
  traceStarter,
} from "@/lib/bot-audit/words";
import { loadFailureText } from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { TraceCache, TraceRunPager } from "./trace-cache";
import { UsageFailure, useModelName } from "./usage-parts";

/**
 * One run of a Bot, step by step: the prototype's Agent trace. Who started it and when, its time,
 * tokens and cost, then each step on a timeline (the message or routine that started it, each model
 * call, tool call, skill and code run, the reply) with a bar for when it ran and how long. A step
 * opens to its Input and Output.
 *
 * WITHIN THE LEADERS' REDACTION RULES. A step's input and output carry its model, tokens and timings;
 * where there was content (the message, the prompt, a tool's arguments and result, the answer) they
 * say "hidden", as OpenTelemetry's GenAI conventions keep content off by default and LangSmith and
 * Langfuse mask it on request. Exported as JSON, OpenTelemetry (experimental: the conventions are
 * still in development) or a readable transcript, each on the audit trail.
 *
 * No Open conversation: an admin never reads another person's conversation in OpenBot (Bot Admin
 * v1's decision), so the trace is as far as it goes.
 */
export function BotRunTraceView({
  botId,
  runId,
  onBack,
  onOpenRun,
}: {
  botId: string;
  runId: string;
  onBack: () => void;
  /** Open another run of the same conversation: the runs before and after this one. */
  onOpenRun?: (runId: string) => void;
}) {
  const trace = useQuery(botRunTraceQueryOptions(botId, runId));
  return (
    <section
      aria-label="Agent trace"
      className="flex flex-col gap-3"
      data-slot="run-trace"
    >
      <Button
        className="self-start px-0"
        onClick={onBack}
        size="sm"
        variant="link"
      >
        <IconChevronLeft data-icon="inline-start" />
        Audit log
      </Button>
      {trace.isPending ? null : trace.error ? (
        <UsageFailure
          error={trace.error}
          own="Couldn't load this run's trace. Try again in a moment."
        />
      ) : (
        <TraceBody botId={botId} onOpenRun={onOpenRun} trace={trace.data} />
      )}
    </section>
  );
}

const FORMATS: readonly { format: BotTraceFormat; label: string }[] = [
  { format: "json", label: "JSON" },
  { format: "opentelemetry", label: "OpenTelemetry" },
  { format: "transcript", label: "Readable transcript" },
];

function TraceBody({
  botId,
  trace,
  onOpenRun,
}: {
  botId: string;
  trace: BotRunTrace;
  onOpenRun?: ((runId: string) => void) | undefined;
}) {
  const viewerId = useViewerId();
  const total = Math.max(
    1,
    trace.durationMs ?? 0,
    ...trace.steps.map((step) => step.offsetMs + (step.durationMs ?? 0)),
  );
  return (
    <>
      <Card className="flex flex-col gap-3 p-4" data-slot="trace-head">
        <div className="flex flex-wrap items-start gap-3">
          <div className="flex min-w-0 flex-1 basis-80 flex-col gap-1">
            <span className="font-medium text-muted-foreground text-xs uppercase tracking-wide">
              Agent trace
            </span>
            <h2 className="font-semibold text-lg tracking-tight">
              {traceStarter(trace, viewerId)}
            </h2>
            <span className="text-muted-foreground text-sm">
              {traceMeta(trace, undefined, viewerId)}
            </span>
          </div>
          <TraceExport botId={botId} runId={trace.runId} />
        </div>
        <ul aria-label="Totals" className="flex flex-wrap gap-2">
          {traceChips(trace).map((chip) => (
            <li key={chip}>
              <Badge variant="muted">{chip}</Badge>
            </li>
          ))}
        </ul>
        {trace.toolSteps === "unavailable" ? (
          <p className="text-muted-foreground text-xs" data-slot="tool-steps">
            This run's tool calls, skills and code runs couldn't be read, so the
            trace shows its model calls.
          </p>
        ) : null}
        {onOpenRun ? (
          <TraceRunPager onOpen={onOpenRun} run={trace.conversationRun} />
        ) : null}
      </Card>
      <Card className="flex flex-col px-4 pt-2 pb-3" data-slot="trace-steps">
        <div className="hidden items-center gap-3 py-2 font-medium text-muted-foreground text-xs uppercase tracking-wide sm:flex">
          <span className="flex-1">Step</span>
          <span className="w-72 flex-none">
            Timeline · {durationWords(total)}
          </span>
        </div>
        <ol aria-label="Steps" className="flex flex-col">
          {trace.steps.map((step) => (
            <TraceStep key={step.id} step={step} total={total} />
          ))}
        </ol>
        <p className="mt-2 text-muted-foreground text-xs">
          Kept {trace.retentionDays} days. What people and the Bot wrote is
          hidden.
        </p>
      </Card>
    </>
  );
}

/** A step kind's color, from the scheme's chart colors; the person and the Bot in the text color. */
const KIND_COLOR: Readonly<Record<string, string>> = {
  model: "bg-chart-1",
  tool: "bg-chart-3",
  skill: "bg-chart-2",
  code: "bg-chart-5",
};

function TraceStep({ step, total }: { step: BotRunTraceStep; total: number }) {
  const [open, setOpen] = useState(false);
  const modelName = useModelName();
  const color = KIND_COLOR[step.kind] ?? "bg-foreground";
  const left = Math.min(100, (step.offsetMs / total) * 100);
  const width = Math.max(1.2, ((step.durationMs ?? 0) / total) * 100);
  const title =
    step.kind === "model" && step.model ? modelName(step.model) : step.title;
  const panel = `step-${step.id}`;
  return (
    <li
      className="border-border border-t"
      data-status={step.status}
      data-step={step.kind}
    >
      <button
        aria-controls={panel}
        aria-expanded={open}
        className="flex min-h-13 w-full flex-wrap items-center gap-x-3 gap-y-2 rounded-md py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-ring sm:flex-nowrap"
        onClick={() => setOpen(!open)}
        type="button"
      >
        <span
          aria-hidden
          className={cn("size-2.5 flex-none rounded-full", color)}
        />
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="font-medium text-sm">
            <span className="break-words">{title}</span>
            <span className="ml-2 font-normal text-muted-foreground text-xs">
              {(step.kind === "model" && callPurposeLabel(step.purpose)) ||
                stepKindWords(step.kind)}
            </span>
          </span>
          <span
            className={cn(
              "text-sm",
              step.status === "failed"
                ? "text-destructive"
                : "text-muted-foreground",
            )}
          >
            {stepWords(step)}
          </span>
        </span>
        <span className="flex w-full flex-none items-center gap-2 pl-5.5 sm:w-72 sm:pl-0">
          <span className="relative h-2 flex-1 rounded-full bg-muted">
            <span
              className={cn("absolute top-0 h-2 rounded-full", color)}
              style={{
                left: `${left}%`,
                width: `${Math.min(width, 100 - left)}%`,
              }}
            />
          </span>
          <span className="w-14 text-right text-muted-foreground text-xs tabular-nums">
            {durationWords(step.durationMs)}
          </span>
        </span>
      </button>
      {step.kind === "model" && step.tokens ? (
        <div className="pb-3 pl-5.5">
          <TraceCache step={step} />
        </div>
      ) : null}
      {open ? (
        <div className="flex flex-wrap gap-3 pb-3 pl-5.5" id={panel}>
          <Payload label="Input" value={step.input} />
          <Payload label="Output" value={step.output} />
        </div>
      ) : null}
    </li>
  );
}

function Payload({
  label,
  value,
}: {
  label: string;
  value: Record<string, unknown>;
}) {
  return (
    <div className="flex min-w-0 flex-1 basis-72 flex-col gap-1">
      <span className="font-medium text-muted-foreground text-xs">{label}</span>
      <pre
        className="overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-mono text-xs leading-relaxed"
        data-payload={label.toLowerCase()}
      >
        {stepPayload(value)}
      </pre>
    </div>
  );
}

/** Export ▾ JSON, OpenTelemetry (experimental), Readable transcript. */
function TraceExport({ botId, runId }: { botId: string; runId: string }) {
  const [failed, setFailed] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async (format: BotTraceFormat) => {
    setBusy(true);
    setFailed(null);
    try {
      await downloadBotRunTrace(botId, runId, format);
    } catch (error) {
      setFailed(
        loadFailureText(error, "Couldn't export this trace. Try again."),
      );
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="flex flex-col items-end gap-1">
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button disabled={busy} size="sm" />}>
          Export
          <IconChevronDown data-icon="inline-end" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {FORMATS.map((each) => (
            <DropdownMenuItem
              key={each.format}
              onClick={() => void run(each.format)}
            >
              {each.label}
              {each.format === "opentelemetry" ? (
                <span className="ml-auto text-muted-foreground text-xs">
                  Experimental
                </span>
              ) : null}
            </DropdownMenuItem>
          ))}
        </DropdownMenuContent>
      </DropdownMenu>
      {failed ? (
        <span className="text-destructive text-xs" role="alert">
          {failed}
        </span>
      ) : null}
    </div>
  );
}
