import { Fragment } from "react";
import { useModelName } from "@/components/bot-admin/usage-parts";
import { IconHistory } from "@/components/icons";
import { PageRows } from "@/components/layout/page-parts";
import { PersonAvatar } from "@/components/organizations/person-avatar";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useViewerId } from "@/lib/bot-admin/use-viewer-id";
import { subjectWords } from "@/lib/bot-admin/viewer-words";
import {
  durationWords,
  stepKindWords,
  traceChips,
  whenWords,
} from "@/lib/bot-audit/words";
import { count } from "@/lib/bot-usage/words";
import { useRedesign } from "@/lib/deployment/queries";
import { cn } from "@/lib/utils";
import { CardLabel } from "./admin-card-parts";
import type {
  BotAuditLine,
  BotAuditResult,
  BotAuditTrace,
} from "./bot-audit-tool-results";
import type { SettingsToolCallState } from "./registry";
import { openScreen } from "./screen-link";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `get_bot_audit_log`, drawn: a page of a Bot's Audit log as its Activity tab shows it (who, what,
 * when, each a row), or one run's trace as View trace shows it (its totals as chips, then each step
 * with a bar for when it ran). Stacked for the chat column: the rows full width, each step's bar under
 * its name.
 *
 * Read only from the tool's output, so it is drawn the same live and from history after a reload.
 * Nothing anybody wrote is in the answer, so nothing of it is here.
 */

function LogRow({ line }: { line: BotAuditLine }) {
  const who = subjectWords({ id: line.whoId, name: line.who }, useViewerId());
  return (
    <Item className="flex-nowrap" data-entry={line.kind} size="sm">
      <ItemMedia>
        <PersonAvatar person={{ name: line.who, email: "", image: null }} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-full font-normal">
          <span className="min-w-0">
            <strong className="font-medium">{who}</strong> {line.what}
          </span>
        </ItemTitle>
        <ItemDescription>
          <time dateTime={line.at}>{whenWords(line.at)}</time>
        </ItemDescription>
      </ItemContent>
    </Item>
  );
}

/** An entry as Changes on the Bot's Activity page draws it, in the new design. */
function ChangeRow({ line }: { line: BotAuditLine }) {
  const who = subjectWords({ id: line.whoId, name: line.who }, useViewerId());
  return (
    <li className="bot-settings-row" data-entry={line.kind}>
      <IconHistory aria-hidden className="bot-settings-glyph" />
      <span className="bot-settings-text">
        <b>{`${who} ${line.what}`}</b>
        <em>
          <time dateTime={line.at}>{whenWords(line.at)}</time>
        </em>
      </span>
    </li>
  );
}

function LogPart({ log }: { log: NonNullable<BotAuditResult["log"]> }) {
  const redesign = useRedesign();
  if (log.entries.length > 0 && redesign)
    return (
      <section className="bot-settings -mx-2.5" data-section="Audit log">
        <ol aria-label="Changes" className="bot-settings-list">
          {log.entries.map((line) => (
            <ChangeRow key={line.id} line={line} />
          ))}
        </ol>
        {log.more ? (
          <p className="bot-settings-copy" data-more>
            {`${count(log.total)}${log.totalIsAtLeast ? "+" : ""} entries in all. The rest are in Changes, on the Bot's Activity page.`}
          </p>
        ) : null}
      </section>
    );
  if (log.entries.length === 0)
    return (
      <p className="text-muted-foreground text-sm">
        Nothing in this Bot's audit log yet.
      </p>
    );
  return (
    <section data-section="Audit log">
      <PageRows className="mt-0">
        {log.entries.map((line, index) => (
          <Fragment key={line.id}>
            {index > 0 ? <Separator /> : null}
            <LogRow line={line} />
          </Fragment>
        ))}
      </PageRows>
      {log.more ? (
        <p className="mt-1.5 text-muted-foreground text-xs" data-more>
          {`${count(log.total)}${log.totalIsAtLeast ? "+" : ""} entries in all. The rest are in Bot Admin.`}
        </p>
      ) : null}
    </section>
  );
}

