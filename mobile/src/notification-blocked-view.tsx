/**
 * What a tapped notification that wasn't opened shows (../app/notification-blocked.tsx, and the gallery): why, in the
 * web app's words for a link to another organization, with Go home, and Try again where checking again can help.
 */
import { Button } from "heroui-native/button";
import { View } from "react-native";
import { EmptyState } from "./components";
import { IconBuilding } from "./icons";
import { BLOCKED_WORDS, type Blocked } from "./where-it-lives";

export function NotificationBlockedView({
  why,
  trying = false,
  onTryAgain,
  onHome,
}: {
  why: Blocked;
  trying?: boolean;
  onTryAgain: () => void;
  onHome: () => void;
}) {
  const words = BLOCKED_WORDS[why];
  return (
    <EmptyState
      icon={IconBuilding}
      title={words.title}
      description={words.description}
      action={
        <View className="items-center gap-2">
          {why === "unverified" ? (
            <Button size="sm" isDisabled={trying} onPress={onTryAgain}>
              Try again
            </Button>
          ) : null}
          <Button size="sm" variant="secondary" onPress={onHome}>
            Go home
          </Button>
        </View>
      }
    />
  );
}
