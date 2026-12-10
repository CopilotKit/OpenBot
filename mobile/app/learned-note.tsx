import { Redirect, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import { useState } from "react";
import { View } from "react-native";
import { ORGANIZATION_ID } from "../src/api";
import { updateCheckInNote } from "../src/api/generated/check-ins/check-ins";
import { authClient } from "../src/auth";
import { EmptyState, Notice, ScrollScreen, Text } from "../src/components";
import { IconRadar } from "../src/icons";
import { NOTE_MAX } from "../src/proactivity";
import { queries } from "../src/queries";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";

/** Characters as the API counts them: code points, so an emoji is one. */
const characters = (text: string) => [...text].length;

/**
 * What a Bot has learned is and isn't worth raising for the person, a screen of its own as the web app gives a
 * free-text field: the note the Bot reads on every look, built from Useful and Not useful, for the person to change.
 * Opened from a Bot's Proactivity and from the Chief of Staff's settings, for its own Bot.
 */
export default function LearnedNoteScreen() {
  const { botId = "" } = useLocalSearchParams<{ botId: string }>();
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session && botId);
  const note = useLoad(queries.checkInNote(botId), signedIn);
  const pull = usePull(note.refresh);
  const action = useAction();
  // The box holds the stored note until somebody types, and their typing after that (null is "not edited").
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (!session && !isPending) return <Redirect href="/" />;

  const stored = note.data?.content;
  const text = draft ?? stored ?? "";
  const count = characters(text.trim());
  const over = count > NOTE_MAX;
  const unchanged = stored !== undefined && text === stored;
  const saveNote = () =>
    void action.run("note", async () => {
      setSaved(false);
      await updateCheckInNote(ORGANIZATION_ID, botId, { content: text });
      setDraft(null);
      setSaved(true);
      await note.refresh();
    });

  return (
    <ScrollScreen
      refreshing={pull.refreshing}
      onRefresh={pull.onRefresh}
      className="gap-4"
    >
      <Notice message={note.error || action.error} />
      {note.data === null ? (
        // An OpenBot from before what a Bot learned keeps no note.
        <EmptyState
          icon={IconRadar}
          title="Nothing to show"
          description="This OpenBot doesn't keep what a Bot has learned."
        />
      ) : note.data ? (
        <>
          <Text tone="muted" className="px-1 text-sm leading-5">
            What this Bot has learned is and isn't worth raising for you. It
            reads this every time it looks. Change anything that's wrong.
          </Text>
          <TextField isDisabled={action.busy === "note"}>
            <TextArea
              accessibilityLabel="What it has learned"
              className="min-h-48"
              placeholder="Nothing yet. Say Useful or Not useful on what it raises, or write it yourself, like: Only raise invoices over $1,000."
              value={text}
              onChangeText={(next) => {
                setDraft(next);
                setSaved(false);
              }}
            />
          </TextField>
          <View className="flex-row items-center justify-between gap-4">
            <Text variant="caption" tone={over ? "danger" : "muted"}>
              {`${count} of ${NOTE_MAX} characters`}
            </Text>
            <View className="flex-row items-center gap-3">
              {saved ? (
                <Text variant="caption" tone="muted">
                  Saved
                </Text>
              ) : null}
              <Button
                size="sm"
                isDisabled={Boolean(action.busy) || over || unchanged}
                onPress={saveNote}
              >
                {action.busy === "note" ? "Saving…" : "Save"}
              </Button>
            </View>
          </View>
        </>
      ) : null}
    </ScrollScreen>
  );
}
