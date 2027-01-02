import { Button } from "heroui-native/button";
import { View } from "react-native";
import { heldImageLabel, showImageWords } from "../held-images";
import { IconPhoto } from "../icons";
import { Icon } from "./icon";
import { Text } from "./text";

/**
 * A picture from another host in a Bot's reply, held until the person asks for it, as the web app's held tile
 * draws it (app/src/components/web-image.tsx): a quiet tile in the scheme's muted fill saying what it is and where
 * it is from, with one button that loads it. Nothing is requested before the tap (../held-images.ts says why, and
 * holds its words, which tests/held-images-parity.test.ts holds to the web app's).
 */
export function HeldImage({
  alt,
  host,
  onShow,
}: {
  /** What it shows, in the Bot's words (the picture's alt text), or nothing. */
  alt: string;
  /** Where it would load from, so the person knows where the tap goes. */
  host: string | undefined;
  onShow: () => void;
}) {
  const label = heldImageLabel(alt);
  return (
    <View
      accessible={false}
      className="my-1 w-full items-center justify-center gap-2 rounded-lg bg-fill px-6 py-6"
    >
      <Icon icon={IconPhoto} size={24} color="accent-muted" />
      <Text className="text-center text-sm leading-5">{label}</Text>
      {host ? (
        <Text variant="caption" tone="muted" className="text-center">
          From {host}
        </Text>
      ) : null}
      <Button
        size="sm"
        variant="outline"
        className="mt-1 h-8 rounded-full px-3.5"
        hitSlop={8}
        accessibilityLabel={showImageWords(host)}
        onPress={onShow}
      >
        <Button.Label className="font-semibold text-[13px]">
          Show image
        </Button.Label>
      </Button>
    </View>
  );
}
