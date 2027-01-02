import "../global.css";
import { Inter_400Regular } from "@expo-google-fonts/inter/400Regular";
import { Inter_500Medium } from "@expo-google-fonts/inter/500Medium";
import { Inter_600SemiBold } from "@expo-google-fonts/inter/600SemiBold";
import { Inter_700Bold } from "@expo-google-fonts/inter/700Bold";
import { QueryClientProvider } from "@tanstack/react-query";
import { useFonts } from "expo-font";
import * as Notifications from "expo-notifications";
import { Stack } from "expo-router";
import { HeroUINativeProvider } from "heroui-native/provider";
import { useEffect, useRef } from "react";
import { Platform, StatusBar, useColorScheme, View } from "react-native";
import { GestureHandlerRootView } from "react-native-gesture-handler";
import { KeyboardProvider } from "react-native-keyboard-controller";
import { setSignedInPerson } from "../src/api";
import { authClient } from "../src/auth";
import { AwayCover, useAwayCover } from "../src/away-cover";
import { checksWords } from "../src/checks-words";
import { INTER_VARIABLE } from "../src/components/weight";
import { useCriticalUpdate } from "../src/critical-update-gate";
import { DeletionGate, useDeletionGate } from "../src/deletion-gate";
import { useDevLaunchRoute } from "../src/dev-launch-route";
import { withSecurityFloor } from "../src/floor-gate";
import { announceGallery } from "../src/gallery/announce";
import { NO_HEADER_LEFT, useHeaderOptions } from "../src/header";
import { forgetKeptAnswers } from "../src/kept-answers";
import {
  LaunchProvider,
  useLaunchExpectsOrb,
  useLaunchSettled,
} from "../src/launch";
import { startLiveUpdates } from "../src/live-updates";
import { openTapped } from "../src/notification-open";
import { listenForTaps, type Tap } from "../src/notification-taps";
import { keepPushRegistered } from "../src/notifications";
import { aboutShownConversation } from "../src/on-screen";
import { OrbFlightProvider } from "../src/orb-flight";
import { forgetEverything, queryClient } from "../src/query-client";
import { RedesignGround } from "../src/redesign-ground";
import { onSessionRefused } from "../src/session-refused";
import { SetupGate, useSetupGate } from "../src/setup-gate";
// Read and drawn as it loads, so the app's first frame is in the person's own Appearance.
import { useAppearanceOffered } from "../src/use-appearance";
import { useVersionVerdict, VersionGate } from "../src/version-gate";

/** A notification response, as a tap: its id and the data the server put in it. */
function tapOf(
  response: Notifications.NotificationResponse | null,
): Tap | null {
  if (!response) return null;
  return {
    id: response.notification.request.identifier,
    data: response.notification.request.content.data,
  };
}

Notifications.setNotificationHandler({
  // One about the conversation on screen shows nothing: the screen has it, and refreshes to show it.
  handleNotification: async (notification) => {
    const show = !aboutShownConversation(notification.request.content.data);
    return {
      shouldShowBanner: show,
      shouldShowList: show,
      shouldPlaySound: show,
      shouldSetBadge: false,
    };
  },
});

/**
 * How a sheet opens. iOS: the system's page sheet, with its grabber and swipe to put it away (iOS's
 * form sheet leaves its content unlaid-out on this React Native Screens). Android: Material's bottom
 * sheet, with its corners, its handle and title drawn by the screen (`SheetTitle`).
 */
/** As tall as a sheet goes: on Android it stops short of the status bar, which it would otherwise run under. */
const SHEET_FULL = Platform.OS === "android" ? 0.94 : 1;

const SHEET =
  Platform.OS === "ios"
    ? ({
        presentation: "modal",
        ...NO_HEADER_LEFT,
        // iOS's own title, centered over the sheet, never a page's moved in for a big screen (useHeaderOptions).
        headerTitle: undefined,
      } as const)
    : ({
        presentation: "formSheet",
        ...NO_HEADER_LEFT,
        sheetGrabberVisible: true,
        sheetCornerRadius: 28,
      } as const);

