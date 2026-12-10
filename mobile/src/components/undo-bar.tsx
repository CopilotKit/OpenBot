import { Button } from "heroui-native/button";
import { View } from "react-native";
import { IconArrowBackUp } from "../icons";
import { Icon } from "./icon";
import { Text } from "./text";

/**
 * What was just done, with the way back, over the bottom of a screen while it waits to be sent (src/pending-hide.ts),
 * as a phone's own lists offer Undo after a swipe. Drawn from the scheme's card and border, as the app's notices are,
 * and said to a screen reader as it appears.
 */
export function UndoBar({
  message,
  onUndo,
}: {
  message: string;
  onUndo: () => void;
}) {
  return (
    <View
      pointerEvents="box-none"
      className="absolute right-0 bottom-0 left-0 px-4 pb-6"
    >
      <View
        accessibilityRole="alert"
        accessibilityLiveRegion="polite"
        className="flex-row items-center gap-3 rounded-lg border border-border bg-surface px-3 py-2.5"
      >
        <Text numberOfLines={1} className="flex-1 text-sm">
          {message}
        </Text>
        <Button size="sm" variant="secondary" onPress={onUndo}>
          <Icon icon={IconArrowBackUp} size={16} />
          <Button.Label>Undo</Button.Label>
        </Button>
      </View>
    </View>
  );
}
