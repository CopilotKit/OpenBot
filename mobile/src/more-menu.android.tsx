/**
 * The More menu on Android: what has no tab of its own (./more-items.ts), in Material's own menu, opened by the
 * navigation bar's last button. What is picked opens in the app's stack.
 *
 * The menu is the platform's (`@expo/ui`'s menu, drawn by Jetpack Compose): it opens above the button, as
 * Material's menus do near the bottom of a screen, in the app's light or dark. Nothing of it is drawn here but
 * what it opens from: a clear button the size of the bar's own, laid over it (`anchor`, from
 * app/(tabs)/_layout.tsx), since a tab can't be told to open a menu. iOS's is ./more-menu.tsx.
 */
import MenuView, {
  type MenuAction,
  type MenuComponentRef,
} from "@expo/ui/community/menu";
import { router } from "expo-router";
import { useEffect, useRef } from "react";
import { type StyleProp, StyleSheet, View, type ViewStyle } from "react-native";
import { useUniwind } from "uniwind";
import { MORE_ITEMS, type MoreItem, waitingLabel } from "./more-items";

export function MoreMenu({
  open,
  onClose,
  count,
  anchor,
}: {
  /** True once the tab itself was pressed, where the press reached the bar and not the button over it. */
  open: boolean;
  onClose: () => void;
  /** How many things wait on the person, said beside Notifications. */
  count: number;
  /** Where the bar's last button is, and how large. */
  anchor: StyleProp<ViewStyle>;
}) {
  const { theme } = useUniwind();
  const menu = useRef<MenuComponentRef>(null);
  useEffect(() => {
    if (open) menu.current?.show();
  }, [open]);
  const waiting = waitingLabel(count);
  const action = (item: MoreItem): MenuAction => ({
    id: item.route,
    title:
      item.key === "notifications" && waiting
        ? `${item.title} (${waiting})`
        : item.title,
  });
  const { width, height } = StyleSheet.flatten(anchor) ?? {};
  return (
    <MenuView
      ref={menu}
      style={anchor}
      colorScheme={theme === "dark" ? "dark" : "light"}
      // One list on one surface. Material draws each group of a menu as a surface of its own, with its own
      // shadow, and two of them stacked cast one onto the other.
      actions={MORE_ITEMS.map(action)}
      onCloseMenu={onClose}
      onPressAction={({ nativeEvent }) => {
        const picked = MORE_ITEMS.find(
          (item) => item.route === nativeEvent.event,
        );
        if (picked) router.push(picked.route);
      }}
    >
      {/* Said by the tab under it, which a screen reader presses. */}
      <View style={{ width, height }} />
    </MenuView>
  );
}