const KIND_COLOR: Readonly<Record<string, string>> = {
  model: "bg-chart-1",
  tool: "bg-chart-3",
  skill: "bg-chart-2",
  code: "bg-chart-5",
};

function TracePart({ trace }: { trace: BotAuditTrace }) {
  const modelName = useModelName();
  const total = Math.max(
    1,
    trace.durationMs ?? 0,
    ...trace.steps.map((step) => step.offsetMs + (step.durationMs ?? 0)),
  );
  return (
    <>
      <ul aria-label="Totals" className="flex flex-wrap gap-1.5">
        {traceChips(trace).map((chip) => (
          <li key={chip}>
            <Badge variant="muted">{chip}</Badge>
          </li>
        ))}
      </ul>
      <section data-section="Steps">
        <CardLabel>Steps</CardLabel>
        <ol aria-label="Steps" className="flex flex-col">
          {trace.steps.map((step, index) => {
            const color = KIND_COLOR[step.kind] ?? "bg-foreground";
            const left = Math.min(100, (step.offsetMs / total) * 100);
            const width = Math.max(1.5, ((step.durationMs ?? 0) / total) * 100);
            return (
              <li
                className={cn(
                  "flex flex-col gap-1.5 py-2",
                  index > 0 && "border-border border-t",
                )}
                data-step={step.kind}
                key={step.key}
              >
                <div className="flex min-w-0 items-center gap-2">
                  <span
                    aria-hidden
                    className={cn("size-2 flex-none rounded-full", color)}
                  />
                  <span className="min-w-0 truncate font-medium text-sm">
                    {step.kind === "model" ? modelName(step.title) : step.title}
                  </span>
                  <span className="flex-none text-muted-foreground text-xs">
                    {stepKindWords(step.kind)}
                  </span>
                  <span className="ml-auto flex-none text-muted-foreground text-xs tabular-nums">
                    {durationWords(step.durationMs)}
                  </span>
                </div>
                <span className="relative ml-4 h-1.5 rounded-full bg-muted">
                  <span
                    className={cn("absolute top-0 h-1.5 rounded-full", color)}
                    style={{
                      left: `${left}%`,
                      width: `${Math.min(width, 100 - left)}%`,
                    }}
                  />
                </span>
              </li>
            );
          })}
        </ol>
      </section>
    </>
  );
}

export function BotAuditCard({
  result,
  asked,
  state,
  message,
}: {
  result?: BotAuditResult;
  asked: Record<string, unknown>;
  state: SettingsToolCallState;
  message?: string;
}) {
  const action =
    result?.action ?? (asked.action === "trace" ? "trace" : "list");
  const trace = result?.trace ?? null;
  const viewerId = useViewerId();
  const title =
    action === "trace"
      ? trace
        ? `Agent trace: ${trace.who ? subjectWords({ id: trace.whoId, name: trace.who }, viewerId) : trace.botName}`
        : "A run's trace"
      : "Audit log";
  const caption =
    action === "trace" && trace
      ? `${trace.botName} · ${whenWords(trace.startedAt)}`
      : "Only visible to super admins";
  const [screen] = result?.screens ?? [];
  return (
    <SettingsReadCard
      caption={caption}
      icon={IconHistory}
      reason={message}
      state={state}
      title={title}
      {...(screen
        ? { link: { to: screen.path, label: openScreen(screen.label) } }
        : {})}
    >
      {result ? (
        <div className="flex flex-col gap-4" data-bot-audit={result.action}>
          {result.log ? <LogPart log={result.log} /> : null}
          {result.trace ? <TracePart trace={result.trace} /> : null}
        </div>
      ) : null}
    </SettingsReadCard>
  );
}
