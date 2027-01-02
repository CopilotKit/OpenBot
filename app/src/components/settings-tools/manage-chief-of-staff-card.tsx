import { CONNECTORS_PAGE } from "@openbot/shared/connectors-page";
import { diffLines } from "diff";
import type { ReactNode } from "react";
import {
  coverageLine,
  routeOf,
} from "@/components/chief-of-staff/coverage-rows";
import { HeldWhy } from "@/components/chief-of-staff/held-why";
import { lookWhen } from "@/components/chief-of-staff/page-frame";
import {
  APPS_TITLE,
  AppMark,
  OPENBOT_OWN,
  PAUSE_LABEL,
  WHICH_BOT_LABEL,
} from "@/components/chief-of-staff/sees-more";
import {
  type Icon,
  IconArrowsExchange,
  IconFileText,
  IconInbox,
  IconInfoCircle,
  IconPlayerPause,
  IconPlayerPlay,
  IconPlug,
  IconRefresh,
  IconUsersGroup,
} from "@/components/icons";
import { lastCheckInLine } from "@/components/suggestions/proactive-panel";
import { Badge } from "@/components/ui/badge";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { statusFill } from "@/components/ui/status-tint";
import { useRedesign } from "@/lib/deployment/queries";
import { useCoordinatorWords } from "@/lib/inbox/design-words";
import { useReadOnly } from "@/lib/licence/read-only";
import { NOT_WHILE_READ_ONLY } from "@/lib/licence/read-only-words";
import type { LastCheckIn } from "@/lib/proactive";
import { relativeTime } from "@/lib/relative-time";
import { intervalLabel } from "@/lib/routines/merged";
import { usePersonClock } from "@/lib/schedule-clock";
import { cn } from "@/lib/utils";
import { CardBotOrb } from "./card-bot";
import { OwnRow, OwnSection } from "./own-rows";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import { openScreen, ScreenLinks } from "./screen-link";
import {
  type SettingsChange,
  SettingsChangeCard,
  SettingsChangeRows,
  settingsChangeOf,
} from "./settings-change-card";
import {
  SettingsReadCard,
  SettingsRow,
  SettingsSection,
} from "./settings-read-card";

/**
 * `manage_chief_of_staff`, drawn: the person's Chief of Staff as its page shows it, what it raised or
 * held back, its instructions, and each change to it while it waits and once made.
 *
 * Each read is drawn in the settings screen's own words and rows (chief-of-staff/settings-page.tsx):
 * **Schedule** with **Pause** and **How often it looks** (where the server sends them), **Last look**
 * and **Next look**, **Its Bot** (OpenBot's own, or the person's Bot that does the job),
 * **Instructions**, **Bots it covers** (each Bot's avatar, whose it is and where it reports), **Apps
 * it reads** (each app's mark, on or off, or cut off) and **What it closed** (each item's Bot, when, and
 * **Raised** or **Held back**). A change is the shared change card; a change to the instructions
 * shows the lines that change, not twenty thousand characters twice.
 *
 * Stacked for the chat column: a Bot's row is its avatar, name and one line under it, with one small
 * badge at most, so nothing squeezes at a phone's width.
 */

type Route = "reports" | "direct";

type CoveredBot = {
  botId: string;
  name: string;
  /** Its seed and saved finish (null: none chosen); absent from a server from before them. */
  avatarSeed?: string;
  finish?: string | null;
  owned: boolean;
  lastUsedAt: string | null;
  covered: boolean;
  route: Route | string;
  proactive?: boolean;
  /** Its Proactivity paused after 14 days unanswered; missing from a server from before it. */
  paused?: boolean;
};

type ClosedItem = {
  id: string;
  botId: string;
  botName: string;
  /** Its Bot's seed and saved finish (null: none chosen); absent from a server from before them. */
  botAvatarSeed?: string;
  botFinish?: string | null;
  title: string;
  detail?: string;
  sourceApp?: string | null;
  outcome: "raised" | "held" | string;
  /** Why it was held back; null for one raised, absent from an older server. */
  why?: string | null;
  closedAt: string;
};

