import { router, Stack } from "expo-router";
import { Button } from "heroui-native/button";
import { Description } from "heroui-native/description";
import { FieldError } from "heroui-native/field-error";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useState } from "react";
import { moveToBuiltForServer, moveToServerAt } from "../src/change-server";
import { builtForName, chosenUrl } from "../src/chosen-server";
import { Notice, Screen, ScrollScreen, SheetTitle } from "../src/components";
import { ServerAddressError } from "../src/server-address";

const TITLE = "Your company's OpenBot";

/**
 * Which OpenBot to sign in to, from the sign-in screen: a company's own, by the web address its people open. The
 * address is checked first, and says what is wrong when it can't be used (../src/server-address.ts). One that can
 * starts the app over on it, back at the sign-in screen (../src/change-server.ts). Once one is chosen, the way back to
 * the OpenBot the app was built for is here too.
 */
export default function OwnOpenBot() {
  const [address, setAddress] = useState(chosenUrl ?? "");
  const [busy, setBusy] = useState<"" | "connect" | "back">("");
  const [problem, setProblem] = useState({ message: "", field: false });
  async function move(what: "connect" | "back", go: () => Promise<void>) {
    setBusy(what);
    setProblem({ message: "", field: false });
    try {
      await go();
      // Already on that one: the app hasn't started over.
      router.back();
    } catch (failure) {
      setProblem(
        failure instanceof ServerAddressError
          ? { message: failure.message, field: failure.field }
          : {
              message: "Couldn't change to that OpenBot. Try again.",
              field: false,
            },
      );
    } finally {
      setBusy("");
    }
  }
  const connect = () => {
    if (!busy) void move("connect", () => moveToServerAt(address));
  };
  return (
    <Screen>
      <Stack.Screen options={{ title: TITLE }} />
      <SheetTitle title={TITLE} />
      <ScrollScreen className="gap-5 pt-3">
        {/* The person fixes it here, or takes it to whoever runs their OpenBot: nothing to report. */}
        <Notice
          message={problem.field ? "" : problem.message}
          details={false}
        />
        <TextField isRequired isInvalid={problem.field}>
          <Label>Web address</Label>
          <Input
            value={address}
            onChangeText={(next) => {
              setAddress(next);
              setProblem({ message: "", field: false });
            }}
            placeholder="https://openbot.example.com"
            autoCapitalize="none"
            autoCorrect={false}
            autoFocus={!chosenUrl}
            keyboardType="url"
            returnKeyType="go"
            onSubmitEditing={connect}
            editable={!busy}
          />
          <Description hideOnInvalid>
            The address you open OpenBot at in a browser. Ask your IT team or
            whoever set up OpenBot at your company for it.
          </Description>
          <FieldError>{problem.field ? problem.message : ""}</FieldError>
        </TextField>
        <Button isDisabled={Boolean(busy) || !address.trim()} onPress={connect}>
          {busy === "connect" ? "Checking the address…" : "Connect"}
        </Button>
        {chosenUrl ? (
          <Button
            variant="ghost"
            isDisabled={Boolean(busy)}
            onPress={() => void move("back", moveToBuiltForServer)}
          >
            {`Use ${builtForName}`}
          </Button>
        ) : null}
      </ScrollScreen>
    </Screen>
  );
}
