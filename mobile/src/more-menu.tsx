/**
 * The More menu on iOS: what has no tab of its own (./more-items.ts), in the system's own menu, opened by the
 * tab bar's last button. What is picked opens in the app's stack. A tab that only held a list of five links
 * cost a screen and a second tap.
 *
 * The menu is iOS's (`Menu`, drawn by SwiftUI): its glass, its type, SF Symbols, the way it opens and is put
 * away, and what a screen reader says of it are the phone's, and stay the phone's as iOS changes. Nothing of it
 * is drawn here but what it opens from: a clear button the size of the tab bar's own, laid over it
 * (app/(tabs)/_layout.tsx), since a tab can't be told to open a menu.
 */
import {
  Button,
  Host,
  Label,
  Menu,
  Text as MenuText,
  RNHostView,
  Section,
} from "@expo/ui/swift-ui";
import { router, usePathname } from "expo-router";
import { type ComponentProps, useEffect, useState } from "react";
import {
  AppState,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { loadApprovalInbox } from "./api";
import { MORE_ITEMS, type MoreItem, waitingLine } from "./more-items";

/** One of iOS's own glyphs, as its menu takes them. */
type Symbol = NonNullable<ComponentProps<typeof Label>["systemImage"]>;

/**
 * How many approvals and questions wait on the person, for the line under Notifications. A menu doesn't say when
 * it opens, so it is read when the tabs open, each time the person moves between screens, and when the app comes
 * back to the front. A count that fails to read keeps the last one.
 */
function useWaiting(): number {
  const [count, setCount] = useState(0);
  const pathname = usePathname();
  // biome-ignore lint/correctness/useExhaustiveDependencies: pathname only says when to read again
  useEffect(() => {
    let current = true;
    const read = () =>
      loadApprovalInbox().then(
        (inbox) => {
          if (current)
            setCount(
              inbox.requests.filter((request) => request.status === "pending")
                .length + inbox.questions.length,
            );
        },
        () => {},
      );
    void read();
    const appState = AppState.addEventListener("change", (state) => {
      if (state === "active") void read();
    });
    return () => {
      current = false;
      appState.remove();
    };
  }, [pathname]);
  return count;
}

/** `style` places it over the tab bar's last button, at that button's size. */
export function MoreMenu({ style }: { style: StyleProp<ViewStyle> }) {
  const waiting = waitingLine(useWaiting());
  const { width, height } = StyleSheet.flatten(style) ?? {};
  const item = (item: MoreItem) => {
    const open = () => router.push(item.route);
    const line = item.key === "notifications" ? waiting : undefined;
    return line ? (
      // A second line in a menu's button is drawn under its name, as the phone's own menus do.
      <Button key={item.key} onPress={open}>
        <Label title={item.title} systemImage={item.sf as Symbol} />
        <MenuText>{line}</MenuText>
      </Button>
    ) : (
      <Button
        key={item.key}
        label={item.title}
        systemImage={item.sf as Symbol}
        onPress={open}
      />
    );
  };
  return (
    <Host style={style} ignoreSafeArea="all">
      <Menu
        label={
          <RNHostView matchContents boundedByHost>
            <View
              accessible
              accessibilityRole="button"
              accessibilityLabel={waiting ? `More, ${waiting}` : "More"}
              style={{ width, height }}
            />
          </RNHostView>
        }
      >
        {/* Two groups, with the system's line between them: the second is what every Bot shares. */}
        <Section>{MORE_ITEMS.filter((one) => !one.yourBots).map(item)}</Section>
        <Section>{MORE_ITEMS.filter((one) => one.yourBots).map(item)}</Section>
      </Menu>
    </Host>
  );
}
