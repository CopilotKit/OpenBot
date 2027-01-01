import { Fragment } from "react";
import { Badge } from "@/components/gallery/frame";
import {
  IconArrowRight,
  IconChevronRight,
  IconFolder,
  IconFolders,
  IconPencil,
  IconShieldCheck,
  IconTrash,
} from "@/components/icons";
import { cn } from "@/lib/utils";
import { AdminChangeCard, CardLabel, CardRows } from "./admin-card-parts";
import { type ChangeView, changeViewOf } from "./admin-tool-results";
import { type CardBot, CardBotOrb, cardBotOf } from "./card-bot";
import { NoteLine, OrgChangeBody } from "./organization-card-parts";
import { type SettingsToolCardProps, spokenName } from "./registry";

/**
 * `manage_bot_folders`: a Bot organizing Bot admin's folders for the person it acts as. Make, rename,
 * move or delete a folder in the Org library or in My bots, or move a Bot between folders. Drawn as
 * the sidebar draws them: the folder's mark, its path as a breadcrumb ("Org library / Company /
 * Sales"), where it was and where it is now, and what a delete moved up.
 *
 * Drawn from the tool's arguments and structured output alone, so it is the same live and after a
 * reload, and for a Bot connected over AG-UI as for a built-in one. Stacked for the chat column.
 */

export type BotFoldersAction =
  | "create_folder"
  | "rename_folder"
  | "move_folder"
  | "delete_folder"
  | "move_bot";

export type BotFoldersResult = {
  action: string;
  folder?: { id: string; name: string; space: string; path: string };
  /** The Bot moved, with its seed and saved finish where the server sends them. */
  bot?: CardBot;
  from?: string;
  to?: string;
  movedUp?: { bots: number; folders: number };
  change?: ChangeView;
};

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);
const text = (value: unknown): string =>
  typeof value === "string" ? value.trim() : "";
const count = (value: unknown): number =>
  typeof value === "number" && Number.isFinite(value) && value >= 0
    ? Math.floor(value)
    : 0;

/** The tool's output as this card reads it, or undefined when it doesn't read as one. */
export function botFoldersResultOf(
  output: Record<string, unknown> | null,
): BotFoldersResult | undefined {
  if (!output || typeof output.action !== "string") return undefined;
  const folder =
    isObject(output.folder) && text(output.folder.id)
      ? {
          id: text(output.folder.id),
          name: text(output.folder.name) || "Folder",
          space: text(output.folder.space),
          path: text(output.folder.path),
        }
      : undefined;
  const bot =
    isObject(output.bot) && text(output.bot.id)
      ? cardBotOf({
          ...output.bot,
          id: text(output.bot.id),
          name: text(output.bot.name) || "A Bot",
        })
      : undefined;
  const movedUp = isObject(output.movedUp)
    ? {
        bots: count(output.movedUp.bots),
        folders: count(output.movedUp.folders),
      }
    : undefined;
  const change = changeViewOf(output);
  return {
    action: output.action,
    ...(folder ? { folder } : {}),
    ...(bot ? { bot } : {}),
    ...(text(output.from) ? { from: text(output.from) } : {}),
    ...(text(output.to) ? { to: text(output.to) } : {}),
    ...(movedUp ? { movedUp } : {}),
    ...(change ? { change } : {}),
  };
}

type IconLike = React.ComponentType<{ className?: string }>;

const ACTION_ICONS: Record<string, IconLike> = {
  create_folder: IconFolder,
  rename_folder: IconPencil,
  move_folder: IconFolder,
  delete_folder: IconTrash,
  move_bot: IconFolders,
};

const iconOf = (action: string): IconLike =>
  ACTION_ICONS[action] ?? IconFolders;

/** What a call asks for, before it has an answer. A folder or Bot named by id is never drawn. */
export function askedBotFoldersTitle(args: Record<string, unknown>): string {
  const folder = spokenName(text(args.folder)) ?? spokenName(text(args.name));
  const bot = spokenName(text(args.bot));
  switch (args.action) {
    case "create_folder":
      return folder ? `Make the folder "${folder}"` : "Make a folder";
    case "rename_folder":
      return folder ? `Rename "${folder}"` : "Rename a folder";
    case "move_folder":
      return folder ? `Move "${folder}"` : "Move a folder";
    case "delete_folder":
      return folder ? `Delete "${folder}"` : "Delete a folder";
    case "move_bot":
      return bot ? `Move ${bot}` : "Move a Bot";
    default:
      return "Bot folders";
  }
}

export function ManageBotFoldersCard({
  args,
  output,
  state,
  reason,
}: SettingsToolCardProps) {
  const result = botFoldersResultOf(output);
  const action = result?.action || text(args.action);
  const made = state === "done" && result !== undefined;
  return (
    <AdminChangeCard
      caption={result?.folder?.path || result?.to || "Bot folders"}
      footer={
        made ? <FoldersChangeBody action={action} result={result} /> : null
      }
      icon={iconOf(action)}
      message={reason}
      state={state}
      title={result?.change?.summary ?? askedBotFoldersTitle(args)}
    />
  );
}

/** What the approval card shows while it waits: the server's before and after, nothing moved yet. */
export function ManageBotFoldersApproval({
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
      after={<StaysShared />}
      change={view}
      headline
      icon={iconOf(text(asked.action))}
      made={false}
    />
  );
}

