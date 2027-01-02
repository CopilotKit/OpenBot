import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { TraceCache, TraceRunPager } from "@/components/bot-admin/trace-cache";
import { UsageFailure, useModelName } from "@/components/bot-admin/usage-parts";
import { IconDownload } from "@/components/icons";
import {
  type SidePanel,
  useSidePanel,
} from "@/components/redesign-shell/side-panel/side-panel";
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
import { NotReadYet } from "@/lib/value-unknown";
import { ButtonRow } from "./rows";

/*
 * A RUN'S AGENT TRACE, as a page of Bot settings: Bot Admin's View trace, opened from an entry in
 * Activity's Changes with Back to it. Who started the run and when, its time, tokens and cost, each
 * step on a timeline that opens to its Input and Output, and the three exports. What people and the
 * Bot wrote is hidden, as the server sends it.
 */

/** The panel Bot settings is, for the trace opened as one of its pages. */
const PANEL = "bot-settings";

/** Open a run's trace as a page of Bot settings, with Back to the page it was opened from. */
export function openRunTrace(
  panel: SidePanel,
  {
    botId,
    runId,
    chat,
  }: {
    botId: string;
    runId: string;
    /** The chat the panel is beside, where it isn't open yet (an address opening it). */
    chat?: string | null;
  },
) {
  panel.open(
    {
      name: PANEL,
      view: { screen: "trace", arg: runId },
      chat: chat !== undefined ? chat : (panel.current?.chat ?? null),
      bot: botId,
    },
    "Agent trace",
    <div className="bot-settings" data-page="trace">
      <BotRunTracePage botId={botId} runId={runId} />
    </div>,
  );
}

export function BotRunTracePage({
  botId,
  runId,
}: {
  botId: string;
  runId: string;
}) {
  const trace = useQuery(botRunTraceQueryOptions(botId, runId));
  const panel = useSidePanel();
  if (trace.isPending)
    return (
      <NotReadYet
        className="bot-settings-refused"
        loading="Loading this run's trace"
        read={trace}
        rows={3}
        said="Couldn't load this run's trace. Try again in a moment."
      />
    );
  if (trace.error)
    return (
      <div className="px-2.5 py-1">
        <UsageFailure
          error={trace.error}
          own="Couldn't load this run's trace. Try again in a moment."
        />
      </div>
    );
  return (
    <TraceBody
      botId={botId}
      // Another run of the conversation opens as a page of its own, with Back to this one.
      onOpenRun={(other) => openRunTrace(panel, { botId, runId: other })}
      trace={trace.data}
    />
  );
}

const KIND_COLOR: Readonly<Record<string, string>> = {
  model: "bg-chart-1",
  tool: "bg-chart-3",
  skill: "bg-chart-2",
  code: "bg-chart-5",
};

const FORMATS: readonly {
  format: BotTraceFormat;
  title: string;
  sub?: string;
}[] = [
  { format: "json", title: "Export as JSON" },
  {
    format: "opentelemetry",
    title: "Export as OpenTelemetry",
    sub: "Experimental",
  },
  { format: "transcript", title: "Export as readable transcript" },
];

