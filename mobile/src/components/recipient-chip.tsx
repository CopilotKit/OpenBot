import type { ReactNode } from "react";
import { Pressable, View } from "react-native";
import { IconX } from "../icons";
import { Icon } from "./icon";
import { Text } from "./text";

/**
 * Somebody in New chat's To:, a Bot or a person, as the web app's To: draws its chips: what leads it (a Bot's orb, a
 * person's circle), the name, and a cross that takes them out. The chip itself does nothing; the cross is its one
 * press, named for a screen reader.
 */
export function RecipientChip({
  leading,
  name,
  onRemove,
  disabled,
}: {
  leading: ReactNode;
  name: string;
  onRemove: () => void;
  disabled?: boolean;
}) {
  return (
    <View className="max-w-full flex-row items-center gap-1.5 rounded-full border border-border bg-surface py-1 pr-1 pl-1">
      {leading}
      <Text numberOfLines={1} className="shrink text-sm leading-5">
        {name}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={`Remove ${name} from To:`}
        accessibilityState={{ disabled }}
        disabled={disabled}
        hitSlop={8}
        onPress={onRemove}
        className="size-5 items-center justify-center rounded-full active:bg-fill"
      >
        <Icon icon={IconX} size={12} color="accent-muted" />
      </Pressable>
    </View>
  );
}
