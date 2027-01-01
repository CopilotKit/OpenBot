import { useMemo, useState } from "react";
import { View } from "react-native";
import type { BotOrder } from "../api/generated/model";
import { SAMPLE_CHIEF } from "../checks-gallery";
import { IconButton } from "../components";
import { coordinatorBotIds, listedBots } from "../coordinator";
import { IconFolderPlus, IconPlus } from "../icons";
import type { RowBot } from "./bot-row";
import { BotsList } from "./bots-list";
import { GroupSheet, type GroupSheetFor } from "./group-sheet";
import { HiddenBotsSection } from "./hidden-bots";
import { arranged, groupsSortable, orderRows, topUnits } from "./rail-order";

/**
 * The Bots tab in the development gallery: the screen's own list (BotsList, from orderRows), never rows put together by
 * hand, so the sample draws what the screen draws: a grip on every row, a group's heading, the rule after a group,
 * a folded group with its count, a pinned Bot and one that needs the person. Above it, the two header buttons that
 * stand in for the screen's native header: the folder opens New group; a group's options open Edit group.
 */
const SAMPLE_ORDER: BotOrder = {
  entries: [
    // The coordinator's Bot, pinned from before the new design: the one rule (../coordinator.ts) leaves it out.
    {
      kind: "bot",
      bot: { botId: SAMPLE_CHIEF.botId, pinned: true, placed: true },
    },
    { kind: "bot", bot: { botId: "research", pinned: true, placed: true } },
    {
      kind: "group",
      group: {
        id: "grp_product",
        name: "Product team",
        folded: false,
        bots: [
          { botId: "analyst", pinned: false, placed: true },
          { botId: "editor", pinned: false, placed: true },
        ],
        createdAt: "2026-12-20T09:00:00Z",
        updatedAt: "2026-12-20T09:00:00Z",
      },
    },
    { kind: "bot", bot: { botId: "writer", pinned: false, placed: true } },
    {
      kind: "group",
      group: {
        id: "grp_legal",
        name: "Légal & compliance",
        folded: true,
        bots: [
          { botId: "contracts", pinned: false, placed: true },
          { botId: "privacy", pinned: false, placed: true },
          { botId: "policy", pinned: false, placed: true },
        ],
        createdAt: "2026-12-21T09:00:00Z",
        updatedAt: "2026-12-21T09:00:00Z",
      },
    },
  ],
};

const SAMPLE_BOTS: RowBot[] = [
  {
    id: SAMPLE_CHIEF.botId,
    name: SAMPLE_CHIEF.name,
    title: "Checks across your Bots",
  },
  {
    id: "research",
    name: "Research",
    title: "Finds things out and writes them up",
    avatarSeed: "seed-sky",
    finish: "sky",
  },
  {
    id: "analyst",
    name: "Analyst",
    title: "Reads the numbers",
    // No saved finish: the orb is worked out from the seed, as an older Bot's is.
    avatarSeed: "analyst",
  },
  {
    id: "editor",
    name: "Editor",
    title: "Tightens every draft",
    avatarSeed: "seed-lilac",
    finish: "lilac",
  },
  {
    id: "writer",
    name: "Writer",
    title: "",
    avatarSeed: "seed-mint",
    finish: "mint",
  },
  {
    id: "contracts",
    name: "Contracts",
    title: "Reads the fine print",
    avatarSeed: "seed-cobalt",
    finish: "cobalt",
  },
  {
    id: "privacy",
    name: "Privacy",
    title: "Keeps data where it belongs",
    avatarSeed: "seed-teal",
    finish: "teal",
  },
  {
    id: "policy",
    name: "Policy",
    title: "Knows the rules",
    avatarSeed: "seed-orange",
    finish: "orange",
  },
];

/** Bots the person hid, as listBots hidden=true gives them. */
const SAMPLE_HIDDEN: RowBot[] = [
  { id: "old-helper", name: "Old helper", avatarSeed: "old-helper" },
  {
    id: "travel",
    name: "Travel planner for the offsite in Lisbon next spring",
    avatarSeed: "travel",
    finish: "sky",
  },
];

/**
 * The foot of the Bots tab, in the states the design draws: folded under "Hidden · N", and open with each hidden Bot
 * and its Show, one of them on its way.
 */
export function HiddenBotsGallery() {
  return (
    // Edge to edge, then the page's side inset, as the tab places it.
    <View className="-mx-4 px-2">
      <HiddenBotsSection
        bots={SAMPLE_HIDDEN}
        onOpen={() => {}}
        onShow={() => {}}
      />
      <HiddenBotsSection
        bots={SAMPLE_HIDDEN}
        startOpen
        showing="travel"
        onOpen={() => {}}
        onShow={() => {}}
      />
    </View>
  );
}

/** The list's height in the gallery: its rows, its top inset and its bottom room. */
const SAMPLE_HEIGHT = 460;

export function BotsTabGallery() {
  const [order, setOrder] = useState(SAMPLE_ORDER);
  const [sheet, setSheet] = useState<GroupSheetFor | null>(null);
  // What the screen lists: the sample through the one rule, as the new design reads it.
  const listed = useMemo(
    () => listedBots(SAMPLE_BOTS, true, coordinatorBotIds(SAMPLE_CHIEF)),
    [],
  );
  const bots = useMemo(
    () => new Map(listed.map((bot) => [bot.id, bot])),
    [listed],
  );
  const rows = orderRows(
    order,
    listed.map((bot) => bot.id),
  );
  const units = topUnits(order);
  const none = async () => null;
  return (
    <View className="-mx-4">
      <View className="flex-row justify-end gap-1 px-2 pb-1">
        <IconButton
          icon={IconFolderPlus}
          label="New group"
          onPress={() => setSheet({ kind: "new", botIds: [] })}
        />
        <IconButton icon={IconPlus} label="New Bot" />
      </View>
      <View style={{ height: SAMPLE_HEIGHT }}>
        <BotsList
          rows={rows}
          bots={bots}
          needsYou={(botId) => botId === "analyst"}
          sortable
          groupsSortable={groupsSortable(order)}
          refreshing={false}
          onRefresh={() => {}}
          onOpen={() => {}}
          onChat={() => {}}
          onToggleGroup={(group) =>
            setOrder({
              entries: order.entries.map((entry) =>
                entry.group?.id === group.id
                  ? { ...entry, group: { ...group, folded: !group.folded } }
                  : entry,
              ),
            })
          }
          onGroupChoice={(group, choice) => {
            if (choice === "edit") setSheet({ kind: "edit", group });
          }}
          canMoveGroup={(groupId, direction) => {
            const i = units.findIndex(
              (unit) => unit.kind === "group" && unit.id === groupId,
            );
            return i >= 0 && units[i + direction] !== undefined;
          }}
          onDropBot={() => {}}
          onDropGroup={() => {}}
        />
      </View>
      <GroupSheet
        open={sheet}
        order={order}
        bots={arranged(order).flatMap((id) => {
          const bot = bots.get(id);
          return bot ? [bot] : [];
        })}
        onClose={() => setSheet(null)}
        onCreate={none}
        onEdit={none}
      />
    </View>
  );
}
