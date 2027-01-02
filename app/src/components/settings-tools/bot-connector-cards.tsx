import { connectorName } from "@openbot/shared/tool-name";
import { LEVELS, LevelBadge } from "@/components/bot-connectors/levels";
import { IconArrowRight, IconPlug } from "@/components/icons";
import { PluginLogo } from "@/components/plugins/plugin-logo";
import {
  type ActionLevel,
  type BotConnectorSummary,
  countsInWords,
} from "@/lib/bot-connectors/queries";
import { useNamedBotList } from "@/lib/chief-of-staff/coordinator";
import { useDeclaredBotId } from "@/lib/copilot/active-bot";
import { type CardBot, cardBotOf, listedBot } from "./card-bot";
import type { SettingsToolCardProps } from "./registry";
import {
  type SettingsChange,
  SettingsChangeCard,
  type SettingsChangeRow,
  SettingsChangeRows,
  type SettingsChangeState,
  settingsChangeOf,
} from "./settings-change-card";
import { actionName, botNamed } from "./update-bot-apps-card";
import { AskedList } from "./update-my-settings-card";

/**
 * The chat cards for Bot admin's connector tools, drawn as the Connectors tab draws a connector: the
 * app's mark, its name, how many actions are on, then each action that moved, its level before and
 * after as the tab's own level badges. Live, on the approval card, and after a reload from what the
 * tool answered.
 *
 * - `set_bot_connector_levels`: one or more of an app's actions on a Bot set to Allowed, Ask first
 *   or Off, or back to default.
 * - `add_bot_connector`: an app put on a Bot, every action at its default level.
 */

type Output = {
  /** The Bot, with its seed and saved finish (null: none chosen) where the server sends them. */
  bot?: {
    id?: unknown;
    name?: unknown;
    avatarSeed?: unknown;
    finish?: unknown;
  };
  connector?: unknown;
  change?: unknown;
};

/** The connector the answer carries: under `connector`, or the answer itself. */
export function connectorOf(
  output: Record<string, unknown> | null,
): BotConnectorSummary | null {
  if (!output) return null;
  const candidate = ((output as Output).connector ?? output) as Record<
    string,
    unknown
  >;
  if (
    typeof candidate?.appId !== "string" ||
    typeof candidate.title !== "string" ||
    !candidate.counts ||
    typeof candidate.counts !== "object"
  )
    return null;
  const counts = candidate.counts as Record<string, unknown>;
  return {
    appId: candidate.appId,
    title: candidate.title,
    logo: typeof candidate.logo === "string" ? candidate.logo : null,
    description:
      typeof candidate.description === "string" ? candidate.description : "",
    counts: {
      total: typeof counts.total === "number" ? counts.total : 0,
      on: typeof counts.on === "number" ? counts.on : 0,
      askFirst: typeof counts.askFirst === "number" ? counts.askFirst : 0,
    },
  };
}

/** The change the answer carries: under `change`, or the answer itself. */
export function connectorChangeOf(
  output: Record<string, unknown> | null,
): SettingsChange | null {
  if (!output) return null;
  return settingsChangeOf((output as Output).change ?? output);
}

/** The Bot the answer names, with its seed and saved finish where the server sends them. */
function botOf(output: Record<string, unknown> | null): CardBot | null {
  const bot = (output as Output | null)?.bot;
  return bot && typeof bot.id === "string" && typeof bot.name === "string"
    ? (cardBotOf(bot) ?? null)
    : null;
}

/** A level in the words a change row carries it, or null where it says none (new, or not set). */
export function levelInWords(words: string | null): ActionLevel | null {
  const plain = words?.trim().toLowerCase();
  if (plain === "allowed") return "allowed";
  if (plain === "ask" || plain === "ask first") return "ask";
  if (plain === "off") return "off";
  return null;
}

/** An action's name as the row says it: a stored name or a ref (`gmail/GMAIL_SEND_EMAIL`) in words. */
function actionLabel(label: string, app: string): string {
  if (label.includes("/")) return actionName(label);
  if (/^[A-Z0-9_]+$/.test(label) || label.includes("_"))
    return actionName(app ? `${app}/${label}` : label);
  return label;
}

/**
 * The change, row by row, as the Connectors tab draws levels: each action's name, then its level
 * before and after as the tab's badges, stacked for the chat column. Rows that aren't about a level
 * fall back to the shared before-and-after rows.
 */
