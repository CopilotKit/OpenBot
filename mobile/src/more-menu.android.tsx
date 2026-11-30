/**
 * The More menu on Android: what has no tab of its own (./more-items.ts), in Material's own menu, opened by the
 * navigation bar's last button. What is picked opens in the app's stack.
 *
 * The menu is the platform's (Material 3's `DropdownMenu`, drawn by Jetpack Compose): it opens above the button,
 * as Material's menus do near the bottom of a screen. It is one surface in the scheme's own colors, with a line
 * between its two parts and Material's one shadow under it. (Material's newer grouped menu draws each part as a
 * surface of its own, and two of them cast shadows onto each other, cut off at each one's edge.) Nothing of it
 * is drawn here but what it opens from: a clear button the size of the bar's own, laid over it (`anchor`, from
 * app/(tabs)/_layout.tsx), since a tab can't be told to open a menu. iOS's is ./more-menu.tsx.
 */
import {
  DropdownMenu,
  DropdownMenuItem,
  HorizontalDivider,
  Host,
  Text as MenuText,
  RNHostView,
} from "@expo/ui/jetpack-compose";
import { router } from "expo-router";
import { Fragment, useEffect, useState } from "react";
import {
  Pressable,
  type StyleProp,
  StyleSheet,
  View,
  type ViewStyle,
} from "react-native";
import { useCSSVariable, useUniwind } from "uniwind";
import { Icon } from "./components/icon";
import { MORE_ICONS } from "./more-icons";
import { MORE_ITEMS, waitingLabel } from "./more-items";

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
  const [surface, foreground, muted, border] = useCSSVariable([
    "--color-overlay",
    "--color-foreground",
    "--color-muted",
    "--color-border",
  ]) as (string | undefined)[];
  const [expanded, setExpanded] = useState(false);
  useEffect(() => {
    if (open) setExpanded(true);
  }, [open]);
  const close = () => {
    setExpanded(false);
    onClose();
  };
  const waiting = waitingLabel(count);
  const { width, height } = StyleSheet.flatten(anchor) ?? {};
  return (
    <View style={anchor}>
      <Host colorScheme={theme === "dark" ? "dark" : "light"} matchContents>
        <DropdownMenu
          expanded={expanded}
          onDismissRequest={close}
          color={surface}
          cornerRadius={16}
          // Not clipped to the window's safe part: the menu hangs from the bar, which is drawn under the gesture bar.
          properties={{ clippingEnabled: false }}
        >
          <DropdownMenu.Trigger>
            <RNHostView matchContents>
              {/* Said by the tab under it, which a screen reader presses. */}
              <Pressable
                accessible={false}
                focusable={false}
                android_disableSound
                onPress={() => setExpanded(true)}
              >
                <View style={{ width, height }} />
              </Pressable>
            </RNHostView>
          </DropdownMenu.Trigger>
          <DropdownMenu.Items>
            {MORE_ITEMS.map((item, index) => (
              <Fragment key={item.key}>
                {/* A line before what every Bot shares. */}
                {item.yourBots && !MORE_ITEMS[index - 1]?.yourBots ? (
                  <HorizontalDivider color={border} />
                ) : null}
                <DropdownMenuItem
                  elementColors={{ textColor: foreground }}
                  onClick={() => {
                    close();
                    router.push(item.route);
                  }}
                >
                  <DropdownMenuItem.LeadingIcon>
                    {/* The app's own glyph, as More's screen and every other screen draw it. */}
                    <RNHostView matchContents>
                      <View>
                        <Icon icon={MORE_ICONS[item.key]} size={20} />
                      </View>
                    </RNHostView>
                  </DropdownMenuItem.LeadingIcon>
                  <DropdownMenuItem.Text>
                    <MenuText>{item.title}</MenuText>
                  </DropdownMenuItem.Text>
                  {item.key === "notifications" && waiting ? (
                    <DropdownMenuItem.TrailingIcon>
                      <MenuText color={muted}>{waiting}</MenuText>
                    </DropdownMenuItem.TrailingIcon>
                  ) : null}
                </DropdownMenuItem>
              </Fragment>
            ))}
          </DropdownMenu.Items>
        </DropdownMenu>
      </Host>
    </View>
  );
}
