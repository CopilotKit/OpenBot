import type { AgentProfile } from "@/lib/agents/queries";
import type { BotFolderRecord, BotPlaceRecord } from "./queries";

/** The two places a folder or a Bot sits, as the sidebar names them. */
export type FolderSpace = "library" | "mine";

export const SPACE_NAME: Record<FolderSpace, string> = {
  library: "Org library",
  mine: "My bots",
};

/** One Bot as a row draws it. `mine` is the server's verdict (listBots), never worked out here. */
export type TreeBot = {
  id: string;
  name: string;
  avatarSeed: string;
  /** The finish somebody chose for the Bot, drawn with its seed. */
  finish: string | null | undefined;
  mine: boolean;
};

export type FolderNode = {
  folder: BotFolderRecord;
  /** The folders inside it, in the order the server lists them (oldest first). */
  folders: FolderNode[];
  /** The Bots directly in it, by name. */
  bots: TreeBot[];
  /** How deep it sits: 0 at the top of its place. */
  depth: number;
};

/** One place: its top-level folders and the Bots at its top. */
export type SpaceTree = { folders: FolderNode[]; bots: TreeBot[] };

export type BotTrees = {
  library: SpaceTree;
  mine: SpaceTree;
  /** Bots the person can use that are neither theirs nor in the Org library: flat, no folders. */
  shared: TreeBot[];
};

const byName = (one: TreeBot, other: TreeBot) =>
  one.name.localeCompare(other.name, undefined, { sensitivity: "base" }) ||
  (one.id < other.id ? -1 : 1);

function isSpace(value: string): value is FolderSpace {
  return value === "library" || value === "mine";
}

/**
 * The sidebar's three sections, from what the server answered: the folders (listBotFolders), where
 * each Bot sits (listBotPlaces) and the Bots the person can use (listBots).
 *
 * - Org library: library folders, and every Bot placed in the library (at its top or in a folder).
 * - My bots: the person's folders, their Bots placed in one, and every Bot of theirs placed nowhere
 *   (listBotPlaces leaves those out: they sit at the top of My bots).
 * - Shared with me: every other Bot from listBots, neither theirs nor in the library.
 *
 * A place or folder in a space this app doesn't know (the server's enum is open) is left out. A Bot
 * whose folder isn't listed sits at the top of its place, so it never vanishes.
 */
export function buildBotTrees(
  folders: readonly BotFolderRecord[],
  places: readonly BotPlaceRecord[],
  bots: readonly AgentProfile[],
): BotTrees {
  const botsById = new Map(bots.map((bot) => [bot.id, bot]));
  const nodes = new Map<string, FolderNode>();
  for (const folder of folders)
    if (isSpace(folder.space))
      nodes.set(folder.id, { folder, folders: [], bots: [], depth: 0 });

  const trees: Record<FolderSpace, SpaceTree> = {
    library: { folders: [], bots: [] },
    mine: { folders: [], bots: [] },
  };
  for (const node of nodes.values()) {
    const parent =
      node.folder.parentId === null
        ? undefined
        : nodes.get(node.folder.parentId);
    if (parent && parent.folder.space === node.folder.space)
      parent.folders.push(node);
    else trees[node.folder.space as FolderSpace].folders.push(node);
  }
  const setDepth = (list: FolderNode[], depth: number) => {
    for (const node of list) {
      node.depth = depth;
      setDepth(node.folders, depth + 1);
    }
  };
  setDepth(trees.library.folders, 0);
  setDepth(trees.mine.folders, 0);

  const placed = new Set<string>();
  const inLibrary = new Set<string>();
  for (const place of places) {
    if (!isSpace(place.space)) continue;
    placed.add(place.botId);
    if (place.space === "library") inLibrary.add(place.botId);
    const bot: TreeBot = {
      id: place.botId,
      name: place.name,
      avatarSeed: place.avatarSeed,
      finish: place.finish,
      mine: botsById.get(place.botId)?.mine === true,
    };
    const folder =
      place.folderId === null ? undefined : nodes.get(place.folderId);
    if (folder && folder.folder.space === place.space) folder.bots.push(bot);
    else trees[place.space].bots.push(bot);
  }

  const shared: TreeBot[] = [];
  for (const bot of bots) {
    if (placed.has(bot.id)) continue;
    const row: TreeBot = {
      id: bot.id,
      name: bot.name,
      avatarSeed: bot.avatarSeed,
      finish: bot.finish,
      mine: bot.mine,
    };
    if (bot.mine) trees.mine.bots.push(row);
    else if (!inLibrary.has(bot.id)) shared.push(row);
  }

  const sortBots = (list: FolderNode[]) => {
    for (const node of list) {
      node.bots.sort(byName);
      sortBots(node.folders);
    }
  };
  for (const tree of Object.values(trees)) {
    tree.bots.sort(byName);
    sortBots(tree.folders);
  }
  shared.sort(byName);
  return { library: trees.library, mine: trees.mine, shared };
}

/** Every folder of a place, depth first, with the path a person reads ("Company / Sales"). */
export function foldersWithPaths(
  tree: SpaceTree,
): { node: FolderNode; path: string }[] {
  const out: { node: FolderNode; path: string }[] = [];
  const walk = (list: FolderNode[], prefix: string) => {
    for (const node of list) {
      const path = prefix
        ? `${prefix} / ${node.folder.name}`
        : node.folder.name;
      out.push({ node, path });
      walk(node.folders, path);
    }
  };
  walk(tree.folders, "");
  return out;
}

/** The ids of a folder and every folder under it: where it can't be moved to. */
export function folderAndBelow(node: FolderNode): Set<string> {
  const ids = new Set<string>([node.folder.id]);
  const walk = (list: FolderNode[]) => {
    for (const child of list) {
      ids.add(child.folder.id);
      walk(child.folders);
    }
  };
  walk(node.folders);
  return ids;
}
