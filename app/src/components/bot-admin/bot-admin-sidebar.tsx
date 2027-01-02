import {
  DEFAULT_BOT_ENGINE,
  OPENBOT_HARNESS_NAME,
} from "@openbot/shared/harnesses";
import { useMutation, useQuery } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
  createContext,
  type ReactNode,
  useContext,
  useMemo,
  useState,
} from "react";
import { BotOrb } from "@/components/agents/bot-orb";
import {
  IconArrowRight,
  IconChevronRight,
  IconDots,
  IconFolder,
  IconHome,
  IconPencil,
  IconPlus,
  IconTrash,
} from "@/components/icons";
import { ConfirmDialog } from "@/components/layout/confirm-dialog";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";
import { createAgentMutationOptions } from "@/lib/agents/mutations";
import { agentListQueryOptions } from "@/lib/agents/queries";
import type { CreateBotRequest } from "@/lib/api/generated/model";
import { useBotAdmin } from "@/lib/bot-admin/use-bot-admin";
import {
  createBotFolderMutationOptions,
  deleteBotFolderMutationOptions,
  placeBotMutationOptions,
  updateBotFolderMutationOptions,
} from "@/lib/bot-folders/mutations";
import {
  botFoldersQueryOptions,
  botPlacesQueryOptions,
} from "@/lib/bot-folders/queries";
import {
  type BotTrees,
  buildBotTrees,
  type FolderNode,
  type FolderSpace,
  folderAndBelow,
  foldersWithPaths,
  SPACE_NAME,
  type SpaceTree,
  type TreeBot,
} from "@/lib/bot-folders/tree";
import { stopIfReadOnly } from "@/lib/licence/read-only";
import {
  type Failure,
  failureOf,
  failureSaid,
  loadFailure,
} from "@/lib/load-failure";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * Bot admin's sidebar: Home, then the Org library (curated by admins, seen by everyone), the person's
 * own My bots (private until they share one), and Shared with me (every other Bot they can use).
 *
 * Folders nest, open and close, and say how many Bots they hold. A + on a section or a folder makes a
 * Bot or a folder right there; a folder's menu renames, moves or deletes it, and a Bot's menu moves
 * it. What a person may change is the server's verdict (`canAddToLibrary`, a folder's `canEdit`, a
 * Bot's `mine`), never worked out here. A refusal is shown in the server's words.
 *
 * FOLDERS ONLY ORGANIZE: putting a Bot in the Org library shares it with nobody.
 *
 * Draws nothing unless the server offers Bot admin to this person (`useBotAdmin`).
 */
export function BotAdminSidebar(props: {
  currentBotId?: string;
  onHome?(): void;
  onPickBot(botId: string): void;
  onNewBot(botId: string): void;
}) {
  const botAdmin = useBotAdmin();
  if (!botAdmin) return null;
  return <BotAdminTree {...props} />;
}

/** A new Bot starts private. Its Sharing tab is where its creator chooses who can use it. */
export function useBotAdminNavigation() {
  const navigate = useNavigate();
  return {
    onHome: () => void navigate({ to: "/bot-admin" }),
    onPickBot: (id: string) =>
      void navigate({ to: "/bot-admin/$botId", params: { botId: id } }),
    onNewBot: (id: string) =>
      void navigate({
        to: "/bot-admin/$botId/sharing",
        params: { botId: id },
      }),
  };
}

/**
 * What "New bot here" makes: a Bot that runs inside OpenBot, private, on the engine new Bots are made
 * on, as the New Bot sheet makes one from a name alone (`new-bot-sheet.tsx`). No model: it follows
 * the default until the person picks one. It starts with none of the admin's connected apps: they
 * give it apps on its page.
 */
const UNTITLED_BOT = "Untitled bot";
const NEW_BOT: CreateBotRequest = {
  name: UNTITLED_BOT,
  title: `Powered by ${OPENBOT_HARNESS_NAME}`,
  roleDescription: `You are ${UNTITLED_BOT}. Help the people you work with on whatever they bring you, clearly and briefly.`,
  visibility: "private",
  harness: DEFAULT_BOT_ENGINE,
  connectedApps: "none",
};

