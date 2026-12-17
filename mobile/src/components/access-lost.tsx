import { Button } from "heroui-native/button";
import { IconLock } from "../icons";
import { EmptyState } from "./empty-state";

/**
 * What a shared conversation's screen shows once the person no longer has it: somebody took them out, or it was
 * deleted. Said in place, live as it happens and when they open it again, with the web app's words, as Slack and
 * Teams tell a removed member at once rather than going on showing what was read before. `onBack` is left out where
 * there is nowhere to go (the pane beside the Chats list).
 */
export function AccessLost({ onBack }: { onBack?: () => void }) {
  return (
    <EmptyState
      icon={IconLock}
      title="You no longer have access to this conversation"
      description="Someone took you out of it, or it was deleted. To get back in, ask someone in it to add you again."
      action={
        onBack ? (
          <Button size="sm" variant="secondary" onPress={onBack}>
            Go to your conversations
          </Button>
        ) : undefined
      }
    />
  );
}
