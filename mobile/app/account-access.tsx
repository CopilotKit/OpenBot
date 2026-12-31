import { Redirect, router } from "expo-router";
import { View } from "react-native";
import { accessQueries } from "../src/account-access/api";
import { accessCount } from "../src/account-access/model";
import { AccessRow, AccessRows } from "../src/account-access/rows";
import { authClient } from "../src/auth";
import { Notice, ScrollScreen } from "../src/components";
import { IconDeviceDesktop, IconLock, IconShieldKey } from "../src/icons";
import { useFocusRefresh } from "../src/use-focus-refresh";
import { useLoad } from "../src/use-load";

/**
 * Account access, opened from the Account tab in the new design: sessions, keys and saved logins, each a row of its
 * own that opens its screen, as the design draws it and as the web app's Settings → General → Account access holds
 * them. Each row says how many it holds where the phone may count them; where it may not (the API keeps sessions and
 * keys to OpenBot in a browser), it says nothing, since a missing count is not zero.
 */
export default function AccountAccess() {
  const { data: session, isPending } = authClient.useSession();
  const signedIn = Boolean(session);
  const vault = useLoad(accessQueries.vault(), signedIn);
  const sessions = useLoad(accessQueries.sessions(), signedIn);
  const apiKeys = useLoad(accessQueries.apiKeys(), signedIn);
  // A device signed out or a key revoked in a browser while this was open: read again on coming back.
  useFocusRefresh(sessions.refresh, apiKeys.refresh, vault.refresh);
  if (!session && !isPending) return <Redirect href="/" />;
  const logins = vault.data;
  return (
    <ScrollScreen className="gap-0 px-0 pt-2">
      {sessions.error || apiKeys.error ? (
        <View className="px-[21px] pb-2">
          <Notice message={sessions.error || apiKeys.error} />
        </View>
      ) : null}
      <AccessRows>
        {[
          <AccessRow
            key="vault"
            icon={IconLock}
            title="Vault"
            {...(logins === undefined
              ? {}
              : { value: `${logins} ${logins === 1 ? "login" : "logins"}` })}
            onPress={() => router.push("/vault")}
          />,
          <AccessRow
            key="sessions"
            icon={IconDeviceDesktop}
            title="Where you're signed in"
            {...withValue(accessCount(sessions.data))}
            onPress={() => router.push("/sessions")}
          />,
          <AccessRow
            key="api-keys"
            icon={IconShieldKey}
            title="API keys"
            {...withValue(accessCount(apiKeys.data))}
            onPress={() => router.push("/api-keys")}
          />,
        ]}
      </AccessRows>
    </ScrollScreen>
  );
}

/** A row's value where there is one to say, and no prop at all where there isn't. */
function withValue(value: string | undefined) {
  return value === undefined ? {} : { value };
}
