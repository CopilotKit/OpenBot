import { connectorName } from "@openbot/shared/tool-name";
import { IconPlug } from "@/components/icons";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import { Badge } from "@/components/ui/badge";
import type {
  BotAppRequester,
  BotAppRequestGroup,
  BotAppRequestInbox,
} from "@/lib/bot-app-requests/queries";
import {
  approvedInWords,
  declinedInWords,
  groupKey,
  handledInWords,
  whoAsked,
  whyAsked,
} from "@/lib/bot-app-requests/words";
import { useNamedBotList } from "@/lib/chief-of-staff/coordinator";
import { useDeclaredBotId } from "@/lib/copilot/active-bot";
import { relativeTime } from "@/lib/relative-time";
import { connectorChangeOf, LevelChangeRows } from "./bot-connector-cards";
import { type CardBot, CardBotOrb, cardBotOf, listedBot } from "./card-bot";
import type { SettingsToolCardProps } from "./registry";
import {
  type SettingsChange,
  SettingsChangeCard,
  type SettingsChangeState,
} from "./settings-change-card";
import { botNamed } from "./update-bot-apps-card";

/**
 * The chat cards for Bot admin's app requests, drawn as the Connectors tab's Requests section draws
 * a request: the app's mark and name, what the first person who asked said, who asked and when. Live,
 * on the approval card, and after a reload from what the tool answered.
 *
 * - `list_bot_app_requests`: what waits for one Bot, or for every Bot the person reviews.
 * - `approve_bot_app_request`: an app turned on, added to the Bot with changes asking first, and
 *   everybody who asked told. Only an organization admin may; anybody else is refused before any
 *   approval card.
 * - `decline_bot_app_request`: everybody who asked told no, with the note they were given.
 */

const text = (value: unknown): string | null =>
  typeof value === "string" ? value : null;

function personOf(value: unknown): BotAppRequester["person"] | null {
  if (!value || typeof value !== "object") return null;
  const person = value as Record<string, unknown>;
  if (typeof person.id !== "string") return null;
  return { id: person.id, name: text(person.name), email: text(person.email) };
}

/** A request group, its Bot with its seed and saved finish where the server sends them. */
export type RequestGroup = BotAppRequestGroup & { bot: CardBot };

/** A request group as the tool answers it, or null where it doesn't read as one. */
export function groupOf(value: unknown): RequestGroup | null {
  if (!value || typeof value !== "object") return null;
  const group = value as Record<string, unknown>;
  const bot = group.bot as Record<string, unknown> | null | undefined;
  const named =
    bot && typeof bot.id === "string" && typeof bot.name === "string"
      ? cardBotOf(bot)
      : undefined;
  if (
    typeof group.appId !== "string" ||
    typeof group.appTitle !== "string" ||
    !named
  )
    return null;
  const requesters = Array.isArray(group.requesters)
    ? group.requesters.flatMap((entry): BotAppRequester[] => {
        if (!entry || typeof entry !== "object") return [];
        const each = entry as Record<string, unknown>;
        const person = personOf(each.person);
        if (!person) return [];
        return [
          {
            requestId: text(each.requestId) ?? person.id,
            person,
            note: text(each.note),
            urgent: each.urgent === true,
            askedAt: text(each.askedAt) ?? "",
          },
        ];
      })
    : [];
  return {
    bot: named,
    appId: group.appId,
    appTitle: group.appTitle,
    logo: text(group.logo),
    kind:
      group.kind === "grant" || group.kind === "connect_shared"
        ? group.kind
        : "enable",
    actions: Array.isArray(group.actions)
      ? group.actions.filter((each): each is string => typeof each === "string")
      : [],
    status: text(group.status) ?? "declined",
    requesters,
    askedAt: text(group.askedAt) ?? requesters.at(-1)?.askedAt ?? "",
    urgent: group.urgent === true,
    decidedBy: personOf(group.decidedBy),
    decidedAt: text(group.decidedAt),
    decisionNote: text(group.decisionNote),
    requestersTold: group.requestersTold === true,
    canApprove: group.canApprove === true,
    canDecline: group.canDecline === true,
    approveRefusal: text(group.approveRefusal),
  };
}