function Layout() {
  const { data: session, isPending, error, refetch } = authClient.useSession();
  const person = session?.user.id;
  // Who is signed in, said before anything below asks for their organization: each person's pick is their own.
  setSignedInPerson(person);
  /*
   * Nothing the phone holds is the next person's: dropped as the last one leaves, before anything below reads, so no
   * screen shows the last person's answers and no read of theirs is left behind.
   */
  const heldFor = useRef(person);
  if (heldFor.current !== person) {
    if (heldFor.current !== undefined) forgetEverything();
    heldFor.current = person;
  }
  // A critical update is started before anything else runs: the app's own background requests wait for the look.
  const update = useCriticalUpdate();
  useLaunchSettled("update", update.settled);
  // Kept up to date as things change, while somebody is signed in (src/live-updates.ts): no screen reads on a timer.
  useEffect(
    () => (person && update.settled ? startLiveUpdates() : undefined),
    [person, update.settled],
  );
  // A signed-in request refused as signed out: the session is read again, and one that is gone shows the sign-in.
  useEffect(() => onSessionRefused(() => void refetch()), [refetch]);
  // Asked before sign-in: whether this app and its OpenBot can work together. When they can't, one sentence covers
  // the app, so no screen behind it is seen failing.
  const { verdict, check } = useVersionVerdict(Boolean(session), isPending);
  // A phone that gets notifications stays registered: at sign-in and each start, in each organization the person moves
  // to, and with each new push token.
  useEffect(
    () => (person && update.settled ? keepPushRegistered() : undefined),
    [person, update.settled],
  );
  // A tapped notification, whether it started the app or came while it ran, opens in the organization it is from, or
  // is blocked: never in another (../src/notification-taps.ts, ../src/where-it-lives.ts).
  const handled = useRef<string | null>(null);
  useEffect(
    () =>
      listenForTaps(
        {
          last: () => tapOf(Notifications.getLastNotificationResponse()),
          listen(on) {
            const subscription =
              Notifications.addNotificationResponseReceivedListener(
                (response) => {
                  const tap = tapOf(response);
                  if (tap) on(tap);
                },
              );
            return () => subscription.remove();
          },
        },
        Boolean(session),
        handled,
        (notification) => void openTapped(notification),
      ),
    [session],
  );
  const signedIn = Boolean(session);
  // The person's Appearance is drawn only where this OpenBot offers the new design: src/use-appearance.ts.
  useAppearanceOffered(signedIn);
  // Whether a signed-in person has setting up to finish (the terms, onboarding, their AI): src/setup-gate.tsx.
  const setup = useSetupGate(signedIn, session?.user.id);
  // Whether the person's account is being deleted: then only that page is shown (src/deletion-gate.tsx).
  const deletion = useDeletionGate(signedIn);
  // Once set up, the cards this app draws are announced, as the web app does on load: src/gallery/announce.ts.
  const setUp = signedIn && setup.facts !== null && setup.step === null;
  useEffect(() => {
    if (setUp) void announceGallery();
  }, [setUp]);
  /*
   * The screens wait for the first answer about the session. Drawn while it is still pending, the signed-in
   * screens are guarded out, the app opens on a screen outside the guards (the gallery, in a development build),
   * and stays there once the session arrives; an address the app was opened at is lost the same way. Only the
   * first answer is waited for: a sign-in pending later keeps the screens where they are.
   */
  const answered = useRef(false);
  if (!isPending) answered.current = true;
  // The launch cover (src/launch.tsx) stays over the app until this answer, and the version check's, are in.
  useLaunchSettled("session", answered.current);
  useLaunchSettled("setup", answered.current && setup.settled);
  useLaunchExpectsOrb(answered.current ? !signedIn : undefined);
  useLaunchSettled(
    "version",
    verdict !== "checking",
    verdict !== "checking" && verdict.kind !== "ok",
  );
  // Covered while the person is away, and until OpenBot says this phone is still signed in: src/away-cover.tsx.
  const away = useAwayCover(signedIn);
  // Notifications already on the phone say what was in the person's chats, and so do the pictures it kept: they go with
  // the sign-in. Not while OpenBot can't be reached: the person may still be signed in.
  const signedOut = answered.current && !signedIn && !error;
  useEffect(() => {
    if (!signedOut) return;
    void Notifications.dismissAllNotificationsAsync().catch(() => {});
    forgetKeptAnswers();
  }, [signedOut]);
  const header = useHeaderOptions();
  // A development build launched at a screen opens it (src/dev-launch-route.ts): the simulator checks' way in.
  useDevLaunchRoute(answered.current);
  // The status bar's clock and icons in the text color: dark on the light scheme, light on the dark. Android draws
  // them light on its own, which on OpenBot's light background could hardly be read.
  const scheme = useColorScheme();
  const statusBar = (
    <StatusBar
      barStyle={scheme === "dark" ? "light-content" : "dark-content"}
    />
  );
  if (!answered.current)
    return <View className="flex-1 bg-background">{statusBar}</View>;
  return (
    <View className="flex-1 bg-background">
      {statusBar}
      {/* A Bot's orb flies over the screens and their headers (src/orb-flight.tsx). */}
      <OrbFlightProvider>
        <Stack screenOptions={header}>
          {/*
           * Each guard says where it sends a person. Without one, expo-router picks the first screen no guard
           * covers by file name, which is the gallery: a signed-out start opened there rather than on Welcome.
           */}
          <Stack.Protected guard={signedIn} redirectTo="/sign-in">
            {/* The tabs, in the platform's tab bar: everything below opens over them. */}
            <Stack.Screen name="(tabs)" options={{ headerShown: false }} />
            {/* Home, in the new design: opened from the Home button at the start of each tab's header. */}
            <Stack.Screen name="home" options={{ title: "" }} />
            <Stack.Screen name="conversation" options={{ title: "" }} />
            <Stack.Screen name="bot" options={{ title: "" }} />
            {/* One Bot's subthreads, in the new design: the Subthreads button on a row in the Bots tab. */}
            <Stack.Screen name="bot-subthreads" options={{ title: "" }} />
            {/* A blank subthread, made on its first send: New subthread (src/main-chat/new-subthread.ts). */}
            <Stack.Screen
              name="new-subthread"
              options={{ title: "New subthread" }}
            />
            <Stack.Screen
              name="new-conversation"
              options={{
                title: "New chat",
                ...SHEET,
                sheetAllowedDetents: [0.6, SHEET_FULL],
              }}
            />
            {/* Hand a subthread back to its Bot, from the message box's + menu (src/main-chat/). */}
            <Stack.Screen
              name="hand-back"
              options={{
                title: "Hand back",
                ...SHEET,
                sheetAllowedDetents: [0.6, SHEET_FULL],
              }}
            />
            {/* Rename and Move to… of a subthread, from its row menu and its bar's more menu (src/subthreads/menu.ts). */}
            <Stack.Screen
              name="rename-subthread"
              options={{
                title: "Rename",
                ...SHEET,
                sheetAllowedDetents: [0.5, SHEET_FULL],
              }}
            />
            <Stack.Screen
              name="move-subthread"
              options={{
                title: "Move to",
                ...SHEET,
                sheetAllowedDetents: [SHEET_FULL],
              }}
            />
            {/* All subthread options, from a row's menu: the subthread's whole menu over it (src/main-chat/chat-menu.ts). */}
            <Stack.Screen
              name="subthread-options"
              options={{
                title: "Subthread options",
                ...SHEET,
                sheetAllowedDetents: [SHEET_FULL],
              }}
            />
            {/* A subthread's Bots, from Subthread options (app/participants.tsx), as the web app's side panel. */}
            <Stack.Screen
              name="participants"
              options={{
                title: "Participants",
                ...SHEET,
                sheetAllowedDetents: [0.6, SHEET_FULL],
              }}
            />
            {/* A shared conversation's people and Bots, from its header, as the web app's dialog from its top bar. */}
            <Stack.Screen
              name="conversation-people"
              options={{
                title: "People in this conversation",
                ...SHEET,
                sheetAllowedDetents: [SHEET_FULL],
              }}
            />
            <Stack.Screen
              name="routine-form"
              options={{
                title: "Routine",
                ...SHEET,
                sheetAllowedDetents: [SHEET_FULL],
              }}
            />
            <Stack.Screen
              name="conversation-info"
              options={{ title: "Chat" }}
            />
            <Stack.Screen
              name="new-bot"
              options={{
                title: "New Bot",
                ...SHEET,
                sheetAllowedDetents: [SHEET_FULL],
              }}
            />
            <Stack.Screen name="approvals" options={{ title: "Tasks" }} />
            <Stack.Screen name="inbox-search" options={{ title: "Search" }} />
            <Stack.Screen name="computer" options={{ title: "Computer" }} />
            <Stack.Screen name="routines" options={{ title: "Routines" }} />
            <Stack.Screen name="memory" options={{ title: "Memory" }} />
            <Stack.Screen name="skills" options={{ title: "Skills" }} />
            <Stack.Screen name="skill" options={{ title: "" }} />
            <Stack.Screen
              name="skill-form"
              options={{
                title: "Skill",
                ...SHEET,
                sheetAllowedDetents: [SHEET_FULL],
              }}
            />
            <Stack.Screen
              name="browse-apps"
              options={{ title: "Browse connectors" }}
            />
            <Stack.Screen name="vault" options={{ title: "Vault" }} />
            {/* Account access, from Account in the new design, and the two screens it opens. */}
            <Stack.Screen
              name="account-access"
              options={{ title: "Account access" }}
            />
            <Stack.Screen
              name="sessions"
              options={{ title: "Where you're signed in" }}
            />
            <Stack.Screen name="api-keys" options={{ title: "API keys" }} />
            <Stack.Screen
              name="add-server"
              options={{
                title: "Add custom MCP connector",
                ...SHEET,
                sheetAllowedDetents: [SHEET_FULL],
              }}
            />
            <Stack.Screen
              name="connections"
              options={{ title: "Connectors" }}
            />
            <Stack.Screen
              name="delete-account"
              options={{
                title: "Delete account",
                ...SHEET,
                sheetAllowedDetents: [SHEET_FULL],
              }}
            />
            <Stack.Screen
              name="delete-organization"
              options={{
                title: "Delete organization",
                ...SHEET,
                sheetAllowedDetents: [SHEET_FULL],
              }}
            />
            <Stack.Screen name="connection" options={{ title: "" }} />
            {/* Only the way back to an app's screen after its sign-in page: never seen, so no header flashes. */}
            <Stack.Screen
              name="connections/returned"
              options={{ headerShown: false, animation: "none" }}
            />
            <Stack.Screen name="routine" options={{ title: "Routine" }} />
            <Stack.Screen name="rules" options={{ title: "Custom rules" }} />
            <Stack.Screen name="general" options={{ title: "General" }} />
            {/* Help, in the new design: opened from Account. */}
            <Stack.Screen name="help" options={{ title: "Help" }} />
            {/* Every Bot, in the new design: opened from Account's Your Bots. */}
            <Stack.Screen name="every-bot" options={{ title: "Every Bot" }} />
            <Stack.Screen
              name="notification-settings"
              options={{ title: "Notifications" }}
            />
            {/* The new design's pages under Notifications: one kind of update's switches (it names itself), the brief. */}
            <Stack.Screen name="notification-kind" options={{ title: "" }} />
            <Stack.Screen
              name="morning-brief"
              options={{ title: "Morning brief" }}
            />
            <Stack.Screen
              name="organizations"
              options={{ title: "Organizations" }}
            />
            {/* A tapped notification that wasn't opened: its organization isn't one the person can work in. */}
            <Stack.Screen name="notification-blocked" options={{ title: "" }} />
            {/* Import, from Account in the new design, and one import's own screen (src/imports). */}
            <Stack.Screen name="import" options={{ title: "Import" }} />
            <Stack.Screen name="import-result" options={{ title: "" }} />
            <Stack.Screen name="plugins" options={{ title: "Connectors" }} />
            <Stack.Screen name="bot-setup" options={{ title: "Setup" }} />
            <Stack.Screen name="bot-sharing" options={{ title: "Sharing" }} />
            <Stack.Screen name="bot-activity" options={{ title: "Activity" }} />
            <Stack.Screen name="bot-publish" options={{ title: "Publish" }} />
            <Stack.Screen
              name="bot-reach"
              options={{ title: "Reaching you" }}
            />
            <Stack.Screen
              name="bot-proactivity"
              options={{ title: "Proactivity" }}
            />
            {/* Today's title; the screen sets its own (Checks across Bots, in the new design). */}
            <Stack.Screen
              name="chief-of-staff"
              options={{ title: checksWords(false).title }}
            />
            <Stack.Screen
              name="chief-of-staff-instructions"
              options={{ title: "Instructions" }}
            />
            {/* Only the way to the Chief of Staff's conversation, from a brief's notification or the Tasks tab. */}
            <Stack.Screen
              name="chief-of-staff-chat"
              options={{ title: checksWords(false).title }}
            />
            <Stack.Screen
              name="learned-note"
              options={{ title: "What it has learned" }}
            />
            <Stack.Screen name="check-in-item" options={{ title: "" }} />
            <Stack.Screen
              name="item-feedback"
              options={{
                title: "Not useful",
                ...SHEET,
                sheetAllowedDetents: [0.7, SHEET_FULL],
              }}
            />
            <Stack.Screen
              name="setup/ai"
              options={{ title: "Connect your AI" }}
            />
            {/* Only the way back to Home after linking the company account: never seen, so no header flashes. */}
            <Stack.Screen
              name="company-sign-in/linked"
              options={{ headerShown: false, animation: "none" }}
            />
          </Stack.Protected>
          {/* Only the way back to Home after signing in, for a code that arrived outside the browser's session. */}
          <Stack.Screen
            name="oauth/callback"
            options={{ headerShown: false, animation: "none" }}
          />
          {/* Only the way back to Home after a sign-out ended the browser's session there (Android). */}
          <Stack.Screen
            name="signed-out"
            options={{ headerShown: false, animation: "none" }}
          />
          {/* The component gallery, in development builds only (app/gallery.tsx). */}
          <Stack.Screen name="gallery" options={{ title: "Components" }} />
          <Stack.Protected guard={!signedIn} redirectTo="/">
            <Stack.Screen name="sign-in" options={{ headerShown: false }} />
            {/* Which OpenBot to sign in to, opened from there. */}
            <Stack.Screen
              name="own-openbot"
              options={{
                title: "Your company's OpenBot",
                ...SHEET,
                sheetAllowedDetents: [SHEET_FULL],
              }}
            />
          </Stack.Protected>
        </Stack>
      </OrbFlightProvider>
      {/*
       * Finishing setting up, over the app until it is done; Update OpenBot over that. Not while the account is being
       * deleted: OpenBot refuses setting up's questions then, and on Android this would cover the Delete account sheet
       * that the being-deleted page opens. The web app also checks the deletion before the terms.
       */}
      {deletion.deleting ? null : <SetupGate gate={setup} />}
      {/* An account being deleted: only the page that says so, over everything but an update. */}
      <DeletionGate gate={deletion} />
      <VersionGate
        verdict={verdict}
        signedIn={signedIn}
        onRetry={() => void check()}
      />
      <AwayCover cover={away.cover} onRetry={away.retry} />
    </View>
  );
}