function FoldersChangeBody({
  action,
  result,
}: {
  action: string;
  result: BotFoldersResult;
}) {
  const body = <MovedRows action={action} result={result} />;
  // Nothing of its own to draw (a server newer than this page): the shared change rows say it.
  if (!body && result.change)
    return (
      <OrgChangeBody
        after={<StaysShared />}
        change={result.change}
        icon={iconOf(action)}
        made
      />
    );
  return (
    <div className="space-y-3">
      {body}
      <StaysShared />
    </div>
  );
}

/** Folders only organize, so every card says nobody gained or lost a Bot. */
function StaysShared() {
  return (
    <NoteLine icon={IconShieldCheck}>
      Folders only organize. Who can use each Bot stays the same.
    </NoteLine>
  );
}

/** What moved, from where to where, as the sidebar draws it. */
function MovedRows({
  action,
  result,
}: {
  action: string;
  result: BotFoldersResult;
}) {
  const { folder, bot, from, to, movedUp } = result;
  if (action === "create_folder" && folder)
    return (
      <div>
        <CardLabel>New folder</CardLabel>
        <CardRows className="bg-background">
          <PathRow path={folder.path || folder.name} />
        </CardRows>
      </div>
    );
  if (action === "delete_folder" && (folder || from)) {
    const path = folder?.path || from || "";
    const parent = path.split(" / ").slice(0, -1);
    const bots = movedUp?.bots ?? 0;
    const folders = movedUp?.folders ?? 0;
    return (
      <div className="space-y-3">
        <div>
          <CardLabel>Deleted</CardLabel>
          <CardRows className="bg-background">
            <PathRow gone path={path} />
          </CardRows>
        </div>
        {bots + folders > 0 && parent.length > 0 ? (
          <div>
            <CardLabel>{movedSaid(bots, folders)} moved up to</CardLabel>
            <CardRows className="bg-background">
              <PathRow path={parent.join(" / ")} />
            </CardRows>
          </div>
        ) : null}
      </div>
    );
  }
  if (
    (action === "rename_folder" ||
      action === "move_folder" ||
      action === "move_bot") &&
    from &&
    to
  )
    return (
      <div className="space-y-3">
        {action === "move_bot" && bot ? (
          <CardRows className="bg-background">
            <div
              className="flex items-center gap-2.5 px-3 py-2.5"
              data-bot={bot.id}
            >
              <CardBotOrb bot={bot} size={24} />
              <span className="min-w-0 flex-1 truncate font-medium text-sm">
                {bot.name}
              </span>
            </div>
          </CardRows>
        ) : null}
        <div>
          <CardLabel>
            {action === "rename_folder" ? "Renamed" : "Moved"}
          </CardLabel>
          <CardRows className="bg-background">
            <PathRow path={from} was />
            <div className="flex items-center gap-2 border-border border-t px-3 py-2.5">
              <IconArrowRight
                aria-label="now"
                className="size-3.5 shrink-0 text-muted-foreground"
              />
              <Path path={to} />
            </div>
          </CardRows>
        </div>
      </div>
    );
  return null;
}

/** "2 Bots and 1 folder": what a delete moved up. */
function movedSaid(bots: number, folders: number): string {
  const parts = [
    bots > 0 ? `${bots} ${bots === 1 ? "Bot" : "Bots"}` : "",
    folders > 0 ? `${folders} ${folders === 1 ? "folder" : "folders"}` : "",
  ].filter(Boolean);
  return parts.join(" and ");
}

/** One path as a row: the folder mark and its breadcrumb, struck through when it's what it was. */
function PathRow({
  path,
  was = false,
  gone = false,
}: {
  path: string;
  was?: boolean;
  gone?: boolean;
}) {
  return (
    <div
      className="flex items-center gap-2 px-3 py-2.5"
      data-path={path}
      data-was={was ? "" : undefined}
    >
      <IconFolder
        aria-hidden="true"
        className="size-4 shrink-0 text-muted-foreground"
      />
      <Path path={path} was={was || gone} />
      {gone ? (
        <span className="ml-auto shrink-0">
          <Badge tone="negative">Deleted</Badge>
        </span>
      ) : null}
    </div>
  );
}

/** "Org library / Company / Sales" as a breadcrumb: the last step is the folder itself. */
function Path({ path, was = false }: { path: string; was?: boolean }) {
  const steps = path.split(" / ").filter(Boolean);
  return (
    <span
      aria-label={path}
      className={cn(
        "flex min-w-0 flex-1 flex-wrap items-center gap-x-1 gap-y-0.5 text-sm",
        was && "text-muted-foreground line-through decoration-foreground/30",
      )}
      role="img"
    >
      {steps.map((step, index) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: two steps of one path may share a name
        <Fragment key={index}>
          {index > 0 ? (
            <IconChevronRight
              aria-hidden="true"
              className="size-3 shrink-0 text-muted-foreground"
            />
          ) : null}
          <span
            className={cn(
              "min-w-0 break-words",
              index === steps.length - 1 && !was
                ? "font-medium text-foreground"
                : "text-muted-foreground",
            )}
          >
            {step}
          </span>
        </Fragment>
      ))}
    </span>
  );
}
