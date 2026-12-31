import { Redirect } from "expo-router";
import { Alert, Linking, View } from "react-native";
import { accessQueries, revokeApiKey } from "../src/account-access/api";
import {
  apiKeyDescription,
  keyName,
  WEB_PATHS,
  webPage,
} from "../src/account-access/model";
import {
  AccessRow,
  AccessRows,
  BrowserHandoff,
} from "../src/account-access/rows";
import type { ApiKey } from "../src/api/generated/model";
import { authClient, serverUrl } from "../src/auth";
import { EmptyState, Notice, ScrollScreen, Text } from "../src/components";
import { IconExternalLink, IconKey, IconPlus } from "../src/icons";
import { useAction } from "../src/use-action";
import { useFocusRefresh } from "../src/use-focus-refresh";
import { useLoad } from "../src/use-load";

/**
 * API keys, opened from Account access: the keys the person made for their own scripts and programs, as the web app's
 * Settings → API keys lists them (listApiKeys), in its words, each with Revoke, asked first, because whatever uses the
 * key stops at once (deleteApiKey).
 *
 * A key is made in a browser, never here: the API shows a new key whole once, to copy into the program that will use
 * it, which is a computer's job. So Create key opens the web app's API keys in the phone's browser, which does it.
 * And since the API keeps keys to OpenBot in a browser, a phone signed in as an app is answered "only in a browser"
 * (403, as OpenBot Desktop is): the screen says so in the web app's words and opens the page there.
 */
export default function ApiKeys() {
  const { data: session, isPending } = authClient.useSession();
  const apiKeys = useLoad(accessQueries.apiKeys(), Boolean(session));
  const action = useAction();
  // A key made in the browser this screen opened: listed on coming back.
  useFocusRefresh(apiKeys.refresh);
  if (!session && !isPending) return <Redirect href="/" />;
  const list = apiKeys.data;

  function revoke(apiKey: ApiKey) {
    const name = keyName(apiKey);
    Alert.alert(
      `Revoke ${name}?`,
      "Anything that uses this key stops working right away. You can't undo this.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Revoke",
          style: "destructive",
          onPress: () =>
            void action.run(apiKey.id, () => revokeApiKey(apiKey.id)),
        },
      ],
    );
  }

  const createKey = (
    <AccessRow
      key="create"
      icon={IconPlus}
      title="Create key"
      description="Create API keys from OpenBot in your browser."
      // It opens a page in the phone's browser, not a screen here.
      endIcon={IconExternalLink}
      accessibilityLabel="Create key in your browser"
      onPress={() =>
        void Linking.openURL(webPage(serverUrl, WEB_PATHS.apiKeys)).catch(
          () => {},
        )
      }
    />
  );

  return (
    <ScrollScreen
      className="gap-0 px-0 pt-2"
      refreshing={apiKeys.pending}
      onRefresh={() => void apiKeys.refresh()}
    >
      {action.error || apiKeys.error ? (
        <View className="px-[21px] pb-2">
          <Notice message={action.error || apiKeys.error} />
        </View>
      ) : null}
      {list?.state === "unavailable" ? (
        <EmptyState
          icon={IconKey}
          title="API keys aren't available on this OpenBot"
          description="This OpenBot runs on one computer for one person and has no sign-in, so it has no API keys."
        />
      ) : list?.state === "browser-only" ? (
        <BrowserHandoff
          icon={IconKey}
          title="API keys are managed in your browser"
          description="Create API keys from OpenBot in your browser."
          path={WEB_PATHS.apiKeys}
        />
      ) : list?.state === "ready" ? (
        <>
          <Text tone="muted" className="px-[21px] pb-2 text-[13px]">
            Create a key so a script or another program can use OpenBot as you.
          </Text>
          {list.items.length === 0 ? (
            <>
              <AccessRows>{[createKey]}</AccessRows>
              <EmptyState
                icon={IconKey}
                title="No API keys yet"
                description="A key lets a script or another program use OpenBot as you."
              />
            </>
          ) : (
            <AccessRows>
              {[
                ...list.items.map((apiKey) => (
                  <AccessRow
                    key={apiKey.id}
                    icon={IconKey}
                    title={keyName(apiKey)}
                    description={apiKeyDescription(apiKey)}
                    value={action.busy === apiKey.id ? "Revoking…" : "Revoke"}
                    chevron={false}
                    disabled={Boolean(action.busy)}
                    accessibilityLabel={`Revoke ${keyName(apiKey)}`}
                    onPress={() => revoke(apiKey)}
                  />
                )),
                createKey,
              ]}
            </AccessRows>
          )}
        </>
      ) : null}
    </ScrollScreen>
  );
}
