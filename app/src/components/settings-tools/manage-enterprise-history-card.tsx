import { type ComponentType, lazy, Suspense } from "react";
import { IconHistory } from "@/components/icons";
import {
  Item,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Switch } from "@/components/ui/switch";
import {
  countsSentence,
  HISTORY_SYNC_TITLE,
  SOURCE_WORDS,
  scheduleSentence,
  syncSummary,
} from "@/lib/import-sync/format";
import type { HistorySyncSource } from "@/lib/import-sync/queries";
import { relativeTime } from "@/lib/relative-time";
import { AdminChangeCard, CardLabel, CardRows } from "./admin-card-parts";
import { type ChangeView, changeViewOf } from "./admin-tool-results";
import {
  HISTORY_SOURCES,
  type HistorySyncResult,
  type HistorySyncRow,
  historySyncResultOf,
} from "./history-sync-tool-results";
import { ListRows, OrgChangeBody } from "./organization-card-parts";
import type { SettingsToolCardProps } from "./registry";
import { openScreen } from "./screen-link";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `manage_enterprise_history`: Admin, Enterprise history in the conversation. The list is drawn as
 * that screen draws it (each source's mark, its name, where it stands in the screen's own words); a
 * change is a before and after with who it reaches, and once made, the source as its own page shows
 * it (the hourly switch's sentence, the last sync and what it brought). Disconnect says the key is
 * deleted, in the destructive tint the app uses for what can't be taken back.
 *
 * Stacked for the chat column: one section under another, full width.
 */

/*
 * A vendor's mark, as Enterprise history draws it, loaded when a card is drawn. The marks are SVGs
 * Vite gathers by glob (`@/lib/marks`); every transcript draws the settings cards' registry, so a
 * static import would put that glob in every page that can show any settings card (as
 * manage-organization-card.tsx's provider marks note).
 */
const LazyHarnessMark = lazy(() =>
  import("@/components/agents/harness-mark").then((module) => ({
    default: module.HarnessMark,
  })),
);

function SourceMark({
  source,
  className = "size-5",
}: {
  source: HistorySyncSource;
  className?: string;
}) {
  const words = SOURCE_WORDS[source];
  return (
    <Suspense
      fallback={<span aria-hidden className={`${className} shrink-0`} />}
    >
      <LazyHarnessMark
        className={className}
        id={words.mark}
        name={words.name}
      />
    </Suspense>
  );
}

type Tile = ComponentType<{ className?: string }>;

const TILES = new Map<HistorySyncSource, Tile>();

/**
 * The card's tile mark: the source's own, or the screen's history mark before one is known. Made
 * once per source and kept: the cards call this while they render, and a new component each time
 * would remount the mark on every render. Exported for its tests.
 */
export function tileOf(source: HistorySyncSource | null): Tile {
  if (!source) return IconHistory;
  const made = TILES.get(source);
  if (made) return made;
  const tile = function SourceTile() {
    return <SourceMark className="size-4" source={source} />;
  };
  TILES.set(source, tile);
  return tile;
}

const asText = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

/** The source a call named, as the server reads it, before it has an answer. */
function sourceAsked(args: Record<string, unknown>): HistorySyncSource | null {
  const said = asText(args.source).toLowerCase();
  if (said.startsWith("claude")) return "claude-enterprise";
  if (said.startsWith("chatgpt") || said.startsWith("openai"))
    return "chatgpt-enterprise";
  return null;
}

/** What a call asks for, before it has an answer. */
function askedTitle(args: Record<string, unknown>): string {
  const source = sourceAsked(args);
  const name = source ? SOURCE_WORDS[source].name : "enterprise history";
  switch (args.action) {
    case "sync_now":
      return `Sync ${name} now`;
    case "pause":
      return source ? `Pause ${name}'s hourly sync` : "Pause the hourly sync";
    case "resume":
      return source ? `Resume ${name}'s hourly sync` : "Resume the hourly sync";
    case "disconnect":
      return `Disconnect ${name}`;
    default:
      return "Change enterprise history";
  }
}

export function ManageEnterpriseHistoryCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = historySyncResultOf(output);
  const action = result?.action || asText(args.action);
  if (action === "list")
    return (
      <HistoryListCard
        result={result}
        state={state}
        {...(reason ? { reason } : {})}
      />
    );
  const source = result?.source ?? sourceAsked(args);
  const change = result?.change;
  const synced = result?.syncs.find((one) => one.source === source);
  return (
    <AdminChangeCard
      caption={
        result?.organization
          ? `${result.organization} · ${HISTORY_SYNC_TITLE}`
          : HISTORY_SYNC_TITLE
      }
      footer={
        change && state === "done" && result ? (
          <HistoryChangeBody
            action={action}
            change={change}
            made
            result={result}
            source={source}
            synced={synced}
          />
        ) : null
      }
      icon={tileOf(source)}
      message={reason}
      state={state}
      title={change?.summary ?? askedTitle(args)}
    />
  );
}

