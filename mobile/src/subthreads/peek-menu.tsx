import MenuView, {
  type MenuAction,
  type MenuComponentProps,
} from "@expo/ui/community/menu";
import {
  Button,
  ContextMenu,
  Host,
  Menu,
  RNHostView,
  Section,
  Toggle,
} from "@expo/ui/swift-ui";
import { disabled } from "@expo/ui/swift-ui/modifiers";
import type { ReactNode } from "react";

/**
 * A ROW'S LONG-PRESS MENU WITH ITS PREVIEW, on iOS: the system's own context menu, as Mail and Messages hold a row,
 * with `peek` drawn in the system's preview card above the menu (SwiftUI's contextMenu(menuItems:preview:), through
 * @expo/ui's ContextMenu). The menu is the row's own, the same `actions` its options button opens, so whatever the
 * row's menu holds is here too. Without `peek`, it is the row's plain long-press menu (MenuView).
 *
 * Android has no preview card: ./peek-menu.android.tsx keeps the plain menu.
 */
export function PeekMenu({
  peek,
  ...menu
}: Omit<MenuComponentProps, "shouldOpenOnLongPress"> & { peek?: ReactNode }) {
  if (!peek) return <MenuView {...menu} shouldOpenOnLongPress />;
  const { actions, onPressAction, title, style, children, testID } = menu;
  const items = actions.map((action) => item(action, onPressAction));
  return (
    <Host style={style} testID={testID} ignoreSafeArea="all">
      <ContextMenu>
        <ContextMenu.Trigger>
          <RNHostView matchContents boundedByHost>
            {/* biome-ignore lint/complexity/noUselessFragments: RNHostView takes one element, and children is any node. */}
            <>{children}</>
          </RNHostView>
        </ContextMenu.Trigger>
        <ContextMenu.Preview>
          <RNHostView matchContents>
            {/* biome-ignore lint/complexity/noUselessFragments: RNHostView takes one element, and peek is any node. */}
            <>{peek}</>
          </RNHostView>
        </ContextMenu.Preview>
        <ContextMenu.Items>
          {title ? <Section title={title}>{items}</Section> : items}
        </ContextMenu.Items>
      </ContextMenu>
    </Host>
  );
}

/**
 * One of the row's actions as a SwiftUI menu item, as @expo/ui's MenuView draws it (its renderAction, which it keeps
 * to itself): a section or a submenu for actions with subactions, a toggle for one with a state, else a button.
 */
function item(
  action: MenuAction,
  onPressAction: MenuComponentProps["onPressAction"],
): ReactNode {
  if (action.attributes?.hidden) return null;
  const key = action.id ?? action.title;
  const systemImage =
    typeof action.image === "string" ? action.image : undefined;
  if (action.subactions && action.subactions.length > 0) {
    const inner = action.subactions.map((sub) => item(sub, onPressAction));
    return action.displayInline ? (
      <Section key={key} title={action.title}>
        {inner}
      </Section>
    ) : (
      <Menu key={key} label={action.title} systemImage={systemImage}>
        {inner}
      </Menu>
    );
  }
  const fire = () => onPressAction?.({ nativeEvent: { event: key } });
  const modifiers = action.attributes?.disabled ? [disabled(true)] : undefined;
  if (action.state === "on" || action.state === "off")
    return (
      <Toggle
        key={key}
        label={action.title}
        systemImage={systemImage}
        isOn={action.state === "on"}
        onIsOnChange={fire}
        modifiers={modifiers}
      />
    );
  return (
    <Button
      key={key}
      label={action.title}
      systemImage={systemImage}
      role={action.attributes?.destructive ? "destructive" : undefined}
      modifiers={modifiers}
      onPress={fire}
    />
  );
}