type ReadApp = {
  appId: string;
  name: string;
  enabled: boolean;
  needsReconnect: boolean;
};

type Instructions = {
  text: string;
  version: number;
  isDefault: boolean;
  source: string;
  savedAt: string;
};

type Version = {
  version: number;
  source: string;
  savedAt: string;
  opening: string;
};

export type ChiefOfStaffOutput = {
  action?: string;
  summary?: string;
  setUp?: boolean;
  off?: "admin" | "person" | null;
  chiefOfStaff?: {
    botId: string;
    name: string;
    /** Its seed and saved finish (null: none chosen); absent from a server from before them. */
    avatarSeed?: string;
    finish?: string | null;
    conversationId: string;
    lastRun: LastCheckIn | null;
    nextSweepAt: string | null;
    /** How often it looks, where the server has schedules; a server from before them sends none. */
    intervalMinutes?: number;
    covered: number;
    /** Where the server has them: how many apps it reads, paused, and whether it is OpenBot's own. */
    apps?: number;
    paused?: boolean;
    builtIn?: boolean;
    hasLooked?: boolean;
  };
  /** Where the server has them, beside `chiefOfStaff`'s own: paused, OpenBot's own, looked yet. */
  paused?: boolean;
  builtIn?: boolean;
  hasLooked?: boolean;
  /** The apps the person connected, each with whether it reads them. */
  apps?: ReadApp[];
  coverage?: CoveredBot[];
  instructions?: Instructions;
  versions?: Version[];
  closed?: ClosedItem[];
  raised?: number;
  heldBack?: number;
  filteredTo?: string;
  screen?: { label: string; path: string };
};

const SOURCE_NAMES: Record<string, string> = {
  default: "Default",
  edited: "Edited",
  reset: "Reset to default",
};

/** What the Off notice on its page says, by who turned proactivity off. */
const OFF_SAID: Record<"admin" | "person", { title: string; detail: string }> =
  {
    admin: {
      title: "Your admin turned off proactivity for you.",
      detail: "Your Chief of Staff can't run until they turn it back on.",
    },
    person: {
      title: "You turned off proactivity.",
      detail:
        "Turn it back on in your Chief of Staff's settings for it to run.",
    },
  };

/**
 * The new design's words for the same card: the Chief of Staff became the Inbox, and what it did
 * across the Bots is Checks across Bots (docs/proactivity.md, "Where the Chief of Staff went"). The
 * approval titles say the same (shared/tool-name.ts). The old design keeps the words below.
 */
const CHECKS_SAID = {
  off: {
    admin: "Your checks across Bots can't run until they turn it back on.",
    person:
      "Turn it back on in Settings, under Notifications, for your checks across Bots to run.",
  },
  caption: "Your checks across Bots.",
  title: "Checks across Bots",
  appsEmpty:
    "No connectors yet. Connect an account to let your checks across Bots read from it.",
  instructions: "How your checks across Bots decide what's for your review.",
  change: "Change your checks across Bots",
  titles: {
    set_up: "Set up your checks across Bots",
    change_coverage: "Change which Bots your checks across Bots include",
    change_instructions:
      "Change what matters to you in your checks across Bots",
    reset_instructions: "Reset what matters to you in your checks across Bots",
    change_apps: "Change which connectors your checks across Bots read",
    choose_bot: "Choose which Bot runs your checks across Bots",
    pause: "Pause your checks across Bots",
    resume: "Start your checks across Bots again",
  } as Record<string, string>,
};