const NEW_FOLDER = "New folder";

/** Where something can be moved to: a place, and a folder in it or the top (null). */
type Target = { space: FolderSpace; folderId: string | null; label: string };

type TreeActions = {
  trees: BotTrees;
  canAddToLibrary: boolean;
  currentBotId?: string;
  busy: boolean;
  isOpen(folderId: string): boolean;
  toggle(folderId: string): void;
  renamingId: string | null;
  rename(folderId: string, name: string): void;
  stopRenaming(): void;
  startRenaming(folderId: string): void;
  newFolder(space: FolderSpace, parentId: string | null): void;
  newBot(space: FolderSpace, folderId: string | null): void;
  moveFolder(node: FolderNode, parentId: string | null): void;
  moveBot(botId: string, target: Target): void;
  askDelete(node: FolderNode): void;
  pickBot(botId: string): void;
  /** Every folder's path in its place ("Company / Sales"), by id. */
  paths: Map<string, string>;
};

const Actions = createContext<TreeActions | null>(null);

function useActions(): TreeActions {
  const actions = useContext(Actions);
  if (!actions)
    throw new Error("A Bot admin row is drawn outside its sidebar.");
  return actions;
}

function BotAdminTree({
  currentBotId,
  onHome,
  onPickBot,
  onNewBot,
}: {
  currentBotId?: string;
  onHome?(): void;
  onPickBot(botId: string): void;
  onNewBot(botId: string): void;
}) {
  const folders = useQuery(botFoldersQueryOptions());
  const places = useQuery(botPlacesQueryOptions());
  const bots = useQuery(agentListQueryOptions());

  const createFolder = useMutation(createBotFolderMutationOptions(queryClient));
  const updateFolder = useMutation(updateBotFolderMutationOptions(queryClient));
  const deleteFolder = useMutation(deleteBotFolderMutationOptions(queryClient));
  const place = useMutation(placeBotMutationOptions(queryClient));
  const createBot = useMutation(createAgentMutationOptions(queryClient));

  const [closed, setClosed] = useState<ReadonlySet<string>>(new Set());
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [problem, setProblem] = useState<Failure | null>(null);
  const [deleting, setDeleting] = useState<FolderNode | null>(null);

  const trees = useMemo(
    () =>
      folders.data && places.data && bots.data
        ? buildBotTrees(folders.data.folders, places.data, bots.data)
        : null,
    [folders.data, places.data, bots.data],
  );
  const paths = useMemo(() => {
    const map = new Map<string, string>();
    if (trees)
      for (const space of ["library", "mine"] as const)
        for (const { node, path } of foldersWithPaths(trees[space]))
          map.set(node.folder.id, path);
    return map;
  }, [trees]);

  const open = (folderId: string) =>
    setClosed((now) => {
      if (!now.has(folderId)) return now;
      const next = new Set(now);
      next.delete(folderId);
      return next;
    });

  /** Runs a write, keeping its refusal to show in the server's words. */
  const attempt = async (write: () => Promise<unknown>, otherwise: string) => {
    setProblem(null);
    try {
      await write();
    } catch (error) {
      setProblem(failureOf(error, otherwise));
    }
  };

  const busy =
    createFolder.isPending ||
    updateFolder.isPending ||
    place.isPending ||
    createBot.isPending;

  const actions: TreeActions | null = trees && {
    trees,
    canAddToLibrary: folders.data?.canAddToLibrary === true,
    currentBotId,
    busy,
    paths,
    isOpen: (folderId) => !closed.has(folderId),
    toggle: (folderId) =>
      setClosed((now) => {
        const next = new Set(now);
        if (next.has(folderId)) next.delete(folderId);
        else next.add(folderId);
        return next;
      }),
    renamingId,
    startRenaming: (folderId) => setRenamingId(folderId),
    stopRenaming: () => setRenamingId(null),
    rename: (folderId, name) => {
      setRenamingId(null);
      void attempt(
        () => updateFolder.mutateAsync({ folderId, change: { name } }),
        "Couldn't rename that folder.",
      );
    },
    newFolder: (space, parentId) => {
      if (parentId) open(parentId);
      void attempt(async () => {
        const folder = await createFolder.mutateAsync({
          name: NEW_FOLDER,
          space,
          parentId,
        });
        setRenamingId(folder.id);
      }, "Couldn't make that folder.");
    },
    newBot: (space, folderId) => {
      if (stopIfReadOnly()) return;
      if (folderId) open(folderId);
      void attempt(async () => {
        const bot = await createBot.mutateAsync(NEW_BOT);
        try {
          await place.mutateAsync({ botId: bot.id, space, folderId });
        } finally {
          // The Bot is made either way: it opens, and a refused move is said beside the tree.
          onNewBot(bot.id);
        }
      }, "Couldn't make that Bot.");
    },
    moveFolder: (node, parentId) => {
      if (parentId) open(parentId);
      void attempt(
        () =>
          updateFolder.mutateAsync({
            folderId: node.folder.id,
            change: { parentId },
          }),
        "Couldn't move that folder.",
      );
    },
    moveBot: (botId, target) => {
      if (target.folderId) open(target.folderId);
      void attempt(
        () =>
          place.mutateAsync({
            botId,
            space: target.space,
            folderId: target.folderId,
          }),
        "Couldn't move that Bot.",
      );
    },
    askDelete: (node) => {
      deleteFolder.reset();
      setDeleting(node);
    },
    pickBot: onPickBot,
  };

  const loadError = [folders.error, places.error, bots.error].filter(
    (error) => error !== null,
  );
  const deletingParent =
    deleting?.folder.parentId == null
      ? undefined
      : paths.get(deleting.folder.parentId);
  const deletingSpace = (deleting?.folder.space ?? "mine") as FolderSpace;

  return (
    <nav
      aria-label="Bot admin"
      className="bot-tree flex min-w-0 flex-col gap-4 p-2"
    >
      {onHome ? (
        <button
          aria-current={currentBotId === undefined ? "page" : undefined}
          className={cn(
            ROW,
            "bot-tree-row gap-2.5 pl-2.5 aria-[current=page]:bg-foreground/5 aria-[current=page]:font-medium",
          )}
          onClick={onHome}
          type="button"
        >
          <IconHome
            aria-hidden="true"
            className="size-4 text-muted-foreground"
          />
          Home
        </button>
      ) : null}

      {problem ? (
        <p className="px-2.5 text-destructive text-xs" role="alert">
          {failureSaid(problem)}
        </p>
      ) : null}

      {folders.isPending ||
      places.isPending ||
      bots.isPending ? null : loadError.length > 0 ? (
        <p className="px-2.5 text-destructive text-xs" role="alert">
          {loadFailure(
            loadError,
            "Couldn't load your Bots. Try again in a moment.",
          )}
        </p>
      ) : actions ? (
        <Actions.Provider value={actions}>
          <Section
            canAdd={actions.canAddToLibrary}
            note="Curated by Admins"
            space="library"
            tree={actions.trees.library}
          />
          <Section
            canAdd
            note="Private until shared"
            space="mine"
            tree={actions.trees.mine}
          />
          <SharedSection bots={actions.trees.shared} />
        </Actions.Provider>
      ) : null}

      <ConfirmDialog
        action="Delete"
        error={deleteFolder.error}
        onConfirm={() => {
          if (!deleting) return;
          deleteFolder.mutate(deleting.folder.id, {
            onSuccess: () => setDeleting(null),
          });
        }}
        onOpenChange={(next) => {
          if (!next) setDeleting(null);
        }}
        open={deleting !== null}
        pending={deleteFolder.isPending}
        pendingAction="Deleting…"
        title={`Delete "${deleting?.folder.name ?? ""}"?`}
      >
        <p>
          Its Bots and folders move up to{" "}
          {deletingParent
            ? `"${deletingParent.split(" / ").at(-1)}"`
            : `the top of ${SPACE_NAME[deletingSpace]}`}
          . No Bot is deleted.
        </p>
      </ConfirmDialog>
    </nav>
  );
}

