import { Button } from "heroui-native/button";
import { View } from "react-native";

/**
 * The end of a list read a page at a time (../use-load-pages.ts): "Load more" while there is more,
 * nothing once the whole list is shown.
 */
export function LoadMore({
  more,
  loading,
  onPress,
}: {
  more: boolean;
  loading: boolean;
  onPress: () => void;
}) {
  if (!more) return null;
  return (
    <View className="items-center py-2">
      <Button
        size="sm"
        variant="secondary"
        isDisabled={loading}
        onPress={onPress}
      >
        {loading ? "Loading…" : "Load more"}
      </Button>
    </View>
  );
}
