import { Redirect } from "expo-router";
import { Button } from "heroui-native/button";
import { Description } from "heroui-native/description";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextArea } from "heroui-native/text-area";
import { TextField } from "heroui-native/text-field";
import { useCallback, useEffect, useState } from "react";
import { ME, ORGANIZATION_ID } from "../src/api";
import {
  getPerson,
  getStandingInstructions,
  updatePerson,
  updateStandingInstructions,
} from "../src/api/generated/people/people";
import { authClient } from "../src/auth";
import { Notice, ScrollScreen } from "../src/components";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";

/** The most a person's standing instructions hold, as OpenBot takes them. */
const MOST_INSTRUCTIONS = 4000;

/**
 * General, opened from Account: the person's name, and the instructions every one of their Bots follows. The web
 * app's General settings, less what only a computer has (its look, its keyboard). One Save for both, shown once
 * something changed.
 */
export default function General() {
  const { data: session, isPending, refetch } = authClient.useSession();
  const action = useAction();
  const load = useCallback(
    () =>
      Promise.all([
        getPerson(ORGANIZATION_ID, ME),
        getStandingInstructions(ORGANIZATION_ID, ME),
      ]).then(([person, instructions]) => ({
        name: person.person.name ?? "",
        instructions: instructions.instructions,
      })),
    [],
  );
  const saved = useLoad(
    { queryKey: ["general"], queryFn: load },
    Boolean(session),
  );
  const [name, setName] = useState("");
  const [instructions, setInstructions] = useState("");
  // What was read fills the fields once.
  useEffect(() => {
    if (!saved.data) return;
    setName(saved.data.name);
    setInstructions(saved.data.instructions);
  }, [saved.data]);
  if (!session && !isPending) return <Redirect href="/" />;
  const nameChanged = Boolean(saved.data) && name.trim() !== saved.data?.name;
  const instructionsChanged =
    Boolean(saved.data) && instructions.trim() !== saved.data?.instructions;
  const ready =
    (nameChanged || instructionsChanged) &&
    name.trim().length > 0 &&
    !action.busy;
  async function save() {
    await action.run("save", async () => {
      if (nameChanged)
        await updatePerson(ORGANIZATION_ID, ME, { name: name.trim() });
      if (instructionsChanged)
        await updateStandingInstructions(ORGANIZATION_ID, ME, {
          instructions: instructions.trim(),
        });
      await saved.refresh();
      // Account's header says the name the session holds.
      if (nameChanged) await refetch();
    });
  }
  return (
    <ScrollScreen
      refreshing={saved.pending}
      onRefresh={() => void saved.refresh()}
    >
      <Notice message={action.error || saved.error || undefined} />
      <TextField isRequired>
        <Label>Name</Label>
        <Input
          value={name}
          onChangeText={setName}
          maxLength={100}
          autoCapitalize="words"
          autoComplete="name"
          editable={Boolean(saved.data) && !action.busy}
        />
      </TextField>
      <TextField>
        <Label>Standing instructions</Label>
        <TextArea
          value={instructions}
          onChangeText={setInstructions}
          maxLength={MOST_INSTRUCTIONS}
          placeholder="Reply in short sentences. My time zone is Pacific."
          editable={Boolean(saved.data) && !action.busy}
        />
        <Description>Every one of your Bots follows these.</Description>
      </TextField>
      <Button isDisabled={!ready} onPress={() => void save()}>
        {action.busy ? "Saving…" : "Save"}
      </Button>
    </ScrollScreen>
  );
}
