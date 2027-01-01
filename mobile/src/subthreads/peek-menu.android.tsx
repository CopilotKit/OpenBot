import MenuView, { type MenuComponentProps } from "@expo/ui/community/menu";
import type { ReactNode } from "react";

/**
 * A row's long-press menu on Android: the plain menu, as Android has no preview card above a menu (Material's menus
 * open beside what was held). `peek` is for iOS (./peek-menu.tsx).
 */
export function PeekMenu({
  peek: _peek,
  ...menu
}: Omit<MenuComponentProps, "shouldOpenOnLongPress"> & { peek?: ReactNode }) {
  return <MenuView {...menu} shouldOpenOnLongPress />;
}
