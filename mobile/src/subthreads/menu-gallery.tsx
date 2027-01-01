import MenuView from "@expo/ui/community/menu";
import { Fragment } from "react";
import { View } from "react-native";
import { Text } from "../components";
import { chatMenuRows } from "../main-chat/chat-menu";
import { type MenuItem, menuActions, rowMenu, subthreadMenu } from "./menu";

/**
 * The development gallery's look at a subthread's menus (./menu.ts): what the system menu lists for a row and for an
 * open subthread's bar, for the person who started it and for somebody else in a group, and each as the real menu
 * (press to open it). A system menu can't be drawn open in a still, so the rows are listed beside it. `bars` shows the
 * more (...) menus on a chat's bar, a main chat's first; otherwise a row's.
 */
export function SubthreadMenusGallery({ bars = false }: { bars?: boolean }) {
  const owned = {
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
          <View className="overflow-hidden rounded-[10px] border border-border bg-surface">
            {sample.items.map((item, index) => (
              <Fragment key={item.id}>
                {index > 0 && item.group !== sample.items[index - 1]?.group ? (
                  <View className="h-2 bg-fill" />
                ) : index > 0 ? (
                  <View className="ml-3 h-px bg-border" />
                ) : null}
                <View className="min-h-11 flex-row items-center justify-between px-3">
                  <Text
                    tone={item.destructive ? "danger" : "default"}
                    className="text-[15px]"
                  >
                    {item.title}
                  </Text>
                  <Text tone="muted" className="text-[11px]">
                    {item.image}
                  </Text>
                </View>
              </Fragment>
            ))}
          </View>
        </View>
      ))}
    </View>
  );
}