const SecuredLayout = withSecurityFloor(Layout);

/**
 * The tabs are always under whatever else is open. A screen a link opens with nothing under it (a notification, an
 * app's sign-in coming back, any openbotmobile:// address on a cold start) would otherwise be the only screen in the
 * stack, with no way back: Expo Router puts the tabs under it first, so the header's back goes to them.
 */
export const unstable_settings = { anchor: "(tabs)" };

export default function RootLayout() {
  /*
   * Inter, the web app's face, at the four weights the type scale uses (global.css names them), and
   * its variable face, which draws the new design's in-between weights (src/components/weight.ts).
   */
  const [fontsLoaded, fontError] = useFonts({
    Inter_400Regular,
    Inter_500Medium,
    Inter_600SemiBold,
    Inter_700Bold,
    [INTER_VARIABLE]: require("../assets/fonts/InterVariable.ttf"),
  });
  // A font that fails to load draws in the system face rather than leaving the app blank.
  const fontsReady = fontsLoaded || Boolean(fontError);
  // The launch cover is drawn from the first frame, the fonts or not, so the phone's splash has it to hand over to.
  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <QueryClientProvider client={queryClient}>
        <LaunchProvider fontsReady={fontsReady}>
          {fontsReady && (
            <KeyboardProvider>
              <HeroUINativeProvider
                config={{ devInfo: { stylingPrinciples: false } }}
              >
                {/* The new design's white page, over every screen at once (../src/redesign-ground.tsx). */}
                <RedesignGround>
                  <SecuredLayout />
                </RedesignGround>
              </HeroUINativeProvider>
            </KeyboardProvider>
          )}
        </LaunchProvider>
      </QueryClientProvider>
    </GestureHandlerRootView>
  );
}
