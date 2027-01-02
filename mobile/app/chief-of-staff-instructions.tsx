import { Redirect } from "expo-router";
import { Button } from "heroui-native/button";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import { useEffect, useState } from "react";
import { Alert, View } from "react-native";
import { ME, ORGANIZATION_ID } from "../src/api";
import {
  resetChiefOfStaffInstructions,
  updateChiefOfStaffInstructions,
} from "../src/api/generated/chief-of-staff/chief-of-staff";
import type { ChiefOfStaffInstructions } from "../src/api/generated/model";
import { authClient } from "../src/auth";
import { Notice, Rows, ScrollScreen, Section, Text } from "../src/components";
import { Badge } from "../src/gallery/frame";
import { versionSource } from "../src/proactivity";
import { queries } from "../src/queries";
import { useAction } from "../src/use-action";
import { useChecksWords } from "../src/use-checks-words";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";
import { shortWhen } from "../src/when";

/** The most the server keeps (the API's `maxLength`). */
const INSTRUCTIONS_LIMIT = 20_000;

/**
 * The Chief of Staff's instructions, as the web app's page: how it decides what needs the person and how it says it.
 * The box to change them, Reset to default, and every version saved, newest first, any of which can be put back in the
 * box to save again. Saving and resetting each add a version, so nothing is lost.
 */
export default function ChiefOfStaffInstructionsScreen() {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);
  const stored = useLoad(queries.chiefOfStaffInstructions(), signedIn);
  const versions = useLoad(queries.chiefOfStaffVersions(), signedIn);
  const pull = usePull(stored.refresh, versions.refresh);
  const action = useAction();
  const [draft, setDraft] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const words = useChecksWords(signedIn);

  // The box holds what is stored until somebody types.
  useEffect(() => {
    if (stored.data !== undefined && draft === null) setDraft(stored.data.text);
  }, [stored.data, draft]);
  if (!session && !isPending) return <Redirect href="/" />;

  const text = draft ?? stored.data?.text ?? "";
  const over = text.trim().length > INSTRUCTIONS_LIMIT;
  const unchanged = stored.data !== undefined && text === stored.data.text;
  const busy = Boolean(action.busy);

  const settle = async (
    word: string,
    write: () => Promise<ChiefOfStaffInstructions>,
  ) => {
    setSaved(null);
    const ok = await action.run(word, async () => {
      const now = await write();
      setDraft(now.text);
      await Promise.all([stored.refresh(), versions.refresh()]);
    });
    if (ok) setSaved(word);
  };
  const save = () =>
    void settle("Saved", () =>
      updateChiefOfStaffInstructions(ORGANIZATION_ID, ME, { text }),
    );
  const reset = () =>
    Alert.alert(
      "Reset to default?",
      "OpenBot's current instructions go back in, as a new version. Yours stay in the history.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Reset",
          style: "destructive",
          onPress: () =>
            void settle("Reset to default", () =>
              resetChiefOfStaffInstructions(ORGANIZATION_ID, ME),
            ),
        },
      ],
    );

  return (
    <ScrollScreen
      refreshing={pull.refreshing}
      onRefresh={pull.onRefresh}
      className="gap-6"
    >
      <Text tone="muted" className="px-1 text-sm leading-5">
        {words.decides}
      </Text>
      <Notice message={stored.error} />
      {stored.data ? (
        <View className="gap-3">
          <TextField isDisabled={busy}>
            <TextArea
              accessibilityLabel="Instructions"
              className="min-h-80"
              value={text}
              onChangeText={(next) => {
                setDraft(next);
                setSaved(null);
              }}
            />
          </TextField>
          <View className="flex-row items-center justify-between gap-4 px-1">
            <Text variant="caption" tone={over ? "danger" : "muted"}>
              {`${text.trim().length} of ${INSTRUCTIONS_LIMIT} characters`}
            </Text>
            {saved ? (
              <Text variant="caption" tone="muted">
                {saved}
              </Text>
            ) : null}
          </View>
          <Notice message={action.error} />
          <View className="gap-2">
            <Button
              isDisabled={busy || over || unchanged || text.trim() === ""}
              onPress={save}
            >
              {action.busy === "Saved" ? "Saving…" : "Save"}
            </Button>
            <Button
              variant="secondary"
              isDisabled={busy || stored.data.isDefault}
              onPress={reset}
            >
              {action.busy === "Reset to default"
                ? "Resetting…"
                : "Reset to default"}
            </Button>
          </View>
        </View>
      ) : null}
      <Section
        title={versions.data ? `History · ${versions.data.length}` : "History"}
      >
        <Notice message={versions.error} />
        {versions.data?.length ? (
          <Rows iconless>
            {versions.data.map((version) => {
              const current = version.version === stored.data?.version;
              return (
                <View key={version.version} className="gap-1.5 px-3 py-2.5">
                  <View className="flex-row items-center gap-2">
                    <Text variant="label" className="flex-1">
                      {`Version ${version.version}`}
                    </Text>
                    <Badge tone={current ? "positive" : "neutral"}>
                      {current ? "Current" : versionSource(version.source)}
                    </Badge>
                  </View>
                  <Text variant="caption" tone="muted" numberOfLines={2}>
                    {`${shortWhen(version.createdAt)} · ${version.text.trim()}`}
                  </Text>
                  {current ? null : (
                    <Button
                      size="sm"
                      variant="secondary"
                      className="self-start"
                      accessibilityLabel={`Use version ${version.version}`}
                      isDisabled={busy || text === version.text}
                      onPress={() => {
                        setDraft(version.text);
                        setSaved(null);
                      }}
                    >
                      Use this
                    </Button>
                  )}
                </View>
              );
            })}
          </Rows>
        ) : null}
      </Section>
    </ScrollScreen>
  );
}
