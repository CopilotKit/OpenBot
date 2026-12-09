/**
 * The reads Connections and an app's screen share: the person's apps and where each stands (./connect-app.ts), how
 * apps are set up here, and whether this OpenBot lets the phone connect one. The same reads the web app's Connections
 * makes: the apps added here, OpenBot's catalogue, how apps are set up, and the person's connections.
 */
import { everyPage, ME, ORGANIZATION_ID, readDeployment } from "./api";
import {
  getAppSetup,
  listAppDirectory,
  listApps,
} from "./api/generated/apps/apps";
import { listConnections } from "./api/generated/connections/connections";
import type {
  AppSetup,
  CatalogueAppEntry,
  Connection,
} from "./api/generated/model";
import { getAppsSetting } from "./api/generated/organization-settings/organization-settings";
import { getPerson } from "./api/generated/people/people";
import {
  type AppToAdd,
  addsApps,
  appsToAdd,
  type ReturnTo,
  removableApps,
  returnToFor,
  type YourApp,
  yourApps,
} from "./connect-app";
import { requestedApps } from "./directory";

/** Every connection the person holds, page by page. */
export function everyConnection(): Promise<Connection[]> {
  return everyPage(
    (page) => listConnections(ORGANIZATION_ID, ME, page),
    (page) => page.connections,
  );
}

export type YourConnections = {
  apps: YourApp[];
  setup: AppSetup;
  /** Where an app's sign-in sends the browser back to (src/connect-app.ts `returnToFor`). */
  returnTo: ReturnTo;
  /** The catalogue's apps the person can add and connect in one press; empty where they can't add apps. */
  toAdd: AppToAdd[];
  /** Whether the organization's apps are locked down, so only an admin adds one. */
  lockedDown: boolean;
  /**
   * Whether the person adds an app from the directory or by its address, as the web app's `mayAddApps` and apps-open
   * rule decide it: anybody on a personal OpenBot, an organization's owner or admin, and anybody while its apps are open.
   * Anybody else asks an admin for a directory app.
   */
  mayAdd: boolean;
  /** Whether the person may give a server's key when adding it: a personal OpenBot's one person, or an admin. */
  mayGiveKey: boolean;
  /** Whether this is a personal OpenBot (OpenBot Desktop's), whose one person is its admin. */
  personal: boolean;
  /** Whether this OpenBot has a directory of more apps to search and browse (Composio or Arcade). */
  directoryAvailable: boolean;
  /** The added apps the person may turn off for the organization, by id (src/connect-app.ts `removableApps`). */
  removable: Set<string>;
  /** The servers added just for this person, by id: removing one takes it from them alone. */
  justMine: Set<string>;
  /** The directory apps the person already asked an admin for, by slug. Empty for somebody who adds apps. */
  requested: Set<string>;
};

/**
 * Everything Connections shows. The four reads the list comes from fail together, as on the web app: apps without the
 * person's connections would say Connect over accounts they already have.
 */
export async function loadYourConnections(): Promise<YourConnections> {
  const [apps, catalogue, setup, connections, deployment, appsSetting, person] =
    await Promise.all([
      everyPage(
        (page) => listApps(ORGANIZATION_ID, page),
        (page) => page.apps,
      ),
      everyPage(
        (page) =>
          listAppDirectory(ORGANIZATION_ID, { source: "catalogue", ...page }),
        (page) => page.entries,
      ),
      getAppSetup(ORGANIZATION_ID),
      everyConnection(),
      // A deployment that can't be read offers nothing new: the list still shows.
      readDeployment(true).catch(() => undefined),
      // Whether anybody may add an app in the press that connects it: the organization's switch. Unread, nobody is
      // offered what the server might refuse.
      getAppsSetting(ORGANIZATION_ID).catch(() => undefined),
      // The person's role here, for who adds apps. Unread, they are taken as a member.
      getPerson(ORGANIZATION_ID, ME).catch(() => undefined),
    ]);
  const edition = deployment?.edition;
  const lockedDown = edition === "personal" ? false : appsSetting?.lockedDown;
  const added = new Set(apps.map((app) => app.id));
  const role = person?.person.role;
  const admin = role === "owner" || role === "admin";
  const mayGiveKey = edition === "personal" || admin;
  const mayAdd = mayGiveKey || lockedDown === false;
  return {
    apps: yourApps({ apps, catalogue, setup, connections }),
    setup,
    returnTo: returnToFor(deployment),
    toAdd: addsApps(edition, lockedDown)
      ? appsToAdd(
          catalogue.filter(
            (entry): entry is CatalogueAppEntry => entry.source === "catalogue",
          ),
          added,
        )
      : [],
    lockedDown: lockedDown !== false,
    mayAdd,
    mayGiveKey,
    personal: edition === "personal",
    removable: removableApps(apps, {
      personal: edition === "personal",
      admin,
      open: lockedDown === false,
      email: person?.person.email,
    }),
    justMine: new Set(
      apps.filter((app) => app.visibility === "private").map((app) => app.id),
    ),
    directoryAvailable: setup.directoryAvailable,
    // Only somebody who asks for apps has requests to show.
    requested:
      mayAdd || !setup.directoryAvailable
        ? new Set()
        : await requestedApps().catch(() => new Set<string>()),
  };
}
