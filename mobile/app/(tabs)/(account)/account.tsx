import { type Href, router } from "expo-router";
import { useState } from "react";
import { View } from "react-native";
import {
  AccountHeading,
  AccountPerson,
  AccountRow,
} from "../../../src/account/account-list";
import { AccountAppearance } from "../../../src/account/appearance-row";
import { YOUR_BOTS } from "../../../src/account/every-bot";
import {
  MoreRows,
  OrganizationRows,
} from "../../../src/account/organization-rows";
import { accountAccessOffered } from "../../../src/account-access/model";
import { getAccountDeletion } from "../../../src/api/generated/people/people";
import { authClient, serverUrl } from "../../../src/auth";
import { offersBugReports } from "../../../src/bug-reports";
import { checksWords } from "../../../src/checks-words";
import {
  ListHeading,
  Notice,
  PersonAvatar,
  ScrollScreen,
  SettingRow,
  Text,
} from "../../../src/components";
import {
  IconBell,
  IconBook,
  IconBrain,
  IconBug,
  IconBuilding,
  IconChecks,
  IconClock,
  IconDownload,
  IconHelpCircle,
  IconHierarchy2,
  IconLogout,
  IconPlug,
  IconSettings,
  IconShieldKey,
  IconSparkles,
  IconTrash,
  type TablerIcon,
} from "../../../src/icons";
import { importOffered } from "../../../src/imports/offered";
import { unregisterPush } from "../../../src/notifications";
import { queries } from "../../../src/queries";
import { useShareDetails, VERSION_LINE } from "../../../src/share-details";
import { useFocusRefresh } from "../../../src/use-focus-refresh";
import { useLoad } from "../../../src/use-load";
import { useRedesign } from "../../../src/use-redesign";

/** A part of Account's list: its glyph, its name, and the screen it opens over the tabs. */
type Part = { icon: TablerIcon; title: string; href: Href };

/** What is the person's own, as the web app's settings group it under "You". Organization follows, from the list. */
const YOU: Part[] = [
  { icon: IconSettings, title: "General", href: "/general" },
  { icon: IconBell, title: "Notifications", href: "/notification-settings" },
];

/** What every one of the person's Bots works with, as the web app's settings group it under "Every Bot". */
const EVERY_BOT: Part[] = [
  { icon: IconSparkles, title: "AI providers", href: "/setup/ai" },
  { icon: IconChecks, title: "Approvals", href: "/rules" },
  { icon: IconClock, title: "Routines", href: "/routines" },
  { icon: IconBrain, title: "Memory", href: "/memory" },
  { icon: IconBook, title: "Skills", href: "/skills" },
  { icon: IconPlug, title: "Connectors", href: "/connections" },
];

/**
 * Your account, a tab of its own, and everything a person sets: the web app's settings, as the phone's own
 * Settings draws a list. Who is signed in heads it. Under them, in two groups, what is theirs (General,
 * Notifications, the organization they work in) and what every one of their Bots works with (AI providers,
 * Approvals, Routines, Memory, Skills, Connectors), each a row that opens its screen. Sign out and Delete account
 * are the last rows, in red, and which OpenBot this is under them.
 *
 * What only a computer has (the computer itself, the setup checklist, troubleshooting logs) and an admin's
 * consoles stay on the web app.
 */
