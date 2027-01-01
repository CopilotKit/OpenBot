import { router } from "expo-router";
import {
  IconArrowsExchange,
  IconArtboard,
  IconBuilding,
  IconChartBar,
  IconCreditCard,
  IconInbox,
  IconLayoutGrid,
  IconShield,
} from "../icons";
import type { ListedOrganization } from "../organization";
import { queries } from "../queries";
import {
  administers,
  billsOrganization,
  invitationsWaiting,
  MORE_ROWS,
  ORGANIZATION_ROWS,
  planPill,
  WEB_APP_PAGES,
  type WebAppPage,
} from "../shared-copy/account-places";
import { useLoad } from "../use-load";
import { useOpenWebPage } from "../use-web-page";
import {
  AccountCount,
  AccountHeading,
  AccountPill,
  AccountRow,
} from "./account-list";

/*
 * ACCOUNT'S ORGANIZATION AND MORE, in the new design (prototype `general`, its phone groups): under the organization's
 * name, Switch organization, Organization with the invitations waiting, Billing with where the plan stands, Usage,
 * and Admin settings for an owner or an admin; then More: Explore Bots, Artifacts and the Inbox.
 *
 * What the phone does itself opens here: switching (and leaving or deleting, on the same screen) and the Inbox tab.
 * The rest is the web app's, as the app guidelines keep admin consoles and payment on the web: each of those rows opens
 * the web app's page in the phone's browser, on this OpenBot and in the organization the person works in
 * (../use-web-page.ts). A row shows only where the person can use it, by the web app's own rules: Billing where this
 * OpenBot bills the organization (the plan is required), Usage where it counts usage (`tokenUsage`), Admin settings for
 * an owner or an admin. The words and the rules are both apps' (shared/account-places.ts).
 */

/** What the organization's rows show: drawn from the server on Account, from a sample in the gallery. */
export type OrganizationShown = {
  name: string | undefined;
  /** Invitations waiting for the person's answer. */
  waiting: number;
  /** Billing's pill, or null for none; Billing itself only where `billing`. */
  pill: string | null;
  billing: boolean;
  usage: boolean;
  admin: boolean;
};

/** The organization's heading and rows, as they are shown. */
export function OrganizationList({
  shown,
  onSwitch,
  onOpen,
}: {
  shown: OrganizationShown;
  onSwitch: () => void;
  onOpen: (page: WebAppPage) => void;
}) {
  const { waiting, pill } = shown;
  return (
    <>
      <AccountHeading title={shown.name || ORGANIZATION_ROWS.organization} />
      {/* Switching, leaving and deleting: the phone's own screen. */}
      <AccountRow
        icon={IconArrowsExchange}
        title={ORGANIZATION_ROWS.switch}
        onPress={onSwitch}
      />
      <AccountRow
        icon={IconBuilding}
        title={ORGANIZATION_ROWS.organization}
        inBrowser
        {...(waiting > 0
          ? {
              after: <AccountCount count={waiting} />,
              spoken: invitationsWaiting(waiting),
            }
          : {})}
        onPress={() => onOpen("organization")}
      />
      {shown.billing ? (
        <AccountRow
          icon={IconCreditCard}
          title={ORGANIZATION_ROWS.billing}
          inBrowser
          {...(pill
            ? { after: <AccountPill>{pill}</AccountPill>, spoken: pill }
            : {})}
          onPress={() => onOpen("billing")}
        />
      ) : null}
      {shown.usage ? (
        <AccountRow
          icon={IconChartBar}
          title={ORGANIZATION_ROWS.usage}
          inBrowser
          onPress={() => onOpen("usage")}
        />
      ) : null}
      {shown.admin ? (
        <AccountRow
          icon={IconShield}
          title={ORGANIZATION_ROWS.admin}
          inBrowser
          onPress={() => onOpen("admin")}
        />
      ) : null}
    </>
  );
}

/** More's heading and its rows: Explore Bots and Artifacts on the web, and the phone's own Inbox tab. */
export function MoreList({
  onOpen,
  onInbox,
}: {
  onOpen: (page: WebAppPage) => void;
  onInbox: () => void;
}) {
  return (
    <>
      <AccountHeading title={MORE_ROWS.heading} />
      <AccountRow
        icon={IconLayoutGrid}
        title={MORE_ROWS.explore}
        inBrowser
        onPress={() => onOpen("explore")}
      />
      <AccountRow
        icon={IconArtboard}
        title={MORE_ROWS.artifacts}
        inBrowser
        onPress={() => onOpen("artifacts")}
      />
      <AccountRow icon={IconInbox} title={MORE_ROWS.inbox} onPress={onInbox} />
    </>
  );
}

/** The organization's rows on Account, from what the server says of it and of the person. */
export function OrganizationRows({
  current,
  signedIn,
}: {
  /** The organization the person works in, as their list of them says it. */
  current: ListedOrganization | undefined;
  signedIn: boolean;
}) {
  const openWebPage = useOpenWebPage();
  const deployment = useLoad(queries.deployment(), signedIn).data;
  const plan = useLoad(queries.organizationPlan(), signedIn).data;
  const waiting = useLoad(queries.invitationsWaiting(), signedIn).data ?? 0;
  return (
    <OrganizationList
      shown={{
        name: current?.name,
        waiting,
        pill: planPill(plan),
        billing: billsOrganization(plan),
        usage: deployment?.tokenUsage === true,
        admin: administers(current?.role),
      }}
      onSwitch={() => router.push("/organizations")}
      onOpen={(page) => openWebPage(WEB_APP_PAGES[page])}
    />
  );
}

/** More on Account. */
export function MoreRows() {
  const openWebPage = useOpenWebPage();
  return (
    <MoreList
      onOpen={(page) => openWebPage(WEB_APP_PAGES[page])}
      onInbox={() => router.push("/notifications")}
    />
  );
}