export function LevelChangeRows({
  change,
  app,
  state,
}: {
  change: SettingsChange;
  app: string;
  state: SettingsChangeState;
}) {
  const rows = change.changes ?? [];
  const levels = rows.filter(
    (row) => levelInWords(row.after) !== null || levelInWords(row.before),
  );
  if (levels.length === 0 || levels.length !== rows.length)
    return <SettingsChangeRows change={change} state={state} />;
  return (
    <ul
      aria-label="Levels"
      className="flex flex-col divide-y divide-border overflow-hidden rounded-lg border border-border"
      data-slot="level-change-rows"
    >
      {levels.map((row: SettingsChangeRow) => {
        const before = levelInWords(row.before);
        const after = levelInWords(row.after);
        return (
          <li
            className="flex flex-col gap-1.5 px-3 py-2.5"
            data-action={row.label}
            data-after={after ?? undefined}
            data-before={before ?? undefined}
            key={row.label}
          >
            <span className="text-sm">{actionLabel(row.label, app)}</span>
            <span className="flex flex-wrap items-center gap-1.5">
              {before ? (
                <>
                  <span className="opacity-70">
                    <LevelBadge level={before} />
                  </span>
                  <IconArrowRight
                    aria-label="to"
                    className="size-3.5 text-muted-foreground"
                  />
                </>
              ) : null}
              {after ? <LevelBadge level={after} /> : null}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/**
 * The app the card is about, as the Connectors tab's row draws it, stacked for the chat column: its
 * mark and name, and how many actions are on.
 */
function ConnectorLead({
  connector,
  title,
}: {
  connector: BotConnectorSummary | null;
  title: string;
}) {
  return (
    <div
      className="flex items-start gap-2.5"
      data-app={connector?.appId ?? title}
    >
      <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-border bg-background">
        <PluginLogo
          appId={connector?.appId}
          logo={connector?.logo ?? null}
          name={title}
        />
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <span className="font-medium text-sm [overflow-wrap:anywhere]">
          {title}
        </span>
        {connector ? (
          <span
            className="text-muted-foreground text-xs"
            data-slot="connector-counts"
          >
            {countsInWords(connector.counts)}
          </span>
        ) : null}
      </div>
    </div>
  );
}

/** The app a call names, in words, before it has an answer. */
function appAsked(args: Record<string, unknown>): string {
  return typeof args.app === "string" && args.app.trim()
    ? connectorName(args.app.trim())
    : "";
}

/** The Bot a card is titled with: the answer's, the call's, or the one in this conversation. */
function useBotTitle(
  output: Record<string, unknown> | null,
  args: Record<string, unknown>,
) {
  // Named by the one rule: never the coordinator's own name.
  const roster = useNamedBotList();
  const declared = useDeclaredBotId();
  const answered = botOf(output);
  const named = botNamed(roster.data, args.bot, declared);
  // Before the answer, the Bot the call names, as the person's list has it.
  const listed = named
    ? (roster.data?.find((bot) => bot.id === args.bot) ??
      roster.data?.find((bot) => bot.name === named))
    : undefined;
  return {
    answered,
    bot: answered ?? (listed ? listedBot(listed) : null),
    title: answered?.name ?? named ?? "This Bot",
  };
}

/** What a level change asks for, in words, while it runs. */
function levelsAsked(args: Record<string, unknown>, app: string): string[] {
  if (!Array.isArray(args.levels)) return [];
  return args.levels.flatMap((entry) => {
    if (!entry || typeof entry !== "object") return [];
    const { action, level } = entry as Record<string, unknown>;
    if (typeof action !== "string" || typeof level !== "string") return [];
    const known = levelInWords(level);
    const words =
      level === "default" ? "Default" : known ? LEVELS[known].label : level;
    return [`${actionLabel(action, app)}: ${words}`];
  });
}

function connectorsLink(
  answered: { id: string } | null,
  connector: BotConnectorSummary | null,
  state: SettingsChangeState,
) {
  return answered && state === "done"
    ? {
        link: {
          to: `/bots/${encodeURIComponent(answered.id)}/connectors${
            connector ? `?open=${encodeURIComponent(connector.appId)}` : ""
          }`,
          label: "Open Bot Admin → Connectors",
        },
      }
    : {};
}

export function SetBotConnectorLevelsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const { answered, bot, title } = useBotTitle(output, args);
  const connector = connectorOf(output);
  const change = connectorChangeOf(output);
  const app = connector?.title ?? appAsked(args);
  const appKey =
    connector?.appId ?? (typeof args.app === "string" ? args.app : "");
  const asked = levelsAsked(args, appKey);
  return (
    <SettingsChangeCard
      bot={bot}
      // The frame says the summary; the rows are this card's own, drawn as the tab draws levels.
      change={change ? { summary: change.summary } : null}
      icon={IconPlug}
      state={state}
      title={title}
      {...(reason ? { reason } : {})}
      {...(app
        ? { lead: <ConnectorLead connector={connector} title={app} /> }
        : {})}
      {...connectorsLink(answered, connector, state)}
    >
      {change?.changes?.length ? (
        <LevelChangeRows app={appKey} change={change} state={state} />
      ) : state === "running" && asked.length > 0 ? (
        <AskedList titles={asked} />
      ) : null}
    </SettingsChangeCard>
  );
}

export function AddBotConnectorCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const { answered, bot, title } = useBotTitle(output, args);
  const connector = connectorOf(output);
  const change = connectorChangeOf(output);
  const app = connector?.title ?? appAsked(args);
  const appKey =
    connector?.appId ?? (typeof args.app === "string" ? args.app : "");
  return (
    <SettingsChangeCard
      bot={bot}
      change={change ? { summary: change.summary } : null}
      icon={IconPlug}
      state={state}
      stateLabels={{ running: "Adding", done: "Added", refused: "Not added" }}
      title={title}
      {...(reason ? { reason } : {})}
      {...(app
        ? { lead: <ConnectorLead connector={connector} title={app} /> }
        : {})}
      {...connectorsLink(answered, connector, state)}
    >
      {change?.changes?.length ? (
        <LevelChangeRows app={appKey} change={change} state={state} />
      ) : null}
    </SettingsChangeCard>
  );
}

/**
 * Both tools' approval body: the app, then each action's level before and after, as the result
 * card will draw it once it runs.
 */
export function BotConnectorApproval({
  args,
  change,
}: {
  tool: string;
  args: Record<string, unknown>;
  change: SettingsChange;
}) {
  const app = appAsked(args);
  const appKey = typeof args.app === "string" ? args.app : "";
  return (
    <div className="flex flex-col gap-3">
      <p className="text-sm">{change.summary}</p>
      {app ? <ConnectorLead connector={null} title={app} /> : null}
      <LevelChangeRows app={appKey} change={change} state="waiting" />
    </div>
  );
}
