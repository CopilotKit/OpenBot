import { Redirect } from "expo-router";
import { Alert, View } from "react-native";
import {
  accessQueries,
  signOutOtherSessions,
  signOutSession,
} from "../src/account-access/api";
import {
  type DeviceKind,
  sessionDescription,
  sessionDevice,
  signOutOthersAsk,
  WEB_PATHS,
} from "../src/account-access/model";
import {
  AccessRow,
  AccessRows,
  BrowserHandoff,
} from "../src/account-access/rows";
import type { Session } from "../src/api/generated/model";
import { authClient } from "../src/auth";
import { EmptyState, Notice, ScrollScreen, Text } from "../src/components";
import {
  IconDeviceDesktop,
  IconDeviceMobile,
  IconDevices,
  type TablerIcon,
} from "../src/icons";
import { useAction } from "../src/use-action";
import { useFocusRefresh } from "../src/use-focus-refresh";
import { useLoad } from "../src/use-load";

/** A phone's glyph for a phone or a tablet, a computer's for the rest, as the web app marks a device. */
const DEVICE_ICON: Record<DeviceKind, TablerIcon> = {
  computer: IconDeviceDesktop,
  phone: IconDeviceMobile,
  unknown: IconDevices,
};

/**
 * Where you're signed in, opened from Account access: every browser and device signed in to the person's account,
 * this phone first and marked, as the web app's Settings → Where you're signed in lists them (listSessions), in its
 * words. Any other has Sign out, asked first, because it is signed out at once (deleteSession); Sign out of all other
 * devices is under them while there is another. This phone has no Sign out here: Account's own Sign out does that.
 *
 * The API keeps this list to OpenBot in a browser, so a phone signed in as an app is answered "only in a browser"
 * (403, as OpenBot Desktop is): the screen says so in the web app's words and opens the page in the phone's browser.
 */
export default function Sessions() {
  const { data: session, isPending } = authClient.useSession();
  const sessions = useLoad(accessQueries.sessions(), Boolean(session));
  const action = useAction();
  useFocusRefresh(sessions.refresh);
  if (!session && !isPending) return <Redirect href="/" />;
  const list = sessions.data;
  const others =
    list?.state === "ready" ? list.items.filter((one) => !one.current) : [];

  function signOut(one: Session) {
    const { name } = sessionDevice(one.userAgent);
    Alert.alert(
      `Sign out ${name}?`,
      "It's signed out right away. Whoever uses it has to sign in to OpenBot again.",
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Sign out",
          style: "destructive",
          onPress: () => void action.run(one.id, () => signOutSession(one.id)),
        },
      ],
    );
  }

  function signOutOthers() {
    Alert.alert(
      "Sign out of all other devices?",
      signOutOthersAsk(others.length),
      [
        { text: "Cancel", style: "cancel" },
        {
          text: "Sign out",
          style: "destructive",
          onPress: () =>
            void action.run("others", () =>
              signOutOtherSessions(others.map((one) => one.id)),
            ),
        },
      ],
    );
  }

  return (
    <ScrollScreen
      className="gap-0 px-0 pt-2"
      refreshing={sessions.pending}
      onRefresh={() => void sessions.refresh()}
    >
      {action.error || sessions.error ? (
        <View className="px-[21px] pb-2">
          <Notice message={action.error || sessions.error} />
        </View>
      ) : null}
      {list?.state === "unavailable" ? (
        <EmptyState
          icon={IconDevices}
          title="Sign-in isn't available on this OpenBot"
          description="This OpenBot runs on one computer for one person and has no sign-in."
        />
      ) : list?.state === "browser-only" ? (
        <BrowserHandoff
          icon={IconDevices}
          title="See this in your browser"
          description="See where you're signed in from OpenBot in your browser."
          path={WEB_PATHS.sessions}
        />
      ) : list?.state === "ready" && list.items.length === 0 ? (
        <EmptyState
          icon={IconDevices}
          title="No sign-ins to show"
          description="Browsers and devices you sign in on appear here."
        />
      ) : list?.state === "ready" ? (
        <>
          <Text tone="muted" className="px-[21px] pb-2 text-[13px]">
            Sign out of any browser or device you don't use or don't recognize.
          </Text>
          <AccessRows>
            {list.items.map((one) => {
              const device = sessionDevice(one.userAgent);
              return one.current ? (
                <AccessRow
                  key={one.id}
                  icon={DEVICE_ICON[device.kind]}
                  title={device.name}
                  description={sessionDescription(one)}
                  value="This device"
                />
              ) : (
                <AccessRow
                  key={one.id}
                  icon={DEVICE_ICON[device.kind]}
                  title={device.name}
                  description={sessionDescription(one)}
                  value={action.busy === one.id ? "Signing out…" : "Sign out"}
                  chevron={false}
                  disabled={Boolean(action.busy)}
                  accessibilityLabel={`Sign out ${device.name}`}
                  onPress={() => signOut(one)}
                />
              );
            })}
          </AccessRows>
          {others.length > 0 ? (
            <View className="pt-[22px]">
              <AccessRow
                title={
                  action.busy === "others"
                    ? "Signing out…"
                    : "Sign out of all other devices"
                }
                tone="danger"
                chevron={false}
                disabled={Boolean(action.busy)}
                onPress={signOutOthers}
              />
            </View>
          ) : null}
        </>
      ) : null}
    </ScrollScreen>
  );
}
