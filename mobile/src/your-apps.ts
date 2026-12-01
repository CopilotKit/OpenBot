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
import {
  type AppToAdd,
  addsApps,
  appsToAdd,
  phoneConnects,
  type YourApp,
  yourApps,
} from "./connect-app";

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
  /** Whether the phone may connect an app here (`mobileConnections`). */
  phoneConnects: boolean;
  /** The catalogue's apps the person can add and connect in one press; empty where they can't add apps. */
  toAdd: AppToAdd[];
  /** Whether the organization's apps are locked down, so only an admin adds one. */
  lockedDown: boolean;
};

/**
 * Everything Connections shows. The four reads the list comes from fail together, as on the web app: apps without the
 * person's connections would say Connect over accounts they already have.
 */
export async function loadYourConnections(): Promise<YourConnections> {
  const [apps, catalogue, setup, connections, deployment, appsSetting] =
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
    ]);
  const edition = deployment?.edition;
  const lockedDown = edition === "personal" ? false : appsSetting?.lockedDown;
  const added = new Set(apps.map((app) => app.id));
  return {
    apps: yourApps({ apps, catalogue, setup, connections }),
    setup,
    phoneConnects: phoneConnects(deployment),
    toAdd: addsApps(edition, lockedDown)
      ? appsToAdd(
          catalogue.filter(
            (entry): entry is CatalogueAppEntry => entry.source === "catalogue",
          ),
          added,
        )
      : [],
    lockedDown: lockedDown !== false,
  };
}
