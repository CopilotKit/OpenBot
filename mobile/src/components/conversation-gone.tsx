import { Button } from "heroui-native/button";
import { IconMessages } from "../icons";
import { EmptyState } from "./empty-state";

/**
 * What a conversation's screen shows when the conversation is in none of the person's organizations: it was deleted.
 * Said plainly, as ChatGPT's "Conversation not found" is, with the way back as its one button, and no message box
 * under it (../open-in-organization.ts finds where a conversation is). `onBack` is left out where there is nowhere to
 * go back to (the pane beside the Chats list).
 */
export function ConversationGone({ onBack }: { onBack?: () => void }) {
  return (
    <EmptyState
      icon={IconMessages}
      title="This conversation was deleted"
      description="It isn't in any of your organizations any more."
      action={
        onBack ? (
          <Button size="sm" variant="secondary" onPress={onBack}>
            Go back
          </Button>
        ) : undefined
      }
    />
  );
}
