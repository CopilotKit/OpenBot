import SegmentedControl from "@expo/ui/community/segmented-control";
import { View } from "react-native";
import { useUniwind } from "uniwind";
import { APPEARANCE_CHOICES, type AppearanceChoice } from "../appearance";
import { Icon, Text } from "../components";
import { IconColorFilter } from "../icons";
import { useAppearance } from "../use-appearance";

/** The choices' width beside the row's name: three, side by side, as the design draws two, at 390 points wide. */
const CHOICES_WIDTH = 200;

/**
 * Appearance, at the head of Account's Preferences in the new design: the row's glyph and name, and the choices beside
 * them, as the design draws them (ios/iosAccount). The choices are the platform's own segmented control (`@expo/ui`),
 * Light, Dark and System, as the web app's new design has them. Under the name it says the choice is this device's,
 * as the design asks of a local preference. The row's values are Account's (./account-list.tsx).
 */
export function AppearanceRow({
  value,
  onChange,
}: {
  value: AppearanceChoice;
  onChange: (next: AppearanceChoice) => void;
}) {
  const { theme } = useUniwind();
  const index = Math.max(
    0,
    APPEARANCE_CHOICES.findIndex((choice) => choice.value === value),
  );
  return (
    <View className="min-h-16 flex-row items-center gap-[11px] px-[21px] py-2">
      <Icon
        icon={IconColorFilter}
        size={17}
        strokeWidth={1.75}
        color="accent-foreground"
      />
      <View className="flex-1">
        <Text
          numberOfLines={1}
          className="text-[15px] leading-[22px] tracking-[-0.2px]"
        >
          Appearance
        </Text>
        <Text
          tone="muted"
          numberOfLines={1}
          className="text-[13px] leading-[19px]"
        >
          On this device
        </Text>
      </View>
      <SegmentedControl
        accessibilityLabel="Appearance"
        values={APPEARANCE_CHOICES.map((choice) => choice.label)}
        selectedIndex={index}
        appearance={theme === "dark" ? "dark" : "light"}
        onChange={(event) => {
          const next =
            APPEARANCE_CHOICES[event.nativeEvent.selectedSegmentIndex];
          if (next) onChange(next.value);
        }}
        style={{ width: CHOICES_WIDTH }}
      />
    </View>
  );
}

/** Account's Appearance, drawing and keeping the person's choice on this phone (../use-appearance.ts). */
export function AccountAppearance() {
  const [choice, choose] = useAppearance();
  return <AppearanceRow value={choice} onChange={choose} />;
}