/** The inbox the list answers: under `inbox`, or the answer itself. */
export function inboxOf(
  output: Record<string, unknown> | null,
):
  | (BotAppRequestInbox & { waiting: RequestGroup[]; handled: RequestGroup[] })
  | null {
  if (!output) return null;
  const candidate = (output.inbox ?? output) as Record<string, unknown>;
  if (!Array.isArray(candidate.waiting)) return null;
  const groups = (value: unknown) =>
    Array.isArray(value)
      ? value.flatMap((each) => {
          const group = groupOf(each);
          return group ? [group] : [];
        })
      : [];
  const waiting = groups(candidate.waiting);
  return {
    waiting,
    waitingTotal:
      typeof candidate.waitingTotal === "number"
        ? candidate.waitingTotal
        : waiting.length,
    handled: groups(candidate.handled),
  };
}

/** The Bot the answer names, with its seed and saved finish where the server sends them. */
function botOf(output: Record<string, unknown> | null): CardBot | null {
  const bot = output?.bot as Record<string, unknown> | undefined;
  return bot && typeof bot.id === "string" && typeof bot.name === "string"
    ? (cardBotOf(bot) ?? null)
    : null;
}

/** The Bot a card is titled with: the answer's, the call's, or the one in this conversation. */
function useBotTitle(
  output: Record<string, unknown> | null,
  args: Record<string, unknown>,
  group: RequestGroup | null,
) {
  // Named by the one rule: never the coordinator's own name.
  const roster = useNamedBotList();
  const declared = useDeclaredBotId();
  const answered = botOf(output) ?? group?.bot ?? null;
  const named = botNamed(roster.data, args.bot, declared);
  // Before the answer, the Bot the call names, as the person's list has it.
  const listed = named
    ? (roster.data?.find((bot) => bot.id === args.bot) ??
      roster.data?.find((bot) => bot.name === named))
    : undefined;
  return {
    answered,
    bot: answered ?? (listed ? listedBot(listed) : null),
    named: answered?.name ?? named ?? null,
  };
}

/** The app a call names, in words, before it has an answer. */
function appAsked(args: Record<string, unknown>): string {
  return typeof args.app === "string" && args.app.trim()
    ? connectorName(args.app.trim())
    : "";
}

/**
 * One request, as the Requests section's row draws it, stacked for the chat column: the app's mark
 * and name, the first person's note in quotes, who asked and when, and the Bot where the list spans
 * several.
 */
export function RequestLead({
  group,
  title,
  withBot = false,
}: {
  group: RequestGroup | null;
  title: string;
  withBot?: boolean;
}) {
  const why = group ? whyAsked(group) : null;
  return (
    <div
      className="flex items-start gap-2.5"
      data-app={group?.appId ?? title}
      data-request={group ? groupKey(group) : undefined}
    >
      <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background">
        <PluginLogo
          appId={group?.appId}
          logo={group?.logo ?? null}
          name={title}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="flex flex-wrap items-center gap-1.5 font-medium text-sm [overflow-wrap:anywhere]">
          {title}
          {group?.urgent && group.status === "waiting" ? (
            <Badge variant="warning">Urgent</Badge>
          ) : null}
        </span>
        {withBot && group ? (
          <span className="flex items-center gap-1.5 text-muted-foreground text-xs">
            <CardBotOrb bot={group.bot} size={16} />
            <span className="min-w-0 [overflow-wrap:anywhere]">
              For {group.bot.name}
            </span>
          </span>
        ) : null}
        {why ? (
          <span className="text-sm [overflow-wrap:anywhere]">“{why}”</span>
        ) : null}
        {group && group.requesters.length > 0 ? (
          <span
            className="text-muted-foreground text-xs"
            data-slot="requesters"
          >
            {whoAsked(group)}
            {group.askedAt ? ` · ${relativeTime(group.askedAt)}` : ""}
          </span>
        ) : null}
      </div>
    </div>
  );
}

function connectorsLink(
  bot: { id: string } | null,
  appId: string | null,
  state: SettingsChangeState,
) {
  return bot && state === "done"
    ? {
        link: {
          to: `/bots/${encodeURIComponent(bot.id)}/connectors${
            appId ? `?open=${encodeURIComponent(appId)}` : "#requests"
          }`,
          label: "Open Bot Admin → Connectors",
        },
      }
    : {};
}