const CHANGES: Record<string, { title: string; icon: Icon; done: string }> = {
  set_up: {
    title: "Set up your Chief of Staff",
    icon: IconUsersGroup,
    done: "Set up",
  },
  change_coverage: {
    title: "Change which Bots your Chief of Staff hears from",
    icon: IconUsersGroup,
    done: "Changed",
  },
  change_instructions: {
    title: "Change your Chief of Staff's instructions",
    icon: IconFileText,
    done: "Saved",
  },
  reset_instructions: {
    title: "Reset your Chief of Staff's instructions",
    icon: IconRefresh,
    done: "Reset",
  },
  change_apps: {
    title: "Change which connectors your Chief of Staff reads",
    icon: IconPlug,
    done: "Changed",
  },
  choose_bot: {
    title: "Choose which Bot is your Chief of Staff",
    icon: IconArrowsExchange,
    done: "Changed",
  },
  pause: {
    title: "Pause your Chief of Staff",
    icon: IconPlayerPause,
    done: "Paused",
  },
  resume: {
    title: "Start your Chief of Staff again",
    icon: IconPlayerPlay,
    done: "Started again",
  },
};

/** The links at a card's foot: its screen, and its conversation once there is one. */
function linksOf(output: ChiefOfStaffOutput) {
  return [
    ...(output.screen
      ? [{ to: output.screen.path, label: openScreen(output.screen.label) }]
      : []),
    ...(output.chiefOfStaff?.conversationId
      ? [
          {
            to: `/channel/${encodeURIComponent(output.chiefOfStaff.conversationId)}`,
            label: "Open its conversation",
          },
        ]
      : []),
  ];
}

/** Who turned proactivity off, as its page's notice says it. */
function OffNotice({ off }: { off: ChiefOfStaffOutput["off"] }) {
  const redesign = useRedesign();
  if (off !== "admin" && off !== "person") return null;
  const said = redesign
    ? { ...OFF_SAID[off], detail: CHECKS_SAID.off[off] }
    : OFF_SAID[off];
  return (
    <div
      className="flex items-start gap-2 rounded-lg border border-border bg-muted/40 px-3 py-2.5 text-sm"
      data-slot="proactivity-off"
      role="status"
    >
      <IconInfoCircle
        aria-hidden
        className="mt-0.5 size-4 shrink-0 text-muted-foreground"
      />
      <span className="flex flex-col gap-0.5">
        <span className="font-medium">{said.title}</span>
        <span className="text-muted-foreground text-xs">{said.detail}</span>
      </span>
    </div>
  );
}

/**
 * A Bot's orb, as it looks in the sidebar and on the Chief of Staff's page: in its saved finish, from
 * the result, or from the person's Bots list for a result an older server saved (`CardBotOrb`).
 */
function BotAvatar({
  botId,
  name,
  avatarSeed,
  finish,
}: {
  botId: string;
  name: string;
  avatarSeed?: string | undefined;
  finish?: string | null | undefined;
}) {
  return (
    <CardBotOrb
      bot={{
        id: botId,
        name,
        ...(avatarSeed ? { avatarSeed } : {}),
        ...(finish !== undefined ? { finish } : {}),
      }}
      size={28}
    />
  );
}

/**
 * One row as the Chief of Staff's pages draw theirs: a Bot's avatar where there is one (bare, as on
 * the page, never on a tile), the title with a badge beside it, one line under it, and a badge at the
 * end. `id` is what a test finds it by, as the person's-own rows are found (`data-own`).
 */
function CosRow({
  id,
  media,
  title,
  badge,
  description,
  status,
  children,
}: {
  id: string;
  media?: ReactNode;
  title: string;
  badge?: ReactNode;
  description: string;
  /** More under the line: a held-back item's reason. */
  children?: ReactNode;
  /**
   * Where the page puts a badge at the row's end (Raised, Held back): here it leads the line under
   * the title, so a long title keeps the column's width at a phone's.
   */
  status?: ReactNode;
}) {
  return (
    <Item className="gap-3 px-3 py-2.5" data-own={id} size="sm">
      {media ? <ItemMedia>{media}</ItemMedia> : null}
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none flex-wrap [overflow-wrap:anywhere]">
          <span>{title}</span>
          {badge}
        </ItemTitle>
        {status ? (
          <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-muted-foreground text-xs">
            {status}
            <span>{description}</span>
          </div>
        ) : (
          <ItemDescription className="line-clamp-2 text-xs">
            {description}
          </ItemDescription>
        )}
        {children}
      </ItemContent>
    </Item>
  );
}

