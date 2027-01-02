import { router, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useState } from "react";
import { AccessibilityInfo, View } from "react-native";
import {
  Notice,
  Screen,
  ScrollScreen,
  SheetTitle,
  Text,
} from "../src/components";
import {
  MAX_CONVERSATION_NAME,
  RENAME_CONVERSATION,
  RENAME_SUBTHREAD,
} from "../src/shared-copy/conversation-actions";
import { renameSubthread } from "../src/subthreads/writes";
import { useAction } from "../src/use-action";

/**
 * Rename, from a subthread's row menu or its bar's more menu: the web app's Rename dialog as the phone's sheet. The name
 * as the row shows it, all of it selected so typing replaces it; Save names it for everyone in it, and an empty name
 * gives it back to OpenBot to write. Only its starter is offered it; the server refuses anybody else in its own words.
 */
export default function RenameSubthread() {
  const { channelId = "", title = "" } = useLocalSearchParams<{
    channelId: string;
    title?: string;
  }>();
  const [draft, setDraft] = useState(title);
  const action = useAction();
  const save = () =>
    void action.run("rename", async () => {
      // Unchanged is not a rename: saving it would fix today's name over a later summary.
      if (draft.trim() !== title.trim()) {
        await renameSubthread(channelId, draft);
        AccessibilityInfo.announceForAccessibility(
          draft.trim() ? `Renamed to ${draft.trim()}.` : "Name cleared.",
        );
      }
      router.back();
    });

  return (
    <Screen>
      <SheetTitle title={RENAME_SUBTHREAD.title} />
      <ScrollScreen className="gap-5">
        <View className="gap-1">
          <Text variant="heading">{RENAME_SUBTHREAD.title}</Text>
          {/* Not in the design's sheet, kept: what an empty name does (the web app's line). */}
          <Text tone="muted" className="text-sm leading-5">
            {RENAME_CONVERSATION.description}
          </Text>
        </View>
        <TextField isDisabled={Boolean(action.busy)}>
          <Label>{RENAME_SUBTHREAD.label}</Label>
          <Input
            autoFocus
            selectTextOnFocus
            autoComplete="off"
            returnKeyType="done"
            value={draft}
            maxLength={MAX_CONVERSATION_NAME}
            onChangeText={setDraft}
            onSubmitEditing={save}
          />
        </TextField>
        <Notice message={action.error} />
        <View className="flex-row justify-end gap-2">
          <Button variant="ghost" onPress={() => router.back()}>
            Cancel
          </Button>
          <Button isDisabled={Boolean(action.busy)} onPress={save}>
            {action.busy ? "Saving…" : RENAME_SUBTHREAD.save}
          </Button>
        </View>
      </ScrollScreen>
    </Screen>
  );
}
