import type { ComponentType } from "react";
import { ChannelAvatar } from "@/components/channels/avatar";
import { Badge } from "@/components/gallery/frame";
import {
  IconArrowsVertical,
  IconChevronRight,
  IconFolder,
  IconFolders,
  IconPencil,
  IconPinFilled,
  IconRobot,
  IconShieldCheck,
} from "@/components/icons";
import { finishAttributes } from "@/lib/finish";
import { cn } from "@/lib/utils";
import { AdminChangeCard, CardLabel, CardRows } from "./admin-card-parts";
import { type ChangeView, changeViewOf } from "./admin-tool-results";
import {
  NoteLine,
  NothingListed,
  OrgChangeBody,
} from "./organization-card-parts";
import { type SettingsToolCardProps, spokenName } from "./registry";
import { SettingsReadCard } from "./settings-read-card";

/**
 * `arrange_my_bots`: the person's own order of their Bots in the Bot rail, asked of a Bot. Show it,
 * move a Bot, make a group of Bots, rename, fold, move or remove a group. Drawn as the rail draws
 * it: each Bot's orb and name, pinned Bots first, and each group as its heading with its Bots under
 * it. A change is the card every settings change leaves, then the order as it is now, with what
 * moved marked.
 *
 * Drawn from the tool's arguments and structured output alone, so it is the same live and after a
 * reload, and for a Bot connected over AG-UI as for a built-in one. Stacked for the chat column.
 */

export type ArrangedBot = {
  id: string;
  name: string;
  pinned: boolean;
  /** What the Bot's colour is drawn from: its orb's seed, and the finish it saved, if any. */
  seed: string;
  finish: string | null;
};
export type ArrangedGroup = {
  id: string;
  name: string;
  folded: boolean;
  bots: ArrangedBot[];
};
export type ArrangedEntry =
  | { kind: "bot"; bot: ArrangedBot }
  | { kind: "group"; group: ArrangedGroup };

export type ArrangeResult = {
  action: string;
  order: ArrangedEntry[];
  /** The Bot or group the change was about. */
  bot?: { id: string; name: string };
  group?: { id: string; name: string };
  change?: ChangeView;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";

function botOf(value: unknown): ArrangedBot | undefined {
  if (!isObject(value)) return undefined;
  const id = text(value.botId) || text(value.id);
  if (!id) return undefined;
  return {
    id,
    name: text(value.name) || "A Bot",
    pinned: value.pinned === true,
    seed: text(value.avatarSeed) || id,
    finish: text(value.finish) || null,
  };
}

function groupOf(value: unknown): ArrangedGroup | undefined {
  if (!isObject(value) || !text(value.id)) return undefined;
  return {
    id: text(value.id),
    name: text(value.name) || "Group",
    folded: value.folded === true,
    bots: (Array.isArray(value.bots) ? value.bots : [])
      .map(botOf)
      .filter((one) => one !== undefined),
  };
}

/** The rail's order, top to bottom: `order.entries` as the server keeps it, or a bare list. */
function orderOf(value: unknown): ArrangedEntry[] {
  const entries = isObject(value) ? value.entries : value;
  if (!Array.isArray(entries)) return [];
  return entries.flatMap((entry): ArrangedEntry[] => {
    if (!isObject(entry)) return [];
    if (entry.kind === "group") {
      const group = groupOf(entry.group);
      return group ? [{ kind: "group", group }] : [];
    }
    if (entry.kind === "bot") {
      const bot = botOf(entry.bot);
      return bot ? [{ kind: "bot", bot }] : [];
    }
    // A kind this page doesn't know yet (a newer server) is left out, never guessed at.
    return [];
  });
}

const named = (value: unknown): { id: string; name: string } | undefined =>
  isObject(value) && text(value.id)
    ? { id: text(value.id), name: text(value.name) }
    : undefined;

/** The tool's output as this card reads it, or undefined when it doesn't read as one. */
export function arrangeResultOf(
  output: Record<string, unknown> | null,
): ArrangeResult | undefined {
  if (!output || typeof output.action !== "string") return undefined;
  const bot = named(output.bot);
  const group = named(output.group);
  const change = changeViewOf(output);
  return {
    action: output.action,
    order: orderOf(output.order),
    ...(bot ? { bot } : {}),
    ...(group ? { group } : {}),
    ...(change ? { change } : {}),
  };
}

type IconLike = ComponentType<{ className?: string }>;

const ACTION_ICONS: Record<string, IconLike> = {
  show: IconRobot,
  move: IconArrowsVertical,
  create_group: IconFolder,
  rename_group: IconPencil,
  fold_group: IconFolder,
  move_group: IconArrowsVertical,
  remove_group: IconFolders,
};

const iconOf = (action: string): IconLike => ACTION_ICONS[action] ?? IconRobot;

/** What a call asks for, before it has an answer. A Bot or group named by id is never drawn. */
export function askedArrangeTitle(args: Record<string, unknown>): string {
  const bot = spokenName(text(args.bot));
  const group = spokenName(text(args.group)) ?? spokenName(text(args.name));
  switch (args.action) {
    case "move":
      return bot ? `Move ${bot} in your Bots` : "Move a Bot in your Bots";
    case "create_group":
      return group ? `Group your Bots as "${group}"` : "Make a group of Bots";
    case "rename_group":
      return group ? `Rename the group "${group}"` : "Rename a group";
    case "fold_group":
      return args.folded === false
        ? group
          ? `Unfold "${group}"`
          : "Unfold a group"
        : group
          ? `Fold "${group}"`
          : "Fold a group";
    case "move_group":
      return group ? `Move the group "${group}"` : "Move a group";
    case "remove_group":
      return group ? `Remove the group "${group}"` : "Remove a group";
    default:
      return "Your Bots";
  }
}

export function ArrangeMyBotsCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = arrangeResultOf(output);
  const action = result?.action || text(args.action);
  if (action === "show")
    return (
      <SettingsReadCard
        caption={countSaid(result?.order ?? [])}
        icon={IconRobot}
        state={result || state !== "done" ? state : "failed"}
        title="Your Bots"
        {...(reason ? { reason } : {})}
      >
        {result && result.order.length > 0 ? (
          <OrderRows order={result.order} />
        ) : (
          <NothingListed>No Bots yet.</NothingListed>
        )}
      </SettingsReadCard>
    );
  const made = state === "done" && result !== undefined;
  return (
    <AdminChangeCard
      caption="Your Bots"
      footer={made ? <ArrangedBody result={result} /> : null}
      icon={iconOf(action)}
      message={reason}
      state={state}
      title={result?.change?.summary ?? askedArrangeTitle(args)}
    />
  );
}

