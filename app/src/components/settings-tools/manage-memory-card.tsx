import { formatDateTime } from "@openbot/shared/time-text";
import { AbstractAvatar } from "@/components/agents/abstract-avatar";
import { IconBrain, IconPlugConnected } from "@/components/icons";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { CardRows, ChangeRows } from "./admin-card-parts";
import { changeViewOf } from "./admin-tool-results";
import {
  BringOverProposal,
  BringOverResult,
  bringOverOf,
  MemoryPromptBody,
} from "./bring-memory-over-card";
import type { SettingsApprovalBody, SettingsToolCardProps } from "./registry";
import {
  SettingsChangeCard,
  type SettingsChangeState,
} from "./settings-change-card";
import {
  counted,
  isObject,
  Reach,
  SwitchLook,
  screenLinkOf,
  text,
} from "./skills-card-parts";

/**
 * `manage_memory`, drawn: a memory's words changed, a memory turned on or off, or an app source
 * added, read again, paused, resumed or removed. A memory reads as its row on the Memory page (the fact, where it
 * came from, and its switch), and a source as its row under App sources (its name, the Bot that
 * reads it, when it last read, and its switch).
 */

type Action =
  | "update"
  | "turn_off"
  | "turn_on"
  | "add_source"
  | "sync_source"
  | "remove_source"
  | "pause_source"
  | "resume_source"
  | "get_prompt"
  | "bring_over";

const ACTIONS = new Set<string>([
  "update",
  "turn_off",
  "turn_on",
  "add_source",
  "sync_source",
  "remove_source",
  "pause_source",
  "resume_source",
  "get_prompt",
  "bring_over",
]);

const actionOf = (value: unknown): Action | null =>
  typeof value === "string" && ACTIONS.has(value) ? (value as Action) : null;

type Memory = {
  content: string;
  enabled: boolean;
  source: string | null;
};

type Source = {
  title: string;
  bot: {
    id: string;
    name: string;
    avatarSeed: string;
    finish: string | null;
  } | null;
  enabled: boolean;
  syncStatus: string;
  lastSyncAt: string | null;
  imported: number | null;
};

export function memoryOf(value: unknown): Memory | null {
  if (!isObject(value) || !text(value.content)) return null;
  return {
    content: text(value.content),
    enabled: value.enabled !== false,
    source: text(value.source) || null,
  };
}

export function sourceOf(value: unknown): Source | null {
  if (!isObject(value) || !text(value.title)) return null;
  const bot = isObject(value.bot) && text(value.bot.name) ? value.bot : null;
  return {
    title: text(value.title),
    bot: bot
      ? {
          id: text(bot.id) || text(bot.name),
          name: text(bot.name),
          avatarSeed: text(bot.avatarSeed) || text(bot.id) || text(bot.name),
          finish: text(bot.finish) || null,
        }
      : null,
    enabled: value.enabled !== false,
    syncStatus: text(value.syncStatus),
    lastSyncAt: text(value.lastSyncAt) || null,
    imported: typeof value.imported === "number" ? value.imported : null,
  };
}

/** Where a source stands, as App sources says it. */
export function syncWords(source: {
  enabled: boolean;
  syncStatus: string;
  lastSyncAt: string | null;
}): string {
  const status = !source.enabled
    ? "Turned off"
    : source.syncStatus === "succeeded"
      ? "Up to date"
      : // The server's statuses (memory/types.ts): idle, running, succeeded, error. `pending` is a
        // source not added yet, on the approval card.
        source.syncStatus === "running"
        ? "Reading now"
        : source.syncStatus === "pending" || source.syncStatus === "idle"
          ? "Waiting to read"
          : source.syncStatus === "error"
            ? "Couldn't read it"
            : source.syncStatus;
  const when = source.lastSyncAt ? new Date(source.lastSyncAt) : null;
  const last =
    when && !Number.isNaN(when.getTime())
      ? `Last read ${formatDateTime(when)}`
      : null;
  return [status, last].filter(Boolean).join(" · ");
}