/** A row in the tree: the sidebar's own row height and hover. */
const ROW =
  "flex h-8 w-full min-w-0 items-center rounded-lg text-left text-sm outline-hidden ring-sidebar-ring transition-colors hover:bg-foreground/5 focus-visible:ring-2";

/** A row's own buttons: shown on hover, on focus, while their menu is open, and always on touch. */
const ROW_ACTIONS =
  "flex shrink-0 items-center opacity-0 transition-opacity group-hover/row:opacity-100 group-focus-within/row:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100";

function Section({
  space,
  note,
  canAdd,
  tree,
}: {
  space: FolderSpace;
  note: string;
  canAdd: boolean;
  tree: SpaceTree;
}) {
  const name = SPACE_NAME[space];
  const headingId = `bot-admin-${space}`;
  const empty = tree.folders.length === 0 && tree.bots.length === 0;
  return (
    <section
      aria-labelledby={headingId}
      className="flex min-w-0 flex-col gap-0.5"
    >
      <div className="bot-tree-head group/row flex min-w-0 items-start gap-1 pr-1 pl-2.5">
        <div className="min-w-0 flex-1 py-1">
          <h2
            className="truncate font-semibold text-sidebar-foreground text-xs"
            id={headingId}
          >
            {name}
          </h2>
          <p className="truncate text-muted-foreground text-xs">{note}</p>
        </div>
        {canAdd ? (
          <div className="flex shrink-0 items-center pt-1">
            <AddMenu folderId={null} name={name} space={space} />
          </div>
        ) : null}
      </div>
      {empty ? (
        <p className="bot-tree-empty px-2.5 py-1 text-muted-foreground text-xs">
          No Bots yet.
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-0.5">
          {tree.folders.map((node) => (
            <FolderBranch key={node.folder.id} node={node} space={space} />
          ))}
          {tree.bots.map((bot) => (
            <BotRow bot={bot} folderId={null} key={bot.id} space={space} />
          ))}
        </ul>
      )}
    </section>
  );
}

