import { IconBug, IconCircleCheck, IconInfoCircle } from "@/components/icons";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { CardLabel, CardRows } from "./admin-card-parts";
import { BotCardFrame } from "./bot-card-frame";
import { changeLinesOf } from "./bot-tool-results";
import type { SettingsToolCardProps } from "./registry";
import type { SettingsChange } from "./settings-change-card";

/**
 * `report_a_bug`, drawn: Help's Report a bug, filed by asking a Bot. While it waits, the approval card
 * shows exactly what is sent, field by field as the Report a bug screen names them, and what OpenBot
 * adds itself. Once sent, the card says where it went and CopilotKit's reference for it, as the
 * screen's own "Sent to OpenBot by CopilotKit" does. Live and after a reload, from the answer alone.
 */

type ReportResult = {
  issue: string;
  whatHappened: string;
  expected: string | null;
  screen: { label: string; path: string };
};

function reportOf(value: unknown): ReportResult | undefined {
  if (!value || typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  if (record.kind !== "bug_report" || typeof record.issue !== "string")
    return undefined;
  const screen =
    record.screen && typeof record.screen === "object"
      ? (record.screen as Record<string, unknown>)
      : {};
  return {
    issue: record.issue,
    whatHappened:
      typeof record.whatHappened === "string" ? record.whatHappened : "",
    expected: typeof record.expected === "string" ? record.expected : null,
    screen: {
      label: typeof screen.label === "string" ? screen.label : "Report a bug",
      path:
        typeof screen.path === "string" && screen.path.startsWith("/")
          ? screen.path
          : "/report-a-bug",
    },
  };
}

/** The report's fields, as the Report a bug screen names them, each exactly as it is sent. */
function ReportFields({
  whatHappened,
  expected,
  added,
}: {
  whatHappened: string;
  expected: string | null;
  /** What OpenBot adds itself, as the server words it. */
  added?: string | null;
}) {
  return (
    <CardRows>
      <Item size="sm">
        <ItemContent className="min-w-0">
          <ItemDescription>What went wrong</ItemDescription>
          <p className="whitespace-pre-wrap break-words text-sm">
            {whatHappened}
          </p>
        </ItemContent>
      </Item>
      <Separator />
      <Item size="sm">
        <ItemContent className="min-w-0">
          <ItemDescription>What did you expect</ItemDescription>
          <p
            className={
              expected
                ? "whitespace-pre-wrap break-words text-sm"
                : "text-muted-foreground text-sm"
            }
          >
            {expected ?? "Not said"}
          </p>
        </ItemContent>
      </Item>
      {added ? (
        <>
          <Separator />
          <Item size="sm">
            <ItemMedia variant="icon">
              <IconInfoCircle aria-hidden="true" />
            </ItemMedia>
            <ItemContent className="min-w-0">
              <ItemTitle>OpenBot adds</ItemTitle>
              {/* Every word of what is sent is read before it goes: never cut short. */}
              <ItemDescription className="line-clamp-none">
                {added}
              </ItemDescription>
            </ItemContent>
          </Item>
        </>
      ) : null}
    </CardRows>
  );
}

const STATE_WORDS = {
  running: "Sending",
  done: "Sent",
  refused: "Not sent",
  failed: "Didn't work",
} as const;

export function ReportABugCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const sent = reportOf(output);
  const asked =
    typeof args.whatHappened === "string" ? args.whatHappened : undefined;
  return (
    <BotCardFrame
      bot={null}
      caption={
        sent && state === "done" ? "Sent to OpenBot by CopilotKit." : undefined
      }
      fallbackTitle="Bug report"
      icon={IconBug}
      {...(sent && state === "done"
        ? { link: { to: sent.screen.path, label: "Open Report a bug" } }
        : {})}
      {...(reason ? { reason } : {})}
      state={state}
      stateWords={STATE_WORDS}
    >
      {sent && state === "done" ? (
        <div className="flex flex-col gap-3">
          <ReportFields
            expected={sent.expected}
            whatHappened={sent.whatHappened}
          />
          <div className="flex items-start gap-2" role="status">
            <IconCircleCheck
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-success"
            />
            <p className="text-muted-foreground text-sm">
              {`The OpenBot team will look into it. Its reference is ${sent.issue}.`}
            </p>
          </div>
        </div>
      ) : state === "running" && asked ? (
        <p className="line-clamp-2 text-muted-foreground text-sm">{asked}</p>
      ) : null}
    </BotCardFrame>
  );
}

/**
 * The approval card's body while a report waits: exactly what is sent, then what OpenBot adds, and
 * that it goes to OpenBot by CopilotKit only. The person reads every word before they allow it.
 */
export function ReportABugApproval({
  change,
}: {
  tool: string;
  args: Record<string, unknown>;
  change: SettingsChange;
}) {
  const rows = changeLinesOf(change.changes);
  const field = (label: string) =>
    rows.find((row) => row.label === label)?.after ?? null;
  const affected =
    typeof change.affected === "string" ? change.affected : undefined;
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{change.summary}</p>
      <div>
        <CardLabel>What is sent</CardLabel>
        <ReportFields
          added={field("OpenBot adds")}
          expected={field("What did you expect")}
          whatHappened={field("What went wrong") ?? ""}
        />
      </div>
      {affected ? (
        <p className="text-muted-foreground text-xs">{affected}</p>
      ) : null}
    </div>
  );
}
