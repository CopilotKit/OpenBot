import { Redirect, router, Stack } from "expo-router";
import { Button } from "heroui-native/button";
import { Description } from "heroui-native/description";
import { FieldError } from "heroui-native/field-error";
import { Input } from "heroui-native/input";
import { Label } from "heroui-native/label";
import { TextField } from "heroui-native/text-field";
import { useCallback, useState } from "react";
import { ApiError, ORGANIZATION_ID } from "../src/api";
import { createApp } from "../src/api/generated/apps/apps";
import {
  type ServerForm,
  serverBody,
  serverFormProblems,
  serverRefusal,
} from "../src/add-server";
import { authClient } from "../src/auth";
import {
  Notice,
  Screen,
  ScrollScreen,
  SheetTitle,
  Text,
} from "../src/components";
import { connectAccount } from "../src/connect-app";
import { PHONE_CONNECT } from "../src/phone-connect";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";
import { loadYourConnections } from "../src/your-apps";

const TITLE = "Add custom MCP connector";

/**
 * Add custom MCP, opened from Connections' +: an MCP server OpenBot doesn't list, added by its address (createApp
 * `from: "address"`), as the web app's form adds it. A key is offered only to somebody who may give one (an admin, or
 * a personal OpenBot's one person). A server that asks for a sign-in goes to it next, in the phone's browser. The server's refusals are said as it says them.
 */
export default function AddServer() {
  const { data: session, isPending } = authClient.useSession();
  const action = useAction();
  const loadAbout = useCallback(() => loadYourConnections(), []);
  const about = useLoad(
    { queryKey: ["connections"], queryFn: loadAbout },
    Boolean(session),
  );
  const [form, setForm] = useState<ServerForm>({
    title: "",
    url: "",
    token: "",
    tokenHeader: "",
  });
  const [tried, setTried] = useState(false);
  if (!session && !isPending) return <Redirect href="/" />;
  const mayGiveKey = about.data?.mayGiveKey ?? false;
  const mayAdd = about.data?.mayAdd ?? true;
  /*
   * What the form depends on (whether they may add, whether a key is theirs to give) not read yet:
   * Add waits for it, as the web app's form does. One that failed to load no longer holds it.
   */
  const loading = !about.data && !about.error;
  const problems = serverFormProblems(form);
  const shown = tried ? problems : {};
  const change = (part: Partial<ServerForm>) =>
    setForm((current) => ({ ...current, ...part }));
  function add() {
    setTried(true);
    if (Object.keys(problems).length) return;
    void action.run("add", async () => {
      let added: Awaited<ReturnType<typeof createApp>>;
      try {
        added = await createApp(ORGANIZATION_ID, serverBody(form));
      } catch (failure) {
        if (failure instanceof ApiError)
          throw new Error(
            serverRefusal(failure.code, failure.message, mayGiveKey),
          );
        throw failure;
      }
      const openIt = () =>
        router.replace({
          pathname: "/connection",
          params: { appId: added.id, title: added.title, connect: "sign-in" },
        });
      if (!added.signIn) {
        openIt();
        return;
      }
      const outcome = await connectAccount(
        added.id,
        { returnTo: about.data?.returnTo ?? "connections" },
        PHONE_CONNECT,
      );
      if (outcome.kind === "failed") throw new Error(outcome.message);
      if (outcome.kind === "connected") router.back();
      else openIt();
    });
  }
  const busy = action.busy === "add";
  return (
    <Screen>
      <Stack.Screen options={{ title: TITLE }} />
      <SheetTitle title={TITLE} />
      <ScrollScreen className="gap-5 pt-3">
        <Text tone="muted">
          Enter the address of an MCP server to add its tools to OpenBot. If it
          asks you to sign in, you'll go to its sign-in page next.
        </Text>
        {about.data && !mayAdd ? (
          <Notice tone="info" message="Ask an admin to add this connector." />
        ) : null}
        <Notice message={action.error || about.error} />
        <TextField isRequired isInvalid={Boolean(shown.title)}>
          <Label>Name</Label>
          <Input
            value={form.title}
            onChangeText={(title) => change({ title })}
            placeholder="Figma"
            maxLength={60}
            editable={!busy}
          />
          <Description>What you and your Bots call it.</Description>
          <FieldError>{shown.title}</FieldError>
        </TextField>
        <TextField isRequired isInvalid={Boolean(shown.url)}>
          <Label>Server address</Label>
          <Input
            value={form.url}
            onChangeText={(url) => change({ url })}
            placeholder="https://mcp.figma.com/mcp"
            autoCapitalize="none"
            autoCorrect={false}
            keyboardType="url"
            editable={!busy}
          />
          <Description>
            The MCP server's URL, from its documentation. It usually ends in
            /mcp.
          </Description>
          <FieldError>{shown.url}</FieldError>
        </TextField>
        {mayGiveKey ? (
          <TextField>
            <Label>Key (optional)</Label>
            <Input
              value={form.token}
              onChangeText={(token) => change({ token })}
              secureTextEntry
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
            />
            <Description>
              Only if the server gave you a key or token. Leave it empty for a
              server you sign in to.
            </Description>
          </TextField>
        ) : null}
        {mayGiveKey && form.token.trim() ? (
          <TextField isInvalid={Boolean(shown.tokenHeader)}>
            <Label>Key header (optional)</Label>
            <Input
              value={form.tokenHeader}
              onChangeText={(tokenHeader) => change({ tokenHeader })}
              placeholder="x-api-key"
              autoCapitalize="none"
              autoCorrect={false}
              editable={!busy}
            />
            <Description>
              Leave it empty to send the key as Authorization: Bearer. Set it
              when the server reads its key from its own header, such as
              x-api-key.
            </Description>
            <FieldError>{shown.tokenHeader}</FieldError>
          </TextField>
        ) : null}
        <Text tone="muted">
          It's added just for you. Only you and your Bots can use it.
        </Text>
        <Button
          isDisabled={loading || busy || !mayAdd}
          accessibilityState={{ busy: loading || busy }}
          onPress={add}
        >
          {busy ? "Adding…" : TITLE}
        </Button>
      </ScrollScreen>
    </Screen>
  );
}