export function ListBotAppRequestsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const inbox = inboxOf(output);
  const { answered, bot, named } = useBotTitle(output, args, null);
  // One Bot named, or every Bot the person reviews.
  const oneBot = Boolean(answered ?? (typeof args.bot === "string" && named));
  const spans =
    !oneBot ||
    new Set(inbox?.waiting.map((group) => group.bot.id) ?? []).size > 1;
  const waiting = inbox?.waitingTotal ?? 0;
  return (
    <SettingsChangeCard
      bot={oneBot ? bot : null}
      change={null}
      icon={IconPlug}
      state={state}
      stateLabels={{
        running: "Reading",
        done: waiting > 0 ? `${waiting} waiting` : "None waiting",
        refused: "Not shown",
      }}
      title={oneBot && named ? `Requests for ${named}` : "Connector requests"}
      {...(reason ? { reason } : {})}
      {...connectorsLink(oneBot ? answered : null, null, state)}
    >
      {inbox ? (
        <div className="flex flex-col gap-3" data-slot="request-list">
          {inbox.waiting.length === 0 ? (
            <p className="text-muted-foreground text-sm">
              No requests waiting.
            </p>
          ) : (
            <ul className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border">
              {inbox.waiting.map((group) => (
                <li className="px-3 py-2.5" key={groupKey(group)}>
                  <RequestLead
                    group={group}
                    title={group.appTitle}
                    withBot={spans}
                  />
                </li>
              ))}
            </ul>
          )}
          {inbox.handled.length > 0 ? (
            <ul
              aria-label="Decided lately"
              className="flex flex-col gap-1 text-muted-foreground text-xs"
              data-slot="requests-handled"
            >
              {inbox.handled.map((group) => (
                <li
                  data-app={group.appId}
                  data-status={group.status}
                  key={groupKey(group)}
                >
                  {handledInWords(group)}
                </li>
              ))}
            </ul>
          ) : null}
        </div>
      ) : null}
    </SettingsChangeCard>
  );
}

export function ApproveBotAppRequestCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const group = groupOf(output?.group);
  const { answered, bot, named } = useBotTitle(output, args, group);
  const change = connectorChangeOf(
    output?.change ? (output as Record<string, unknown>) : null,
  );
  const app = group?.appTitle ?? appAsked(args);
  const appKey = group?.appId ?? (typeof args.app === "string" ? args.app : "");
  const said =
    group && state === "done"
      ? approvedInWords(
          { group, enabled: output?.enabled === true },
          named ?? group.bot.name,
        )
      : null;
  return (
    <SettingsChangeCard
      bot={bot}
      change={null}
      icon={IconPlug}
      state={state}
      stateLabels={{
        running: "Approving",
        done: "Approved",
        refused: "Not approved",
      }}
      title={named ?? "This Bot"}
      {...(reason ? { reason } : {})}
      {...(app ? { lead: <RequestLead group={group} title={app} /> } : {})}
      {...connectorsLink(answered, group?.appId ?? null, state)}
    >
      {said ? (
        <p className="text-sm" data-slot="decision" role="status">
          {said}
        </p>
      ) : null}
      {state === "done" && change?.changes?.length ? (
        <LevelChangeRows app={appKey} change={change} state={state} />
      ) : null}
    </SettingsChangeCard>
  );
}

export function DeclineBotAppRequestCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const group = groupOf(output?.group);
  const { answered, bot, named } = useBotTitle(output, args, group);
  const app = group?.appTitle ?? appAsked(args);
  const said =
    group && state === "done"
      ? declinedInWords(group, named ?? group.bot.name)
      : null;
  return (
    <SettingsChangeCard
      bot={bot}
      change={null}
      icon={IconPlug}
      state={state}
      stateLabels={{
        running: "Declining",
        done: "Declined",
        refused: "Not declined",
      }}
      title={named ?? "This Bot"}
      {...(reason ? { reason } : {})}
      {...(app ? { lead: <RequestLead group={group} title={app} /> } : {})}
      {...connectorsLink(answered, null, state)}
    >
      {said ? (
        <p className="text-sm" data-slot="decision" role="status">
          {said}
        </p>
      ) : null}
    </SettingsChangeCard>
  );
}

/**
 * The approval body for approving or declining: what the decision does, the app, and, for a decline,
 * the note everybody who asked will be told.
 */
export function BotAppRequestApproval({
  tool,
  args,
  change,
}: {
  tool: string;
  args: Record<string, unknown>;
  change: SettingsChange;
}) {
  const app = appAsked(args);
  const appKey = typeof args.app === "string" ? args.app : "";
  const note =
    tool === "decline_bot_app_request" && typeof args.note === "string"
      ? args.note.trim()
      : "";
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{change.summary}</p>
      {app ? <RequestLead group={null} title={app} /> : null}
      {note ? (
        <p className="text-sm" data-slot="decline-note">
          They'll be told: “{note}”
        </p>
      ) : null}
      {change.changes?.length ? (
        <LevelChangeRows app={appKey} change={change} state="waiting" />
      ) : null}
    </div>
  );
}
