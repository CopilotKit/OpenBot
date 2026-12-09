import { Redirect, router, Stack, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import { useState } from "react";
import { View } from "react-native";
import { ORGANIZATION_ID } from "../src/api";
import {
  deleteCheckInPause,
  updateCheckInNote,
} from "../src/api/generated/check-ins/check-ins";
import { authClient } from "../src/auth";
import { ItemRow } from "../src/check-ins";
import {
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
} from "../src/components";
import { IconCheck, IconEyeOff } from "../src/icons";
import {
  closedLine,
  followsChiefOfStaff,
  NOTE_MAX,
  ON_CHIEF_OF_STAFF_SCHEDULE,
} from "../src/proactivity";
import { KINDS, queries } from "../src/queries";
import { readAgain } from "../src/query-client";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";

/** Characters as the API counts them: code points, so an emoji is one. */
const characters = (text: string) => [...text].length;

/**
 * One Bot's Proactivity for the person, as the web app's Proactivity page: whether it paused (with the one thing to do
 * about it), what it raised that still waits, what it has learned is and isn't worth raising, and what the person's
 * Chief of Staff did with what it raised.
 */
export default function BotProactivityScreen() {
  const { botId = "" } = useLocalSearchParams<{ botId: string }>();
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session && botId);
  const bot = useLoad(queries.bot(botId), signedIn);
  const pause = useLoad(queries.checkInPause(botId), signedIn);
  const items = useLoad(queries.botCheckIns(botId), signedIn);
  const note = useLoad(queries.checkInNote(botId), signedIn);
  const closed = useLoad(queries.closedItems(botId), signedIn);
  const checks = useLoad(queries.proactiveChecks(), signedIn);
  const pull = usePull(
    bot.refresh,
    pause.refresh,
    items.refresh,
    note.refresh,
    closed.refresh,
    checks.refresh,
  );
  // Absent on a server from before Chief of Staff schedules, which is the Bot's own schedule.
  const follows = followsChiefOfStaff(checks.data ?? [], botId);
  const action = useAction();
  // The box holds the stored note until somebody types, and their typing after that (null is "not edited").
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  if (!session && !isPending) return <Redirect href="/" />;

  const name = bot.data?.bot.name ?? "";
  const stored = note.data?.content;
  const text = draft ?? stored ?? "";
  const count = characters(text.trim());
  const over = count > NOTE_MAX;
  const unchanged = stored !== undefined && text === stored;

  const turnBackOn = () =>
    void action.run("resume", async () => {
      await deleteCheckInPause(ORGANIZATION_ID, botId);
      readAgain(KINDS.needsYou);
    });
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
      className="gap-6"
    >
      <Stack.Screen options={{ title: "Proactivity" }} />
      <Notice message={bot.error || pause.error || items.error} />
      {pause.data ? (
        <Notice
          tone="warning"
          message={`Proactivity is paused. ${pause.data.why}`}
          action={
            <Button
              size="sm"
              variant="secondary"
              className="self-start"
              isDisabled={Boolean(action.busy)}
              onPress={turnBackOn}
            >
              {action.busy === "resume" ? "Turning on…" : "Turn back on"}
            </Button>
          }
        />
      ) : null}
      {follows ? (
        /*
         * The Bot reports to the person's Chief of Staff, so it looks when that runs, on its schedule: said plainly, with
         * the one place to change it.
         */
        <Section title="How often it looks">
          <Rows iconless>
            <Row
              title={ON_CHIEF_OF_STAFF_SCHEDULE}
              trailing={
                <Button
                  size="sm"
                  variant="secondary"
                  onPress={() => router.push("/chief-of-staff")}
                >
                  Change
                </Button>
              }
            />
          </Rows>
        </Section>
      ) : null}
      {items.data?.length ? (
        <Section title="Needs you">
          <Rows iconless>
            {items.data.map((item) => (
              <ItemRow
                key={item.id}
                item={item}
                botName={name}
                className="px-3"
              />
            ))}
          </Rows>
        </Section>
      ) : null}
      {note.data !== null ? (
        <Section title="What it has learned">
          <Text tone="muted" className="px-1 text-sm leading-5">
            What this Bot has learned is and isn't worth raising for you. It
            reads this every time it checks in. Change anything that's wrong.
          </Text>
          <Notice message={note.error} />
          {note.data ? (
            <View className="gap-2">
              <TextField isDisabled={action.busy === "note"}>
                <TextArea
                  accessibilityLabel="What it has learned"
                  className="min-h-32"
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
            </View>
          ) : null}
        </Section>
      ) : null}
      {closed.data?.length ? (
        <Section title="Closed by your Chief of Staff">
          <Rows>
            {closed.data.map((closedItem) => (
              <Row
                key={closedItem.item.id}
                icon={closedItem.outcome === "raised" ? IconCheck : IconEyeOff}
                title={closedItem.item.title}
                description={closedLine(closedItem)}
              />
            ))}
          </Rows>
        </Section>
      ) : null}
      <Notice message={action.error} />
    </ScrollScreen>
  );
}