/** One memory, as the Memory page draws its row: the fact, where it came from, and its switch. */
export function MemoryRow({
  memory,
  was,
  note,
}: {
  memory: Memory;
  /** Its words before a change, struck through under the new ones. */
  was?: string | null;
  /** What the change means, under where it came from. */
  note?: string;
}) {
  const from = memory.source ? `From ${memory.source}` : "Added by you";
  return (
    <Item data-memory size="sm">
      <ItemContent className="min-w-0">
        <ItemTitle className="line-clamp-none w-auto whitespace-pre-wrap break-words">
          {memory.content}
        </ItemTitle>
        {was ? (
          <p
            className="whitespace-pre-wrap break-words text-muted-foreground text-sm line-through decoration-foreground/30"
            data-was
          >
            {was}
          </p>
        ) : null}
        <ItemDescription className="line-clamp-none">
          {memory.enabled ? from : `${from} · Turned off`}
        </ItemDescription>
        {note ? <p className="text-muted-foreground text-xs">{note}</p> : null}
      </ItemContent>
      <ItemActions>
        <SwitchLook on={memory.enabled} />
      </ItemActions>
    </Item>
  );
}

/** One app source, as App sources draws its row, with the Bot that reads it. */
export function SourceRow({
  source,
  removed = false,
  note,
}: {
  source: Source;
  removed?: boolean;
  /** What the change means, under the row's details: a source paused or resumed. */
  note?: string;
}) {
  const detail = [
    source.bot ? `Read by ${source.bot.name}` : null,
    source.imported === null
      ? null
      : `${counted(source.imported, "memory", "memories")} read in`,
  ]
    .filter(Boolean)
    .join(" · ");
  return (
    <Item data-source={source.title} size="sm">
      {source.bot ? (
        <ItemMedia>
          <AbstractAvatar
            finish={source.bot.finish}
            name={source.bot.name}
            seed={source.bot.avatarSeed}
            size={32}
          />
        </ItemMedia>
      ) : (
        <ItemMedia variant="icon">
          <IconPlugConnected />
        </ItemMedia>
      )}
      <ItemContent className="min-w-0">
        <ItemTitle className="w-auto min-w-0">
          <span className="truncate">{source.title}</span>
        </ItemTitle>
        <ItemDescription className="line-clamp-none">
          {removed
            ? "Removed. It no longer reads in new records."
            : syncWords(source)}
        </ItemDescription>
        {detail ? (
          <p className="text-muted-foreground text-xs">{detail}</p>
        ) : null}
        {note ? <p className="text-muted-foreground text-xs">{note}</p> : null}
      </ItemContent>
      {removed ? null : (
        <ItemActions>
          <SwitchLook on={source.enabled} />
        </ItemActions>
      )}
    </Item>
  );
}

/** The card's title: what it asks for while it waits, and what was done once it ran. */
export function memoryTitle(action: Action | null, done: boolean): string {
  switch (action) {
    case "update":
      return done ? "Memory updated" : "Update a memory";
    case "turn_off":
      return done ? "Memory turned off" : "Turn off a memory";
    case "turn_on":
      return done ? "Memory turned on" : "Turn on a memory";
    case "add_source":
      return done ? "Memory source added" : "Add a memory source";
    case "sync_source":
      return done ? "Memory source reading now" : "Read a memory source now";
    case "remove_source":
      return done ? "Memory source removed" : "Remove a memory source";
    case "pause_source":
      return done ? "Memory source paused" : "Pause a memory source";
    case "resume_source":
      return done ? "Memory source resumed" : "Resume a memory source";
    case "get_prompt":
      return "The memory prompt";
    case "bring_over":
      return done
        ? "Memory brought over"
        : "Bring memory from another assistant";
    default:
      return done ? "Memory changed" : "Change your memory";
  }
}

const LABELS: Partial<
  Record<Action, Partial<Record<SettingsChangeState, string>>>
> = {
  add_source: { running: "Adding", done: "Added", refused: "Not added" },
  sync_source: { running: "Starting", done: "Started", refused: "Not started" },
  remove_source: {
    running: "Removing",
    done: "Removed",
    refused: "Not removed",
  },
  pause_source: { running: "Pausing", done: "Paused", refused: "Not paused" },
  resume_source: {
    running: "Resuming",
    done: "Resumed",
    refused: "Not resumed",
  },
  get_prompt: { running: "Getting it", done: "Ready to copy" },
  bring_over: { running: "Adding", done: "Added", refused: "Not added" },
};

