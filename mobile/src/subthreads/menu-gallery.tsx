import MenuView from "@expo/ui/community/menu";
import { View } from "react-native";
import { Text } from "../components";
import { chatMenuLabel, chatMenuRows } from "../main-chat/chat-menu";
import { type MenuItem, menuActions, rowMenu, subthreadMenu } from "./menu";
import { OptionsList } from "./options-list";

/**
 * The development gallery's look at a subthread's menus (./menu.ts): what the system menu lists for a row and for an
 * open subthread's bar, for the person who started it and for somebody else in a group, and each as the real menu
 * (press to open it). A system menu can't be drawn open in a still, so the rows are listed under it, as All subthread
 * options' sheet draws them (./options-list.tsx). `bars` shows the
 * more (...) menus on a chat's bar, a main chat's first; otherwise a row's.
 */
export function SubthreadMenusGallery({ bars = false }: { bars?: boolean }) {
  const owned = {
    main: false,
    shared: false,
    pinned: false,
    archived: false,
    botChange: true,
    botCount: 1,
    task: false,
    botDrives: false,
    routine: false,
    archive: true,
  };
  const rows: { title: string; items: MenuItem<string>[] }[] = [
    {
      title: "Row, yours",
      items: rowMenu({
        pinned: false,
        archived: false,
        main: false,
        shared: false,
        owner: true,
        sortable: false,
        index: 0,
        pins: 0,
        archive: true,
      }),
    },
    {
      title: "Row, somebody else's group",
      items: rowMenu({
        pinned: true,
        archived: false,
        main: false,
        shared: true,
        owner: false,
        sortable: true,
        index: 1,
        pins: 3,
        archive: true,
      }),
    },
  ];
  const barMenus: { title: string; items: MenuItem<string>[] }[] = [
    {
      title: "Main chat bar",
      items: chatMenuRows({
        kind: "main",
        botName: "Research",
        addPeople: true,
        files: true,
      }),
    },
    {
      title: "Subthread bar, yours",
      items: chatMenuRows({
        kind: "subthread",
        botName: "Research",
        addPeople: true,
        files: true,
        subthread: { ...owned, owner: true },
      }),
    },
    {
      title: "Subthread bar, a routine reports here",
      items: subthreadMenu({ ...owned, owner: true, routine: true }),
    },
    {
      title: "Subthread bar, somebody else's group",
      items: chatMenuRows({
        kind: "subthread",
        botName: "Research",
        addPeople: false,
        subthread: { ...owned, owner: false },
      }),
    },
  ];
  return (
    <View className="gap-4">
      {(bars ? barMenus : rows).map((sample) => (
        <View key={sample.title} className="gap-1.5">
          <MenuView title={sample.title} actions={menuActions(sample.items)}>
            <Text weight={590} className="text-[13px] text-muted">
              {sample.title}
            </Text>
          </MenuView>
          {/* The rows as the sheet draws them (./options-list.tsx), never a copy of its look. */}
          <OptionsList
            label={sample.title}
            rows={sample.items}
            onPress={() => {}}
          />
        </View>
      ))}
    </View>
  );
}

const SHEET_SUBTHREAD = {
  main: false,
  shared: false,
  owner: true,
  pinned: false,
  archived: false,
  botChange: true,
  botCount: 1,
  task: false,
  botDrives: false,
  routine: false,
  archive: true,
};

/**
 * All subthread options' sheet for each kind of conversation (main chat, subthread, shared, group, older chat), as the
 * sheet is opened for it (app/subthread-options.tsx): the gallery shows one per part, so each can be looked at alone.
 */
export const OPTIONS_SHEET_SAMPLES = [
  {
    kind: "main chat",
    label: chatMenuLabel("main"),
    rows: chatMenuRows({
      kind: "main",
      botName: "Research",
      addPeople: true,
      files: true,
    }),
  },
  {
    kind: "subthread you started",
    label: chatMenuLabel("subthread"),
    rows: chatMenuRows({
      kind: "subthread",
      botName: "Research",
      addPeople: true,
      files: true,
      subthread: SHEET_SUBTHREAD,
    }),
  },
  {
    kind: "shared subthread you own",
    label: chatMenuLabel("subthread"),
    rows: chatMenuRows({
      kind: "subthread",
      botName: "Research",
      addPeople: false,
      files: true,
      group: true,
      shared: true,
      subthread: { ...SHEET_SUBTHREAD, group: true, shared: true },
    }),
  },
  {
    kind: "group you started",
    label: chatMenuLabel("conversation"),
    rows: chatMenuRows({
      kind: "conversation",
      botName: "Research",
      addPeople: false,
      files: true,
      group: true,
      subthread: { ...SHEET_SUBTHREAD, botCount: 2, group: true },
    }),
  },
  {
    kind: "group as a member",
    label: chatMenuLabel("conversation"),
    rows: chatMenuRows({
      kind: "conversation",
      botName: "Research",
      addPeople: false,
      files: true,
      group: true,
      shared: true,
      subthread: {
        ...SHEET_SUBTHREAD,
        owner: false,
        group: true,
        shared: true,
      },
    }),
  },
  {
    kind: "older chat",
    label: chatMenuLabel("conversation"),
    rows: chatMenuRows({
      kind: "conversation",
      botName: "Research",
      addPeople: true,
      files: true,
      subthread: SHEET_SUBTHREAD,
    }),
  },
] as const;
