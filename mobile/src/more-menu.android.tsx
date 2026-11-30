import type { StyleProp, ViewStyle } from "react-native";

/** Android keeps More as a tab with its list (app/(tabs)/(more)/more.tsx): there is no menu to draw. */
export function MoreMenu(_: { style: StyleProp<ViewStyle> }) {
  return null;
}