/** What a memory turned on or off means for the Bots. */
const NOTE: Partial<Record<Action, string>> = {
  turn_on: "Your Bots use it again.",
  turn_off: "Your Bots don't use it until you turn it back on.",
  pause_source:
    "It reads nothing new until you turn it back on. What it already read in stays.",
  resume_source: "It reads again shortly, then every 15 minutes.",
};

function MemoryBody({
  action,
  memory,
  source,
  change,
  made,
}: {
  action: Action | null;
  memory: Memory | null;
  source: Source | null;
  change: unknown;
  made: boolean;
}) {
  const view = changeViewOf(change);
  // The words before an edit: the server's own row for it.
  const was =
    action === "update"
      ? (view?.changes.find((row) => row.before && row.after)?.before ?? null)
      : null;
  const note = action ? NOTE[action] : undefined;
  return (
    <div className="flex flex-col gap-3" data-skills-card="manage_memory">
      {memory ? (
        <CardRows>
          <MemoryRow
            memory={memory}
            was={was}
            {...(note && made ? { note } : {})}
          />
        </CardRows>
      ) : null}
      {source ? (
        <CardRows>
          <SourceRow
            removed={made && action === "remove_source"}
            source={source}
            {...(note && made && !memory ? { note } : {})}
          />
        </CardRows>
      ) : null}
      {!memory && !source && view && view.changes.length > 0 ? (
        <ChangeRows changes={view.changes} icon={IconBrain} />
      ) : null}
      <Reach
        affected={view?.affected.summary ? view.affected : null}
        made={made}
      />
    </div>
  );
}

export function ManageMemoryCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const action = actionOf(output?.action) ?? actionOf(args.action);
  const memory = memoryOf(output?.memory);
  const source = sourceOf(output?.source);
  const link = state === "done" ? screenLinkOf(output?.screens) : undefined;
  const labels = action ? LABELS[action] : undefined;
  // Bringing memory over: the prompt to copy, or what came over, each drawn as its screen draws it.
  const prompt = text(output?.prompt);
  const brought = bringOverOf(output?.bringOver);
  const lead =
    state !== "done" ? undefined : prompt ? (
      <MemoryPromptBody prompt={prompt} />
    ) : brought ? (
      <BringOverResult brought={brought} />
    ) : memory || source ? (
      <MemoryBody
        action={action}
        change={output}
        made
        memory={memory}
        source={source}
      />
    ) : undefined;
  return (
    <SettingsChangeCard
      change={null}
      icon={IconBrain}
      lead={lead}
      state={state}
      title={memoryTitle(action, state === "done")}
      {...(labels ? { stateLabels: labels } : {})}
      {...(reason ? { reason } : {})}
      {...(link ? { link } : {})}
    />
  );
}

/** What the approval card shows while it waits: the change in a sentence, and the memory or source. */
export const ManageMemoryApproval: SettingsApprovalBody = ({
  args,
  change,
}) => {
  const action = actionOf(args.action);
  const record = change as unknown as Record<string, unknown>;
  const after = isObject(change.after) ? change.after : {};
  const before = isObject(change.before) ? change.before : {};
  const memory =
    memoryOf(record.memory) ??
    memoryOf(after.memory) ??
    memoryOf(before.memory);
  const source =
    sourceOf(record.source) ??
    sourceOf(after.source) ??
    sourceOf(before.source);
  const brought = bringOverOf(record.bringOver) ?? bringOverOf(after.bringOver);
  if (action === "bring_over" && brought) {
    const view = changeViewOf(change);
    return (
      <div className="flex flex-col gap-3" data-skills-approval="manage_memory">
        {change.summary ? <p className="text-sm">{change.summary}</p> : null}
        <BringOverProposal brought={brought} />
        <Reach
          affected={view?.affected.summary ? view.affected : null}
          made={false}
        />
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-3" data-skills-approval="manage_memory">
      {/* The card's header says what it asks; the body starts with the change in a sentence. */}
      {change.summary ? <p className="text-sm">{change.summary}</p> : null}
      <MemoryBody
        action={action}
        change={change}
        made={false}
        memory={memory}
        source={source}
      />
    </div>
  );
};
