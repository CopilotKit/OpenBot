import { router, Stack, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useState } from "react";
import { typedOrganizationName } from "../src/account-deletion";
import { rereadOrganizations } from "../src/api";
import { deleteOrganization } from "../src/api/generated/organizations/organizations";
import {
  Notice,
  Screen,
  ScrollScreen,
  SheetTitle,
  Text,
} from "../src/components";

const TITLE = "Delete organization";

/**
 * Deleting an organization the person owns, opened from its row on Account (a swipe) and from the list of what
 * stops their account being deleted (./delete-account.tsx).
 *
 * One thing is asked here, so one thing is on the sheet: what goes, the organization's name to type, and the
 * button. It is the web app's step (Organization settings, Delete): everything in the organization goes for
 * everybody, so the person types its name first. OpenBot decides whether it can go, and its refusal is shown as it
 * says it: a person's own organization, and the one that comes with OpenBot, stay.
 */
export default function DeleteOrganization() {
  const { id, name } = useLocalSearchParams<{ id: string; name: string }>();
  const [typed, setTyped] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const ready = Boolean(id) && typedOrganizationName(name ?? "", typed);

  async function remove() {
    if (!id) return;
    setBusy(true);
    setError("");
    try {
      await deleteOrganization(id);
      // Gone from the person's list, and from what the app works in if it was that one. It is deleted either
      // way, so a list that can't be read now is read again by the screen under this sheet.
      await rereadOrganizations().catch(() => {});
      router.back();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't delete the organization. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <Screen fade={false}>
      <Stack.Screen options={{ title: TITLE }} />
      <SheetTitle title={TITLE} />
      <ScrollScreen className="gap-5 pt-3" fade={false}>
        <Notice message={error} />
        <Text>
          <Text className="font-semibold">{name || "This organization"}</Text>
          {
            " and its Bots, conversations and computers are deleted for everyone. You can't undo it."
          }
        </Text>
        <TextField>
          <Label>{`Type ${name || "its name"}`}</Label>
          <Input
            value={typed}
            onChangeText={setTyped}
            autoCapitalize="none"
            autoCorrect={false}
            autoComplete="off"
            editable={!busy}
          />
        </TextField>
        <Button
          variant="danger"
          isDisabled={!ready || busy}
          onPress={() => void remove()}
        >
          {busy ? "Deleting…" : "Delete organization"}
        </Button>
      </ScrollScreen>
    </Screen>
  );
}