function SharedSection({ bots }: { bots: TreeBot[] }) {
  return (
    <section
      aria-labelledby="bot-admin-shared"
      className="flex min-w-0 flex-col gap-0.5"
    >
      <h2
        className="bot-tree-shared truncate px-2.5 py-1 font-semibold text-sidebar-foreground text-xs"
        id="bot-admin-shared"
      >
        Shared with me
      </h2>
      {bots.length === 0 ? (
        <p className="bot-tree-empty px-2.5 py-1 text-muted-foreground text-xs">
          Nobody has shared a Bot with you yet.
        </p>
      ) : (
        <ul className="flex min-w-0 flex-col gap-0.5">
          {bots.map((bot) => (
            <BotRow bot={bot} folderId={null} key={bot.id} space={null} />
          ))}
        </ul>
      )}
    </section>
  );
}

function FolderBranch({
  node,
  space,
}: {
  node: FolderNode;
  space: FolderSpace;
}) {
  const actions = useActions();
  const { folder } = node;
  const isOpen = actions.isOpen(folder.id);
  const hasContents = node.folders.length > 0 || node.bots.length > 0;
  const count = `${folder.botCount} ${folder.botCount === 1 ? "Bot" : "Bots"}`;
  return (
    <li className="flex min-w-0 flex-col">
      <div className="bot-tree-row group/row flex h-8 min-w-0 items-center gap-0.5 rounded-lg pr-1 transition-colors hover:bg-foreground/5">
        {actions.renamingId === folder.id ? (
          <RenameField
            name={folder.name}
            onCancel={actions.stopRenaming}
            onSave={(name) => actions.rename(folder.id, name)}
          />
        ) : (
          <button
            aria-expanded={hasContents ? isOpen : undefined}
            // Its name and how many Bots it holds, read as one: the count beside it is only a sign.
            aria-label={`${folder.name}, ${count}`}
            className="flex h-8 min-w-0 flex-1 items-center gap-1.5 rounded-lg pl-1 text-left text-sm outline-hidden ring-sidebar-ring focus-visible:ring-2"
            onClick={() => actions.toggle(folder.id)}
            type="button"
          >
            <IconChevronRight
              aria-hidden="true"
              className={cn(
                "size-3.5 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none",
                isOpen && hasContents && "rotate-90",
                !hasContents && "opacity-0",
              )}
            />
            <IconFolder
              aria-hidden="true"
              className="size-4 shrink-0 text-muted-foreground"
            />
            <span className="min-w-0 flex-1 truncate">{folder.name}</span>
          </button>
        )}
        <span
          aria-hidden="true"
          className="bot-tree-count shrink-0 rounded-md bg-muted px-1.5 text-muted-foreground text-xs tabular-nums"
          data-slot="folder-bot-count"
        >
          {folder.botCount}
        </span>
        {folder.canEdit ? (
          <div className={ROW_ACTIONS}>
            <AddMenu folderId={folder.id} name={folder.name} space={space} />
            <FolderMenu node={node} space={space} />
          </div>
        ) : null}
      </div>
      {isOpen && hasContents ? (
        <ul className="bot-tree-branch ml-3 flex min-w-0 flex-col gap-0.5 border-sidebar-border border-l pl-1.5">
          {node.folders.map((child) => (
            <FolderBranch key={child.folder.id} node={child} space={space} />
          ))}
          {node.bots.map((bot) => (
            <BotRow bot={bot} folderId={folder.id} key={bot.id} space={space} />
          ))}
        </ul>
      ) : null}
    </li>
  );
}