/**
 * The Bots it covers, or would: whose each is, when it was used, and what its switch on the Settings
 * row is set to. Never the Bot's own Proactivity beside it: that is another setting, on its own tab,
 * and beside this one it read as what the switch did (dogfooding, 16 Dec 2026).
 */
function CoverageSection({
  bots,
  title,
}: {
  bots: readonly CoveredBot[];
  title: string;
}) {
  const words = useCoordinatorWords();
  return (
    <OwnSection
      empty="No Bots yet. Bots you start using join here, switched on."
      title={title}
    >
      {bots.map((bot) => {
        const whose = bot.owned ? "Yours" : "Shared with you";
        const used = bot.lastUsedAt
          ? `Used ${relativeTime(bot.lastUsedAt)}`
          : "Not used yet";
        return (
          <CosRow
            // What its switch on the Settings row is set to, in that row's words, and nothing else.
            description={`${whose} · ${used} · ${coverageLine(bot.covered, routeOf(bot.route), words)}`}
            id={bot.botId}
            key={bot.botId}
            media={
              <BotAvatar
                avatarSeed={bot.avatarSeed}
                botId={bot.botId}
                finish={bot.finish}
                name={bot.name}
              />
            }
            title={bot.name}
          />
        );
      })}
    </OwnSection>
  );
}