/** What the approval card shows while it waits: the server's before and after, nothing moved yet. */
export function ArrangeMyBotsApproval({
  change,
  asked,
}: {
  change: unknown;
  asked: Record<string, unknown>;
}) {
  const view = changeViewOf(change);
  if (!view) return null;
  return (
    <OrgChangeBody
      after={<OnlyYours />}
      change={view}
      headline
      icon={iconOf(text(asked.action))}
      made={false}
    />
  );
}

function ArrangedBody({ result }: { result: ArrangeResult }) {
  if (result.order.length === 0)
    return result.change ? (
      <OrgChangeBody
        after={<OnlyYours />}
        change={result.change}
        icon={iconOf(result.action)}
        made
      />
    ) : (
      <OnlyYours />
    );
  return (
    <div className="space-y-3">
      <div>
        <CardLabel>Your Bots now</CardLabel>
        <OrderRows
          changed={result.group?.id ?? result.bot?.id}
          order={result.order}
        />
      </div>
      <OnlyYours />
    </div>
  );
}

/** The order is each person's own, so every change says nobody else's rail moved. */
function OnlyYours() {
  return (
    <NoteLine icon={IconShieldCheck}>
      Only your own list changes. Nobody else's Bots move.
    </NoteLine>
  );
}

/** "5 Bots · 2 groups". */
function countSaid(order: readonly ArrangedEntry[]): string {
  const groups = order.filter((entry) => entry.kind === "group").length;
  const bots = order.reduce(
    (sum, entry) => sum + (entry.kind === "bot" ? 1 : entry.group.bots.length),
    0,
  );
  const said = `${bots} ${bots === 1 ? "Bot" : "Bots"}`;
  return groups > 0
    ? `${said} · ${groups} ${groups === 1 ? "group" : "groups"}`
    : said;
}

/** The rail's order as rows: Bots with their orb, groups as a heading with their Bots under it. */
function OrderRows({
  order,
  changed,
}: {
  order: readonly ArrangedEntry[];
  changed?: string | undefined;
}) {
  return (
    <CardRows className="bg-background p-1">
      <ul aria-label="Your Bots" className="flex flex-col gap-0.5">
        {order.map((entry) =>
          entry.kind === "bot" ? (
            <li key={`bot:${entry.bot.id}`}>
              <BotRow bot={entry.bot} changed={changed === entry.bot.id} />
            </li>
          ) : (
            <li key={`group:${entry.group.id}`}>
              <GroupRows changed={changed} group={entry.group} />
            </li>
          ),
        )}
      </ul>
    </CardRows>
  );
}

function BotRow({
  bot,
  changed,
  inGroup = false,
}: {
  bot: ArrangedBot;
  changed: boolean;
  inGroup?: boolean;
}) {
  return (
    <div
      className={cn(
        "flex items-center gap-2.5 rounded-md px-2.5 py-2",
        inGroup && "pl-6",
        // What moved is marked as the rail marks a selected Bot, in that Bot's colour.
        changed && "bg-bot-selected",
      )}
      {...finishAttributes(bot.seed, bot.finish)}
      data-bot={bot.id}
      data-changed={changed ? "" : undefined}
      data-pinned={bot.pinned ? "" : undefined}
    >
      <ChannelAvatar participantIds={[bot.id]} size={24} />
      <span className="min-w-0 flex-1 truncate text-sm">{bot.name}</span>
      {bot.pinned ? (
        <IconPinFilled
          aria-label="Pinned"
          className="size-3.5 shrink-0 text-muted-foreground"
        />
      ) : null}
    </div>
  );
}

function GroupRows({
  group,
  changed,
}: {
  group: ArrangedGroup;
  changed?: string | undefined;
}) {
  const marked = changed === group.id;
  return (
    <div
      className={cn("rounded-md", marked && "bg-accent")}
      data-changed={marked ? "" : undefined}
      data-folded={group.folded ? "" : undefined}
      data-group={group.id}
    >
      <div className="flex items-center gap-2 px-2.5 pt-2 pb-1 text-muted-foreground text-xs">
        <IconChevronRight
          aria-hidden
          className={cn("size-3.5 shrink-0", !group.folded && "rotate-90")}
        />
        <span className="min-w-0 flex-1 truncate font-medium">
          {group.name}
        </span>
        {group.folded ? <Badge>Folded</Badge> : null}
      </div>
      {group.folded ? null : (
        <ul aria-label={group.name} className="flex flex-col gap-0.5">
          {group.bots.map((bot) => (
            <li key={bot.id}>
              <BotRow bot={bot} changed={changed === bot.id} inGroup />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