/** A folder's name, edited in place: Enter or leaving saves, Escape keeps the old one. */
function RenameField({
  name,
  onSave,
  onCancel,
}: {
  name: string;
  onSave(name: string): void;
  onCancel(): void;
}) {
  const [value, setValue] = useState(name);
  const save = () => {
    const next = value.trim();
    if (next === "" || next === name) onCancel();
    else onSave(next);
  };
  return (
    <Input
      aria-label="Folder name"
      autoFocus
      className="h-7 flex-1 px-2"
      maxLength={100}
      onBlur={save}
      onChange={(event) => setValue(event.target.value)}
      onFocus={(event) => event.currentTarget.select()}
      onKeyDown={(event) => {
        if (event.key === "Enter") {
          event.preventDefault();
          save();
        } else if (event.key === "Escape") {
          event.preventDefault();
          onCancel();
        }
      }}
      value={value}
    />
  );
}

function BotRow({
  bot,
  space,
  folderId,
}: {
  bot: TreeBot;
  /** The place it sits in, or null in Shared with me. */
  space: FolderSpace | null;
  folderId: string | null;
}) {
  const actions = useActions();
  const targets = botTargets(actions, bot, space, folderId);
  return (
    <li className="bot-tree-row group/row flex h-8 min-w-0 items-center gap-0.5 rounded-lg pr-1 transition-colors hover:bg-foreground/5">
      <button
        aria-current={actions.currentBotId === bot.id ? "page" : undefined}
        className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg pl-1.5 text-left text-sm outline-hidden ring-sidebar-ring focus-visible:ring-2 aria-[current=page]:bg-foreground/5 aria-[current=page]:font-medium"
        onClick={() => actions.pickBot(bot.id)}
        type="button"
      >
        {/* The name beside it says who it is, so the orb isn't read out a second time. */}
        <span aria-hidden="true" className="flex shrink-0">
          <BotOrb
            finish={bot.finish}
            name={bot.name}
            seed={bot.avatarSeed}
            size={20}
          />
        </span>
        <span className="min-w-0 flex-1 truncate">{bot.name}</span>
      </button>
      {targets.length > 0 ? (
        <div className={ROW_ACTIONS}>
          <DropdownMenu>
            <DropdownMenuTrigger
              render={
                <Button
                  aria-label={`More for ${bot.name}`}
                  size="icon-xs"
                  variant="ghost"
                />
              }
            >
              <IconDots aria-hidden="true" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-56">
              <MoveToMenu
                onPick={(target) => actions.moveBot(bot.id, target)}
                targets={targets}
              />
            </DropdownMenuContent>
          </DropdownMenu>
        </div>
      ) : null}
    </li>
  );
}