export default function Account() {
  const { data: session } = authClient.useSession();
  const [busy, setBusy] = useState(false);
  const shareDetails = useShareDetails();
  const [error, setError] = useState("");
  // The organization worked in, said on its row.
  const organizations = useLoad(queries.organizations(), Boolean(session));
  // Deleting the account is offered where this OpenBot has it: one that answers where the deletion stands.
  const deletion = useLoad(
    { queryKey: ["accountDeletion"], queryFn: () => getAccountDeletion() },
    Boolean(session),
  );
  // Report a problem is offered unless this OpenBot has bug reporting switched off.
  const reportable = offersBugReports(
    useLoad(queries.deployment(), Boolean(session)).data,
  );
  // The person's checks across Bots (today's design names them), or null on an OpenBot from before them: the row is left off there.
  const chiefOfStaff = useLoad(queries.chiefOfStaff(), Boolean(session));
  // The new design's list, where this OpenBot offers it; today's otherwise.
  const redesign = useRedesign(Boolean(session));
  // Read again each time the tab comes back: the organization may have changed on the screen over it.
  useFocusRefresh(organizations.refresh);
  async function signOut() {
    setBusy(true);
    setError("");
    try {
      await unregisterPush();
      await authClient.signOut();
    } catch (failure) {
      setError(
        failure instanceof Error
          ? failure.message
          : "Couldn't sign out. Try again.",
      );
    } finally {
      setBusy(false);
    }
  }
  const person = session?.user.name || session?.user.email || "";
  const listed = organizations.data?.organizations ?? [];
  const current = listed.find(
    (organization) => organization.id === organizations.data?.currentId,
  );
  const row = (part: Part) => (
    <SettingRow
      key={part.title}
      icon={part.icon}
      title={part.title}
      onPress={() => router.push(part.href)}
    />
  );
  // The OpenBot this phone is signed in to, as its address reads without the scheme.
  const server = serverUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
  if (redesign.on) {
    /*
     * The new design: the design's phone settings, with every screen today's list opens still reachable
     * (tests/with-packages/account-reachable.check.ts). Who is signed in is a row that opens General, where their
     * name is set; the rest sit under Preferences, Your Bots (Every Bot's page holds the rest of today's Every Bot)
     * and the organization's own name.
     */
    const redesignRow = (part: Part) => (
      <AccountRow
        key={part.title}
        icon={part.icon}
        title={part.title}
        onPress={() => router.push(part.href)}
      />
    );
    return (
      <ScrollScreen className="gap-0 px-0 pt-2">
        <AccountPerson
          name={person}
          {...(session?.user.name && session.user.email
            ? { email: session.user.email }
            : {})}
          onPress={() => router.push("/general")}
        />
        {error ? (
          <View className="px-[21px] pt-4">
            <Notice message={error} />
          </View>
        ) : null}
        <AccountHeading title="Preferences" />
        {/* Appearance, first in Preferences: Light, Dark or System, on this phone (src/account/appearance-row.tsx). */}
        <AccountAppearance />
        {/*
         * General is the person's own row above. The checks across Bots are the Inbox's now: their settings are
         * reached from Notifications, as the web app's new design keeps them.
         */}
        {YOU.filter((part) => part.href !== "/general").map(redesignRow)}
        {/* Account access: sessions, keys and saved logins, after Notifications, as the design places it. */}
        {accountAccessOffered(redesign) ? (
          <AccountRow
            icon={IconShieldKey}
            title="Account access"
            onPress={() => router.push("/account-access")}
          />
        ) : null}
        {/* Import, as the design's phone Account draws it under Preferences (src/imports). */}
        {importOffered(redesign) ? (
          <AccountRow
            icon={IconDownload}
            title="Import"
            onPress={() => router.push("/import")}
          />
        ) : null}
        {/* Help, last in Preferences: the web app's Help, the phone's way (src/account/help-list.tsx). */}
        <AccountRow
          icon={IconHelpCircle}
          title="Help"
          onPress={() => router.push("/help")}
        />
        {/* Every Bot opens its own page with the rest of today's Every Bot (app/every-bot.tsx), as the web's does. */}
        <AccountHeading title="Your Bots" />
        {YOUR_BOTS.map(redesignRow)}
        {/*
         * The organization's rows and More (src/account/organization-rows.tsx): switching here, the rest on the web
         * app, each only where the person can use it. Report a problem, Sign out and Delete account close More, as the
         * design ends it with Sign out.
         */}
        {listed.length > 0 ? (
          <OrganizationRows current={current} signedIn={Boolean(session)} />
        ) : null}
        <MoreRows />
        <View>
          {reportable ? (
            <AccountRow
              icon={IconBug}
              title="Report a problem"
              value="Share this app's details with your report"
              chevron={false}
              onPress={() => shareDetails()}
            />
          ) : null}
          <AccountRow
            icon={IconLogout}
            title={busy ? "Signing out…" : "Sign out"}
            tone="danger"
            chevron={false}
            disabled={busy}
            onPress={() => void signOut()}
          />
          {deletion.data ? (
            <AccountRow
              icon={IconTrash}
              title="Delete account"
              tone="danger"
              disabled={busy}
              onPress={() => router.push("/delete-account")}
            />
          ) : null}
        </View>
        <Text variant="caption" tone="muted" className="pt-6 text-center">
          {`Signed in to ${server}`}
        </Text>
        <Text
          variant="caption"
          tone="muted"
          selectable
          className="pt-1 text-center tabular-nums"
        >
          {VERSION_LINE}
        </Text>
      </ScrollScreen>
    );
  }
  return (
    <ScrollScreen className="gap-0 px-0 pt-5">
      <View className="flex-row items-center gap-4 px-4 pb-2">
        <PersonAvatar name={person} size={60} />
        <View className="flex-1 gap-0.5">
          <Text variant="heading" numberOfLines={1} className="text-xl">
            {person}
          </Text>
          {session?.user.name && session.user.email ? (
            <Text tone="muted" numberOfLines={1}>
              {session.user.email}
            </Text>
          ) : null}
        </View>
      </View>
      {error ? (
        <View className="px-4 pt-4">
          <Notice message={error} />
        </View>
      ) : null}
      <ListHeading>You</ListHeading>
      {YOU.map(row)}
      {/* Its settings, as the web app keeps them under its page's Settings. Left off on an OpenBot without one. */}
      {chiefOfStaff.data ? (
        <SettingRow
          icon={IconHierarchy2}
          title={checksWords(false).title}
          value={chiefOfStaff.data.chiefOfStaff ? undefined : "Set up"}
          onPress={() => router.push("/chief-of-staff")}
        />
      ) : null}
      {listed.length > 0 ? (
        <SettingRow
          icon={IconBuilding}
          title={listed.length > 1 ? "Organizations" : "Organization"}
          value={current?.name ?? undefined}
          onPress={() => router.push("/organizations")}
        />
      ) : null}
      <ListHeading>Every Bot</ListHeading>
      {EVERY_BOT.map(row)}
      <View className="pt-7">
        {/* A problem that showed no error: the app and the phone, to paste into a bug report. */}
        {reportable ? (
          <SettingRow
            icon={IconBug}
            title="Report a problem"
            value="Share this app's details with your report"
            chevron={false}
            onPress={() => shareDetails()}
          />
        ) : null}
        <SettingRow
          icon={IconLogout}
          title={busy ? "Signing out…" : "Sign out"}
          tone="danger"
          chevron={false}
          disabled={busy}
          onPress={() => void signOut()}
        />
        {deletion.data ? (
          <SettingRow
            icon={IconTrash}
            title="Delete account"
            tone="danger"
            disabled={busy}
            onPress={() => router.push("/delete-account")}
          />
        ) : null}
      </View>
      <Text variant="caption" tone="muted" className="pt-6 text-center">
        {`Signed in to ${server}`}
      </Text>
      {/*
       * Which OpenBot Mobile this is, as the web app and OpenBot Desktop show theirs beside the person's name, and
       * as ChatGPT's and Slack's phone apps say theirs at the foot of their settings. Held to copy it into a report.
       */}
      <Text
        variant="caption"
        tone="muted"
        selectable
        className="pt-1 text-center tabular-nums"
      >
        {VERSION_LINE}
      </Text>
    </ScrollScreen>
  );
}
