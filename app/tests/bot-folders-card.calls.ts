import { ranResult } from "./settings-tool-cards-admin.calls";

/**
 * `manage_bot_folders`' calls that bot-folders-card.fixture.tsx draws in a conversation, with what the
 * server answers for each: the tool's structured output with the shared change fields (`summary`,
 * `changes`, `before`, `after`), or the refusal marker and the server's sentence.
 */

export type BotFoldersCall = {
  id: string;
  ask: string;
  tool: "manage_bot_folders";
  args: Record<string, unknown>;
  state: "done" | "refused";
  result: string;
};

const ran = (
  call: Omit<BotFoldersCall, "state" | "result" | "tool">,
  output: Record<string, unknown>,
): BotFoldersCall => ({
  ...call,
  tool: "manage_bot_folders",
  state: "done",
  result: ranResult(output),
});

/** The server's own refusal (bot-admin/folders.ts FOLDER_REFUSAL.loop), word for word. */
export const FOLDER_INSIDE_ITSELF =
  "A folder can't go inside itself or a folder inside it.";

export const BOT_FOLDERS_CALLS: BotFoldersCall[] = [
  ran(
    {
      id: "call-create-folder",
      ask: "Make a Sales folder in the Org library, under Company.",
      args: {
        action: "create_folder",
        name: "Sales",
        space: "library",
        parent: "Company",
      },
    },
    {
      action: "create_folder",
      folder: {
        id: "bfd-sales",
        name: "Sales",
        space: "library",
        path: "Org library / Company / Sales",
      },
      summary: 'Made the folder "Sales" in Org library / Company',
      changes: [
        {
          label: "Sales",
          before: null,
          after: "Org library / Company / Sales",
        },
      ],
      before: {},
      after: { folder: "bfd-sales" },
    },
  ),
  ran(
    {
      id: "call-move-bot",
      ask: "Put Pipeline Coach in Sales so the team can find it.",
      args: { action: "move_bot", bot: "Pipeline Coach", folder: "Sales" },
    },
    {
      action: "move_bot",
      bot: { id: "bot-coach", name: "Pipeline Coach" },
      from: "My bots",
      to: "Org library / Company / Sales",
      summary: "Moved Pipeline Coach to Org library / Company / Sales",
      changes: [
        {
          label: "Pipeline Coach",
          before: "My bots",
          after: "Org library / Company / Sales",
        },
      ],
      before: { place: "My bots" },
      after: { place: "Org library / Company / Sales" },
    },
  ),
  ran(
    {
      id: "call-rename-folder",
      ask: "Rename Side projects to Experiments.",
      args: {
        action: "rename_folder",
        folder: "Side projects",
        name: "Experiments",
      },
    },
    {
      action: "rename_folder",
      folder: {
        id: "bfd-experiments",
        name: "Experiments",
        space: "mine",
        path: "My bots / Experiments",
      },
      from: "My bots / Side projects",
      to: "My bots / Experiments",
      summary: 'Renamed "Side projects" to "Experiments"',
      changes: [
        { label: "Name", before: "Side projects", after: "Experiments" },
      ],
      before: { name: "Side projects" },
      after: { name: "Experiments" },
    },
  ),
  ran(
    {
      id: "call-delete-folder",
      ask: "Delete the Old stuff folder, keep what's in it.",
      args: { action: "delete_folder", folder: "Old stuff" },
    },
    {
      action: "delete_folder",
      folder: {
        id: "bfd-old",
        name: "Old stuff",
        space: "mine",
        path: "My bots / Archive / Old stuff",
      },
      movedUp: { bots: 2, folders: 1 },
      summary:
        'Deleted "Old stuff". Its 2 Bots and 1 folder moved up to Archive',
      changes: [
        {
          label: "Old stuff",
          before: "My bots / Archive / Old stuff",
          after: null,
        },
      ],
      before: { folder: "bfd-old" },
      after: {},
    },
  ),
  {
    id: "call-move-folder-refused",
    ask: "Move Archive into Q3 drafts.",
    tool: "manage_bot_folders",
    args: { action: "move_folder", folder: "Archive", parent: "Q3 drafts" },
    state: "refused",
    result: `Refused. ${FOLDER_INSIDE_ITSELF}`,
  },
];
