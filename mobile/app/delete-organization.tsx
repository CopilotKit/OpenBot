import { router, Stack, useLocalSearchParams } from "expo-router";
import { Button } from "heroui-native/button";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useState } from "react";
import { View } from "react-native";
import { typedOrganizationName } from "../src/account-deletion";
import { deleteOrganization } from "../src/api/generated/organizations/organizations";
import {
  Monogram,
  Notice,
  Screen,
  ScrollScreen,
  SheetTitle,
  Text,
} from "../src/components";

const TITLE = "Delete organization";

/**
 * Deleting an organization the person is the only owner of, opened from the list of what stops their account
 * being deleted (./delete-account.tsx). Without it that list had no way on from the phone.
 *
 * The web app's step (Organization settings, Delete), in its words: everything in the organization goes for
 * everybody, so the person types its name first. OpenBot decides whether it can go, and its refusal is shown as
 * it says it: a person's own organization, and the one that comes with OpenBot, stay.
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
      // Back to the list of what stops the account being deleted, which reads again and has one less.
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
      <ScrollScreen className="gap-7 pt-3" fade={false}>
        <Notice message={error} />
        <View className="gap-4">
          <Monogram name={name ?? "?"} size={56} />
          <View className="gap-2">
            <Text variant="title">{`Delete ${name ?? "this organization"}?`}</Text>
            <Text>
              Its Bots, conversations and computers are deleted for everyone.
              Members keep their accounts and their other organizations. You
              can't undo it.
            </Text>
            <Text tone="muted" className="text-sm leading-5">
              To keep the organization, make someone else an owner first. You do
              that in OpenBot in a browser, in the organization's settings.
            </Text>
          </View>
        </View>
        <View className="gap-4">
          <TextField>
            <Label>{`Type ${name ?? "its name"}`}</Label>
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
        </View>
      </ScrollScreen>
    </Screen>
  );
}