function TraceBody({
  botId,
  trace,
  onOpenRun,
}: {
  botId: string;
  trace: BotRunTrace;
  onOpenRun: (runId: string) => void;
}) {
  const viewerId = useViewerId();
  const total = Math.max(
    1,
    trace.durationMs ?? 0,
    ...trace.steps.map((step) => step.offsetMs + (step.durationMs ?? 0)),
  );
  return (
    <section aria-label="Agent trace" data-slot="run-trace">
      <div className="bot-settings-intro" data-full="">
        <div>
          <strong>{traceStarter(trace, viewerId)}</strong>
          <p>{traceMeta(trace, undefined, viewerId)}</p>
        </div>
      </div>
      <ul
        aria-label="Totals"
        className="bot-run-totals flex flex-wrap gap-x-3 gap-y-1 px-2.5 text-muted-foreground tabular-nums"
      >
        {traceChips(trace).map((chip) => (
          <li key={chip}>{chip}</li>
        ))}
      </ul>
      {trace.toolSteps === "unavailable" ? (
        <p className="bot-settings-copy" data-slot="tool-steps">
          This run's tool calls, skills and code runs couldn't be read, so the
          trace shows its model calls.
        </p>
      ) : null}
      <div className="px-2.5">
        <TraceRunPager onOpen={onOpenRun} run={trace.conversationRun} />
      </div>
      <h3 className="bot-settings-subhead">{`Steps · ${durationWords(total)}`}</h3>
      <ol aria-label="Steps">
        {trace.steps.map((step) => (
          <TraceStep key={step.id} step={step} total={total} />
        ))}
      </ol>
      <TraceExport botId={botId} runId={trace.runId} />
      <p className="bot-settings-copy">
        {`Kept ${trace.retentionDays} days. What people and the Bot wrote is hidden.`}
      </p>
    </section>
  );
}

function TraceStep({ step, total }: { step: BotRunTraceStep; total: number }) {
  const [open, setOpen] = useState(false);
  const modelName = useModelName();
  const color = KIND_COLOR[step.kind] ?? "bg-foreground";
  const left = Math.min(100, (step.offsetMs / total) * 100);
  const width = Math.max(1.2, ((step.durationMs ?? 0) / total) * 100);
  const title =
    step.kind === "model" && step.model ? modelName(step.model) : step.title;
  const panel = `trace-step-${step.id}`;
  return (
    <li data-status={step.status} data-step={step.kind}>
      <button
        aria-controls={panel}
        aria-expanded={open}
        className="bot-settings-row"
        onClick={() => setOpen(!open)}
        type="button"
      >
        <span
          aria-hidden
          className={cn("size-2.5 flex-none rounded-full", color)}
        />
        <span className="bot-settings-text">
          <b>
            {title}
            <span className="ml-2 font-normal text-muted-foreground text-xs">
              {stepKindWords(step.kind)}
            </span>
          </b>
          <em className={step.status === "failed" ? "text-destructive!" : ""}>
            {stepWords(step)}
          </em>
          <span
            aria-hidden
            className="relative mt-1.5 block h-1.5 rounded-full bg-muted"
          >
            <span
              className={cn("absolute top-0 h-1.5 rounded-full", color)}
              style={{
                left: `${left}%`,
                width: `${Math.min(width, 100 - left)}%`,
              }}
            />
          </span>
        </span>
        {/* As wide on every step, so each step's bar spans the same run. */}
        <em className="bot-settings-value min-w-12 text-right tabular-nums">
          {durationWords(step.durationMs)}
        </em>
      </button>
      {step.kind === "model" && step.tokens ? (
        <div className="px-2.5 pb-3">
          <TraceCache step={step} />
        </div>
      ) : null}
      {open ? (
        <div className="flex flex-col gap-2 px-2.5 pb-3" id={panel}>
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
    <div className="flex min-w-0 flex-col gap-1">
      <span className="font-[530] text-muted-foreground text-xs">{label}</span>
      <pre
        className="overflow-auto whitespace-pre-wrap break-words rounded-md bg-muted p-3 font-mono text-xs leading-relaxed"
        data-payload={label.toLowerCase()}
      >
        {stepPayload(value)}
      </pre>
    </div>
  );
}

/** Today's Export menu, as rows: JSON, OpenTelemetry (experimental), a readable transcript. */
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
    <div className="bot-settings-group" data-slot="trace-export">
      {FORMATS.map((each) => (
        <ButtonRow
          chevron={false}
          disabled={busy}
          icon={IconDownload}
          key={each.format}
          onClick={() => void run(each.format)}
          sub={each.sub}
          title={each.title}
        />
      ))}
      {failed ? (
        <p className="bot-settings-refused" role="alert">
          {failed}
        </p>
      ) : null}
    </div>
  );
}
