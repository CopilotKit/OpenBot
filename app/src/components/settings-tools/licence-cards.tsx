import { Badge } from "@/components/gallery/frame";
import {
  IconAlertTriangle,
  IconCircleCheck,
  IconKey,
  IconMail,
} from "@/components/icons";
import { WhenEnded } from "@/components/licence/when-ended";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Item, ItemContent, ItemDescription } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { useNow } from "@/lib/elapsed";
import { licenceStanding, licenceToWarnOf } from "@/lib/licence/queries";
import {
  daysLeftText,
  endDay,
  endLabel,
  KIND_WORDS,
  LICENSE_PATH,
  NEXT_KEY,
  NOTHING_NEEDED,
  PLAN_MAY_RUN_LONGER,
} from "@/lib/licence/words";
import { CardLabel, CardRows } from "./admin-card-parts";
import { BotCardFrame } from "./bot-card-frame";
import { changeLinesOf } from "./bot-tool-results";
import type { SettingsToolCardProps } from "./registry";
import type { SettingsChange } from "./settings-change-card";
import { SettingsReadCard } from "./settings-read-card";

/**
 * The license in chat, for an admin: `get_license`, when it ends, as Admin's License page says it,
 * and `ask_for_more_time`, the request exactly as it is sent, on the approval card while it waits and
 * once it went. Live and after a reload, from the answer alone; the days are counted on the day the
 * card is looked at, so a conversation read again next week doesn't say last week's number.
 */

const OPEN_LICENSE = { to: LICENSE_PATH, label: "Open License" };

const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" ? (value as Record<string, unknown>) : {};
const text = (value: unknown): string | null =>
  typeof value === "string" && value.trim() ? value : null;

/** The license an answer or a change carries, as the page reads the API's. */
function standingOf(value: unknown, now: number) {
  const { kind, expiresAt, warnFrom, renewsItself } = record(value);
  return licenceStanding(
    {
      kind: text(kind) ?? "paid",
      expiresAt: text(expiresAt),
      // Null is "never", and left out is a server that doesn't say: two different things.
      ...(warnFrom === undefined ? {} : { warnFrom: text(warnFrom) }),
      // Left out by an older server, or on an older card: not known.
      renewsItself: renewsItself === true,
    },
    now,
  );
}

export function GetLicenseCard({
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const now = useNow(60_000);
  const standing = state === "done" ? standingOf(output, now) : null;
  const soon = standing !== null && licenceToWarnOf(standing, now);
  return (
    <SettingsReadCard
      caption={
        standing?.ended
          ? "It has ended."
          : standing
            ? "The license this OpenBot runs on."
            : "Open License to see it."
      }
      icon={IconKey}
      link={OPEN_LICENSE}
      state={state}
      title="OpenBot license"
      {...(reason ? { reason } : {})}
    >
      {standing ? (
        <>
          <div className="flex flex-col gap-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="font-semibold text-2xl tabular-nums">
                {standing.renews ? "Renews by itself" : daysLeftText(standing)}
              </p>
              <Badge
                tone={
                  standing.ended ? "negative" : soon ? "caution" : "neutral"
                }
              >
                {KIND_WORDS[standing.kind]}
              </Badge>
            </div>
            <p className="text-muted-foreground text-sm">
              {standing.renews ? `${NOTHING_NEEDED} ` : null}
              {`${endLabel(standing)} `}
              <time dateTime={new Date(standing.endsAt).toISOString()}>
                {endDay(standing.endsAt)}
              </time>
              {standing.renews
                ? `. ${NEXT_KEY}`
                : standing.kind === "paid" && !standing.ended
                  ? `. ${PLAN_MAY_RUN_LONGER} Open License for the steps to put in a new one before then.`
                  : null}
            </p>
          </div>
          {standing.ended ? (
            // A status, not an alert: a conversation read again shouldn't announce it again.
            <Alert role="status" variant="warning">
              <IconAlertTriangle />
              <AlertTitle>Put in a new key</AlertTitle>
              <AlertDescription>
                <WhenEnded kind={standing.kind} />
              </AlertDescription>
            </Alert>
          ) : null}
        </>
      ) : null}
    </SettingsReadCard>
  );
}

/** What the request says: which license, the admin's words, and what goes with them. */
function RequestFields({
  license,
  message,
  sentWith,
}: {
  license: unknown;
  message: string | null;
  sentWith?: string | null;
}) {
  const standing = standingOf(license, Date.now());
  const fields = [
    ...(standing
      ? [
          {
            label: "License",
            value: `${KIND_WORDS[standing.kind]}, ${
              standing.kind === "paid" ? "key " : ""
            }${standing.ended ? "ended" : "ends"} on ${endDay(standing.endsAt)}`,
          },
        ]
      : []),
    { label: "Your message", value: message },
    ...(sentWith ? [{ label: "Sent with it", value: sentWith }] : []),
  ];
  return (
    <CardRows>
      {fields.map((field, index) => (
        <div key={field.label}>
          {index === 0 ? null : <Separator />}
          <Item size="sm">
            <ItemContent className="min-w-0">
              <ItemDescription>{field.label}</ItemDescription>
              <p
                className={
                  field.value
                    ? "whitespace-pre-wrap break-words text-sm"
                    : "text-muted-foreground text-sm"
                }
              >
                {field.value ?? "No message"}
              </p>
            </ItemContent>
          </Item>
        </div>
      ))}
    </CardRows>
  );
}

const STATE_WORDS = {
  running: "Sending",
  done: "Sent",
  refused: "Not sent",
  failed: "Didn't work",
} as const;

export function AskForMoreTimeCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const sent = record(output);
  const done = state === "done" && sent.kind === "license_more_time";
  const asked = text(args.message);
  const replyTo = text(sent.replyTo);
  return (
    <BotCardFrame
      bot={null}
      caption={done ? "Sent to OpenBot by CopilotKit." : undefined}
      fallbackTitle="More time on your license"
      icon={IconMail}
      state={state}
      stateWords={STATE_WORDS}
      {...(done ? { link: OPEN_LICENSE } : {})}
      {...(reason ? { reason } : {})}
    >
      {done ? (
        <div className="flex flex-col gap-3">
          <RequestFields license={sent.license} message={text(sent.message)} />
          <div className="flex items-start gap-2" role="status">
            <IconCircleCheck
              aria-hidden="true"
              className="mt-0.5 size-4 shrink-0 text-success"
            />
            <p className="min-w-0 break-words text-muted-foreground text-sm">
              {`They'll answer you by email${
                replyTo ? `, at ${replyTo}` : ""
              }. Your license stays as it is until then.`}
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
 * The approval card's body while it waits: every word that is sent, and who gets it. The card's own
 * title already says what is asked.
 */
export function AskForMoreTimeApproval({
  change,
}: {
  tool: string;
  args: Record<string, unknown>;
  change: SettingsChange;
}) {
  const after = record(change.after);
  const sentWith =
    changeLinesOf(change.changes).find((row) => row.label === "Sent with it")
      ?.after ?? null;
  return (
    <div className="flex flex-col gap-3">
      <div>
        <CardLabel>What is sent</CardLabel>
        <RequestFields
          license={after.license}
          message={text(after.message)}
          sentWith={sentWith}
        />
      </div>
      {typeof change.affected === "string" ? (
        <p className="text-muted-foreground text-xs">{change.affected}</p>
      ) : null}
    </div>
  );
}