/** What disconnecting takes that can't be given back, said beyond the server's rows. */
const KEY_GONE = "The key is deleted for good.";

function HistoryChangeBody({
  action,
  change,
  made,
  headline = false,
  result,
  source,
  synced,
}: {
  action: string;
  change: ChangeView;
  made: boolean;
  headline?: boolean;
  result?: HistorySyncResult;
  source: HistorySyncSource | null;
  synced?: HistorySyncRow | undefined;
}) {
  return (
    <OrgChangeBody
      after={made && synced ? <SyncNow sync={synced} /> : null}
      change={change}
      headline={headline}
      icon={tileOf(source)}
      made={made}
      {...(action === "disconnect" ? { cantUndo: KEY_GONE } : {})}
      {...(made && result ? { screens: result.screens } : {})}
    />
  );
}

/** The source as its own page shows it now: the hourly switch's sentence, and the last sync. */
function SyncNow({ sync }: { sync: HistorySyncRow }) {
  const last = sync.lastSync;
  return (
    <div data-sync-now={sync.source}>
      <CardLabel>Where it stands</CardLabel>
      <CardRows>
        <Item size="sm">
          <ItemContent className="min-w-0">
            <ItemTitle className="w-auto">Sync every hour</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {scheduleSentence(sync)}
            </ItemDescription>
          </ItemContent>
          {/* The screen's own switch, set as it is now, never pressable here. */}
          <Switch
            aria-label="Sync every hour"
            checked={sync.state !== "paused"}
            className="pointer-events-none shrink-0"
            readOnly
            tabIndex={-1}
          />
        </Item>
        {last ? <Separator /> : null}
        {last ? (
          <Item size="sm">
            <ItemContent className="min-w-0">
              <ItemTitle className="w-auto">Last sync</ItemTitle>
              <ItemDescription className="line-clamp-none">
                {last.outcome === "succeeded"
                  ? countsSentence(last.counts)
                  : (last.error ?? "Failed")}
              </ItemDescription>
            </ItemContent>
            <span className="shrink-0 text-muted-foreground text-sm">
              {relativeTime(last.finishedAt)}
            </span>
          </Item>
        ) : null}
      </CardRows>
    </div>
  );
}

/** What the approval card shows while it waits: the same body, before anything is changed. */
export function ManageEnterpriseHistoryApproval({
  change,
  asked,
}: {
  change: unknown;
  asked: Record<string, unknown>;
}) {
  const view = changeViewOf(change);
  if (!view) return null;
  const before = (change as { before?: { source?: unknown } } | null)?.before;
  const source =
    before?.source === "claude-enterprise" ||
    before?.source === "chatgpt-enterprise"
      ? before.source
      : sourceAsked(asked);
  return (
    <HistoryChangeBody
      action={asText(asked.action)}
      change={view}
      headline
      made={false}
      source={source}
    />
  );
}

/* ------------------------------------------------------------------------------------------------
 * The list
 * --------------------------------------------------------------------------------------------- */

function HistoryListCard({
  result,
  state,
  reason,
}: {
  result: HistorySyncResult | undefined;
  state: SettingsToolCardProps["state"];
  reason?: string;
}) {
  const screen = result?.screens[0];
  const connected = result?.syncs.length ?? 0;
  const rows = HISTORY_SOURCES.map((source) => ({
    source,
    sync: result?.syncs.find((one) => one.source === source),
  }));
  return (
    <SettingsReadCard
      caption={
        connected === 0
          ? "Nothing connected"
          : `${connected} of ${HISTORY_SOURCES.length} connected`
      }
      icon={IconHistory}
      state={state}
      title={HISTORY_SYNC_TITLE}
      {...(screen
        ? { link: { to: screen.path, label: openScreen(screen.label) } }
        : {})}
      {...(reason ? { reason } : {})}
    >
      <ListRows
        keyOf={(row) => row.source}
        label={HISTORY_SYNC_TITLE}
        rows={rows}
      >
        {(row) => <SourceRow source={row.source} sync={row.sync} />}
      </ListRows>
    </SettingsReadCard>
  );
}

/** One source, as Enterprise history lists it: its mark, its name, where it stands. */
function SourceRow({
  source,
  sync,
}: {
  source: HistorySyncSource;
  sync: HistorySyncRow | undefined;
}) {
  return (
    <Item data-source={source} data-state={sync?.state ?? "none"} size="sm">
      <ItemMedia>
        <SourceMark source={source} />
      </ItemMedia>
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto">{SOURCE_WORDS[source].name}</ItemTitle>
        <ItemDescription>{syncSummary(sync)}</ItemDescription>
      </ItemContent>
    </Item>
  );
}