/** The first line of the instructions, which its page's row shows as their summary. */
const firstLine = (text: string) =>
  text
    .split("\n")
    .map((line) => line.replace(/^[#>*\-\s]+/, "").trim())
    .find((line) => line !== "") ?? "";

function StatusCard({
  output,
  state,
  reason,
}: {
  output: ChiefOfStaffOutput;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const clock = usePersonClock();
  const readOnly = useReadOnly();
  const chief = output.chiefOfStaff;
  const bots = output.coverage ?? [];
  const paused = output.paused ?? chief?.paused;
  const builtIn = output.builtIn ?? chief?.builtIn;
  const redesign = useRedesign();
  return (
    <SettingsReadCard
      caption={
        output.summary ??
        (redesign ? CHECKS_SAID.caption : "Your Chief of Staff.")
      }
      icon={IconUsersGroup}
      state={state}
      title={redesign ? CHECKS_SAID.title : chief?.name || "Chief of Staff"}
      {...(reason ? { reason } : {})}
    >
      <OffNotice off={output.off} />
      {chief ? (
        <SettingsSection title="Schedule">
          {paused === undefined ? null : (
            <SettingsRow label={PAUSE_LABEL}>
              {paused ? (
                <Badge variant="warning">Paused</Badge>
              ) : (
                <span className="text-muted-foreground">Off</span>
              )}
            </SettingsRow>
          )}
          {chief.intervalMinutes === undefined ? null : (
            <SettingsRow label="How often it looks">
              {intervalLabel(chief.intervalMinutes)}
            </SettingsRow>
          )}
          <SettingsRow label="Last look">
            {lastCheckInLine(chief.lastRun) ??
              "Not yet. Its first look runs in its conversation."}
          </SettingsRow>
          <SettingsRow label="Next look">
            {paused
              ? "None while it's paused."
              : readOnly && !output.off
                ? `${NOT_WHILE_READ_ONLY}.`
                : chief.nextSweepAt
                  ? lookWhen(chief.nextSweepAt, clock)
                  : "None while proactivity is off."}
          </SettingsRow>
        </SettingsSection>
      ) : null}
      {chief && builtIn !== undefined ? (
        <SettingsSection title="Its Bot">
          <SettingsRow label={WHICH_BOT_LABEL} stacked>
            {builtIn ? (
              OPENBOT_OWN
            ) : (
              <span className="flex items-center gap-2">
                <BotAvatar
                  avatarSeed={chief.avatarSeed}
                  botId={chief.botId}
                  finish={chief.finish}
                  name={chief.name}
                />
                <span className="min-w-0 [overflow-wrap:anywhere]">
                  {chief.name}
                </span>
              </span>
            )}
          </SettingsRow>
        </SettingsSection>
      ) : null}
      {output.instructions ? (
        <SettingsSection title="Instructions">
          <SettingsRow
            label={
              output.instructions.isDefault
                ? "OpenBot's default"
                : `Your version ${output.instructions.version}`
            }
            stacked
          >
            <span className="text-muted-foreground">
              {firstLine(output.instructions.text)}
            </span>
          </SettingsRow>
        </SettingsSection>
      ) : null}
      <CoverageSection
        bots={bots}
        title={chief ? "Bots it covers" : "Bots it would cover"}
      />
      {output.apps ? <AppsSection apps={output.apps} /> : null}
      <ScreenLinks links={linksOf(output)} />
    </SettingsReadCard>
  );
}

/**
 * The apps it reads, as its page's section lists them: each app's mark and name, whether it reads
 * it, and a cut-off connection said in warning words with where to connect it again.
 */
function AppsSection({ apps }: { apps: readonly ReadApp[] }) {
  const redesign = useRedesign();
  return (
    <OwnSection
      empty={
        redesign
          ? CHECKS_SAID.appsEmpty
          : "No connectors yet. Connect an account to let your Chief of Staff read from it."
      }
      title={APPS_TITLE}
    >
      {apps.map((app) => (
        <OwnRow
          description={
            app.needsReconnect
              ? `Reconnect ${app.name} on ${CONNECTORS_PAGE}.`
              : app.enabled
                ? "It reads through this connector."
                : "It doesn't read through this connector."
          }
          id={app.appId}
          key={app.appId}
          media={<AppMark id={app.appId} name={app.name} />}
          tag={
            app.needsReconnect ? (
              <Badge variant="warning">Needs reconnecting</Badge>
            ) : app.enabled ? (
              <Badge variant="success">On</Badge>
            ) : (
              <Badge variant="muted">Off</Badge>
            )
          }
          title={app.name}
        />
      ))}
    </OwnSection>
  );
}

function ClosedCard({
  output,
  state,
  reason,
}: {
  output: ChiefOfStaffOutput;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const items = output.closed ?? [];
  return (
    <SettingsReadCard
      caption={
        output.summary ?? "What your Bots reported, and what it did with each."
      }
      icon={IconInbox}
      state={state}
      title={
        output.filteredTo
          ? `What it closed · ${output.filteredTo}`
          : "What it closed"
      }
      wrapTitle
      {...(reason ? { reason } : {})}
    >
      <OwnSection
        empty="Nothing yet. What your Bots report shows here once it has looked."
        title={
          items.length > 0
            ? `Raised ${output.raised ?? 0}, held back ${output.heldBack ?? 0}`
            : "What it closed"
        }
      >
        {items.map((item) => {
          const raised = item.outcome === "raised";
          return (
            <CosRow
              description={`${item.botName} · ${relativeTime(item.closedAt)}`}
              status={
                <Badge variant={raised ? "success" : "muted"}>
                  {raised ? "Raised" : "Held back"}
                </Badge>
              }
              id={item.id}
              key={item.id}
              media={
                <BotAvatar
                  avatarSeed={item.botAvatarSeed}
                  botId={item.botId}
                  finish={item.botFinish}
                  name={item.botName}
                />
              }
              title={item.title}
            >
              {raised ? null : <HeldWhy why={item.why} />}
            </CosRow>
          );
        })}
      </OwnSection>
      <ScreenLinks links={linksOf(output)} />
    </SettingsReadCard>
  );
}

function InstructionsCard({
  output,
  state,
  reason,
}: {
  output: ChiefOfStaffOutput;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const now = output.instructions;
  const versions = output.versions ?? [];
  const redesign = useRedesign();
  return (
    <SettingsReadCard
      caption={
        output.summary ??
        (redesign
          ? CHECKS_SAID.instructions
          : "How your Chief of Staff decides what needs you.")
      }
      icon={IconFileText}
      state={state}
      title="Instructions"
      {...(reason ? { reason } : {})}
    >
      {now ? (
        <section className="flex flex-col gap-1.5" data-section="In force">
          <h3 className="flex items-center gap-2 font-medium text-muted-foreground text-xs">
            Version {now.version}
            <Badge variant="success">
              {now.isDefault ? "OpenBot's default" : "Current"}
            </Badge>
          </h3>
          <div
            className="max-h-72 overflow-y-auto whitespace-pre-line break-words rounded-lg border border-border px-3 py-2.5 text-sm"
            data-slot="instructions-text"
            // A long text scrolls inside the card, so it can be read by keyboard too.
            // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region is focusable.
            tabIndex={0}
          >
            {now.text}
          </div>
        </section>
      ) : null}
      {versions.length > 0 ? (
        <OwnSection empty="No versions yet." title="History">
          {versions.map((version) => {
            const current = version.version === now?.version;
            return (
              <CosRow
                badge={
                  <Badge variant={current ? "success" : "muted"}>
                    {current
                      ? "Current"
                      : (SOURCE_NAMES[version.source] ?? "Edited")}
                  </Badge>
                }
                description={`${relativeTime(version.savedAt)} · ${version.opening}`}
                id={`version-${version.version}`}
                key={version.version}
                title={`Version ${version.version}`}
              />
            );
          })}
        </OwnSection>
      ) : null}
      <ScreenLinks links={linksOf(output)} />
    </SettingsReadCard>
  );
}

/* ------------------------------------------------------------------------------------------------
 * A change to the instructions: the lines that change, with a few around them.
 * ---------------------------------------------------------------------------------------------- */

type DiffLine = { kind: "same" | "gone" | "new" | "skip"; text: string };

/** The lines that change, with up to two around each, and the rest counted. */
export function instructionsDiff(before: string, after: string): DiffLine[] {
  const lines: DiffLine[] = [];
  // Each ends in a newline, so a last line that is the same never reads as changed.
  for (const part of diffLines(`${before}\n`, `${after}\n`)) {
    const kind = part.added ? "new" : part.removed ? "gone" : "same";
    for (const text of part.value.replace(/\n$/, "").split("\n"))
      lines.push({ kind, text });
  }
  const near = new Set<number>();
  lines.forEach((line, index) => {
    if (line.kind === "same") return;
    for (let at = index - 2; at <= index + 2; at += 1) near.add(at);
  });
  const shown: DiffLine[] = [];
  let skipped = 0;
  lines.forEach((line, index) => {
    if (line.kind !== "same" || near.has(index)) {
      if (skipped > 0)
        shown.push({
          kind: "skip",
          text: `${skipped} ${skipped === 1 ? "line" : "lines"} the same`,
        });
      skipped = 0;
      shown.push(line);
    } else skipped += 1;
  });
  if (skipped > 0)
    shown.push({
      kind: "skip",
      text: `${skipped} ${skipped === 1 ? "line" : "lines"} the same`,
    });
  return shown;
}

/**
 * The instructions' change, line by line: what goes struck through, what comes in. Also a Bot's
 * INSTRUCTIONS.md and skill files (edit-bot-determined-file-card.tsx).
 */
export function InstructionsDiff({
  before,
  after,
}: {
  before: string;
  after: string;
}) {
  const lines = instructionsDiff(before, after);
  return (
    <div
      // Tall enough that a change the person approves is seen whole; only a very long one scrolls.
      className="flex max-h-[36rem] flex-col overflow-y-auto rounded-lg border border-border py-1.5 text-sm"
      data-slot="instructions-diff"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: a scrolling region is focusable.
      tabIndex={0}
    >
      {lines.map((line, index) => (
        <p
          className={cn(
            "whitespace-pre-wrap break-words px-3 py-0.5",
            line.kind === "gone" && [
              statusFill.destructive,
              "text-muted-foreground line-through decoration-1",
            ],
            line.kind === "new" && "bg-success/10 font-medium",
            line.kind === "skip" && "text-muted-foreground text-xs italic",
          )}
          data-line={line.kind}
          // Lines are drawn once, in order, and never move.
          // biome-ignore lint/suspicious/noArrayIndexKey: the diff is fixed.
          key={index}
        >
          <span className="sr-only">
            {line.kind === "gone"
              ? "Removed: "
              : line.kind === "new"
                ? "Added: "
                : ""}
          </span>
          {line.text || " "}
        </p>
      ))}
    </div>
  );
}

/** The before and after of an instructions change, as the server sent them. */
function instructionsOf(change: SettingsChange | null) {
  const row = change?.changes?.find((one) => one.label === "Instructions");
  if (!row || row.before === null || row.after === null) return null;
  return { before: row.before, after: row.after };
}

/**
 * The approval card's body for a change to the Chief of Staff, while it waits: the instructions'
 * lines that change, or the shared before-and-after rows for anything else.
 */
export const ChiefOfStaffApprovalBody: SettingsApprovalBody = ({ change }) => {
  const instructions = instructionsOf(change);
  if (!instructions)
    return (
      <div className="flex flex-col gap-2">
        <p className="text-sm">{change.summary}</p>
        <SettingsChangeRows change={change} state="waiting" />
      </div>
    );
  return (
    <div className="flex flex-col gap-2">
      <p className="text-sm">{change.summary}</p>
      <InstructionsDiff
        after={instructions.after}
        before={instructions.before}
      />
      {change.affected ? (
        <SettingsChangeRows
          change={{ summary: change.summary, affected: change.affected }}
          state="waiting"
        />
      ) : null}
    </div>
  );
};

export function ManageChiefOfStaffCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const read = (output ?? {}) as ChiefOfStaffOutput;
  const redesign = useRedesign();
  const action =
    read.action ?? (typeof args.action === "string" ? args.action : "status");
  const props = { output: read, state, ...(reason ? { reason } : {}) };
  if (action === "status") return <StatusCard {...props} />;
  if (action === "list_closed") return <ClosedCard {...props} />;
  if (action === "get_instructions") return <InstructionsCard {...props} />;
  const act = CHANGES[action] ?? {
    title: "Change your Chief of Staff",
    icon: IconUsersGroup,
    done: "Changed",
  };
  const change = settingsChangeOf(output);
  const instructions = instructionsOf(change);
  const links = state === "done" ? linksOf(read) : [];
  return (
    <SettingsChangeCard
      // An instructions change keeps its summary and who it reaches; its lines are drawn above them.
      change={
        change && instructions
          ? {
              summary: change.summary,
              ...(change.affected ? { affected: change.affected } : {}),
            }
          : change
      }
      icon={act.icon}
      state={state}
      stateLabels={{ done: act.done }}
      title={
        redesign
          ? (CHECKS_SAID.titles[action] ?? CHECKS_SAID.change)
          : act.title
      }
      {...(instructions
        ? {
            lead: (
              <InstructionsDiff
                after={instructions.after}
                before={instructions.before}
              />
            ),
          }
        : {})}
      {...(reason ? { reason } : {})}
    >
      {links.length > 0 ? <ScreenLinks links={links} /> : null}
    </SettingsChangeCard>
  );
}
