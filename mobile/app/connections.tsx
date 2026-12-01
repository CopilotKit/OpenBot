import { Redirect, router, useFocusEffect } from "expo-router";
import { Button } from "heroui-native/button";
import { useCallback } from "react";
import { ActivityIndicator } from "react-native";
import { useCSSVariable } from "uniwind";
import { ORGANIZATION_ID } from "../src/api";
import { createApp, getApp } from "../src/api/generated/apps/apps";
import { authClient } from "../src/auth";
import {
  EmptyState,
  Notice,
  Row,
  Rows,
  ScrollScreen,
  Section,
  Text,
} from "../src/components";
import {
  type AppStanding,
  type AppToAdd,
  connectAccount,
} from "../src/connect-app";
import { IconPlug } from "../src/icons";
import { PHONE_CONNECT } from "../src/phone-connect";
import { useAction } from "../src/use-action";
import { useLoad } from "../src/use-load";
import { usePull } from "../src/use-pull";
import { loadYourConnections } from "../src/your-apps";

/** What each row says about where the app stands. */
const STANDING: Record<AppStanding, string> = {
  connected: "Connected",
  reconnect: "Needs reconnecting",
  not_connected: "Not connected",
  shared: "Your organization's shared account. Bots act as it here.",
  on: "On. It needs no account.",
};

/**
 * Connections: the apps every Bot uses as you, as the web app's Connections lists them. First the apps already added,
 * connected or not, each opening its own screen, where it is connected, reconnected or disconnected. Then Connect an
 * app: what the person can add from OpenBot's catalogue, which one press adds and connects, as on the web app, with the
 * same requests (createApp, then connectApp). It is offered where they may add apps: a personal OpenBot, or an
 * organization whose apps aren't locked down. Signing in from the phone is offered only where this OpenBot says it
 * can be (`mobileConnections`); elsewhere the list says to connect on the computer.
 */
export default function Connections() {
  const { data: session, isPending } = authClient.useSession();
  const person = session?.user.id;
  const muted = useCSSVariable("--color-muted") as string | undefined;
  const action = useAction();
  // biome-ignore lint/correctness/useExhaustiveDependencies: read again for whoever is signed in now
  const load = useCallback(() => loadYourConnections(), [person]);
  const connections = useLoad(load, Boolean(person));
  // Back from an app's screen: the row says what was done there.
  const { refresh } = connections;
  useFocusEffect(
    useCallback(() => {
      void refresh();
    }, [refresh]),
  );
  const pull = usePull(refresh);
  if (!session && !isPending) return <Redirect href="/" />;
  const apps = connections.data?.apps;
  const toAdd = connections.data?.toAdd ?? [];
  const phone = connections.data?.phoneConnects ?? false;
  /**
   * One press of Connect, as the web app's (app/src/lib/connections/connect-app.ts): add the app, then sign in at it.
   * An app that needs its sign-in set up first (a client typed in) is set up on the computer; an app with no account
   * is on once it is added.
   */
  function addAndConnect(app: AppToAdd) {
    void action.run(app.entryId, async () => {
      const added = await createApp(ORGANIZATION_ID, {
        from: "directory",
        directoryEntryId: app.entryId,
      });
      try {
        if (!app.signIn) return;
        const fresh = await getApp(ORGANIZATION_ID, added.id);
        if (!fresh.hasCredential && !fresh.dynamicClient)
          throw new Error(
            `${app.title} is added. Set up its sign-in in OpenBot on your computer, then connect it here.`,
          );
        if (!phone)
          throw new Error(
            `${app.title} is added. Connect it in OpenBot on your computer.`,
          );
        const outcome = await connectAccount(added.id, {}, PHONE_CONNECT);
        if (outcome.kind === "failed") throw new Error(outcome.message);
        // An app that takes a key asks for it on its own screen.
        if (outcome.kind === "form")
          router.push({
            pathname: "/connection",
            params: { appId: added.id, title: app.title, connect: "key" },
          });
      } finally {
        await refresh();
      }
    });
  }
  const nothing = apps && apps.length === 0 && toAdd.length === 0;
  return (
    <ScrollScreen refreshing={pull.refreshing} onRefresh={pull.onRefresh}>
      <Notice message={action.error || connections.error} />
      {apps && !nothing ? (
        <Text tone="muted" className="px-1 text-sm">
          Connect your accounts so Bots can use apps on your behalf.
        </Text>
      ) : null}
      {apps?.length && !phone ? (
        <Notice
          tone="info"
          message="Connect an app in OpenBot on your computer. It works here once it's connected."
        />
      ) : null}
      {apps?.length ? (
        <Rows>
          {apps.map((app) => (
            <Row
              key={app.id}
              icon={IconPlug}
              title={app.title}
              description={STANDING[app.standing]}
              // The organization's shared account, and an app with no account, have nothing here to open.
              onPress={
                app.connect
                  ? () =>
                      router.push({
                        pathname: "/connection",
                        params: {
                          appId: app.id,
                          title: app.title,
                          connect: app.connect ?? "",
                        },
                      })
                  : undefined
              }
            />
          ))}
        </Rows>
      ) : null}
      {toAdd.length > 0 ? (
        <Section title="Connect an app">
          <Rows>
            {toAdd.map((app) => (
              <Row
                key={app.entryId}
                icon={IconPlug}
                title={app.title}
                description={app.summary}
                trailing={
                  action.busy === app.entryId ? (
                    <ActivityIndicator color={muted} />
                  ) : (
                    <Button
                      size="sm"
                      variant="secondary"
                      isDisabled={Boolean(action.busy)}
                      onPress={() => addAndConnect(app)}
                    >
                      {app.signIn ? "Connect" : "Add"}
                    </Button>
                  )
                }
              />
            ))}
          </Rows>
        </Section>
      ) : null}
      {nothing ? (
        <EmptyState
          icon={IconPlug}
          title="No apps yet"
          description={
            connections.data?.lockedDown
              ? "Apps show up here once an admin adds them."
              : "Add apps in OpenBot on your computer, then connect them here."
          }
        />
      ) : null}
    </ScrollScreen>
  );
}