/**
 * Where a Bot may go: the Org library's top and folders only for someone who may add to it, and My
 * bots' only for the person's own Bot. Where it is now is listed, and can't be picked.
 */
function botTargets(
  actions: TreeActions,
  bot: TreeBot,
  space: FolderSpace | null,
  folderId: string | null,
): (Target & { current: boolean })[] {
  const out: (Target & { current: boolean })[] = [];
  const add = (target: Target) =>
    out.push({
      ...target,
      current: target.space === space && target.folderId === folderId,
    });
  const spaceTargets = (which: FolderSpace) => {
    add({ space: which, folderId: null, label: SPACE_NAME[which] });
    for (const { node, path } of foldersWithPaths(actions.trees[which]))
      add({
        space: which,
        folderId: node.folder.id,
        label: `${SPACE_NAME[which]} / ${path}`,
      });
  };
  if (actions.canAddToLibrary) spaceTargets("library");
  if (bot.mine) spaceTargets("mine");
  // Only where it is now is nowhere to go.
  return out.some((target) => !target.current) ? out : [];
}

function MoveToMenu({
  targets,
  onPick,
}: {
  targets: (Target & { current: boolean })[];
  onPick(target: Target): void;
}) {
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <IconArrowRight aria-hidden="true" />
        Move to
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent className="max-w-72">
        {targets.map((target) => (
          <DropdownMenuItem
            disabled={target.current}
            key={`${target.space}:${target.folderId ?? ""}`}
            onClick={() => onPick(target)}
          >
            {target.folderId === null ? (
              <IconHome aria-hidden="true" />
            ) : (
              <IconFolder aria-hidden="true" />
            )}
            <span className="min-w-0 truncate">{target.label}</span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

function FolderMenu({ node, space }: { node: FolderNode; space: FolderSpace }) {
  const actions = useActions();
  const below = folderAndBelow(node);
  const targets: (Target & { current: boolean })[] = [
    {
      space,
      folderId: null,
      label: SPACE_NAME[space],
      current: node.folder.parentId === null,
    },
    ...foldersWithPaths(actions.trees[space])
      .filter(({ node: other }) => !below.has(other.folder.id))
      .map(({ node: other, path }) => ({
        space,
        folderId: other.folder.id,
        label: `${SPACE_NAME[space]} / ${path}`,
        current: other.folder.id === node.folder.parentId,
      })),
  ];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            aria-label={`More for ${node.folder.name}`}
            size="icon-xs"
            variant="ghost"
          />
        }
      >
        <IconDots aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="bot-tree-menu w-56">
        <DropdownMenuItem onClick={() => actions.startRenaming(node.folder.id)}>
          <IconPencil aria-hidden="true" />
          Rename
        </DropdownMenuItem>
        {targets.some((target) => !target.current) ? (
          <MoveToMenu
            onPick={(target) => actions.moveFolder(node, target.folderId)}
            targets={targets}
          />
        ) : null}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          onClick={() => actions.askDelete(node)}
          variant="destructive"
        >
          <IconTrash aria-hidden="true" />
          Delete
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** The + on a section or a folder: a new Bot or a new folder, right there. */
function AddMenu({
  name,
  space,
  folderId,
}: {
  name: string;
  space: FolderSpace;
  folderId: string | null;
}): ReactNode {
  const actions = useActions();
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-haspopup="menu"
        render={
          <Button
            aria-label={`Add a bot or folder in ${name}`}
            disabled={actions.busy}
            size="icon-xs"
            variant="ghost"
          />
        }
      >
        <IconPlus aria-hidden="true" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-44">
        <DropdownMenuItem onClick={() => actions.newBot(space, folderId)}>
          <IconPlus aria-hidden="true" />
          New bot here
        </DropdownMenuItem>
        <DropdownMenuItem onClick={() => actions.newFolder(space, folderId)}>
          <IconFolder aria-hidden="true" />
          New folder here
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
