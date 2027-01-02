import { appName, vendorName } from "@openbot/shared/app-name";
import { type QueryClient, queryOptions } from "@tanstack/react-query";
import type { App } from "@/lib/api/generated/model";
import {
  appSetupQueryOptions,
  appsQueryOptions,
  type CatalogueItem,
  catalogueQueryOptions,
  type DirectoryApp,
  directorySlug,
  popularAppQueryOptions,
} from "@/lib/apps/queries";
import { appsSettingQueryOptions } from "@/lib/enterprise/queries";
import { serviceTermsQueryOptions } from "@/lib/service-terms/queries";

/**
 * The apps Your apps offers: the ones this person can connect now with their own sign-in, the most
 * used first, ten at most.
 */

/**
 * The apps people connect most, in the order they are offered. Matched to an app by its key with
 * the directory's prefix taken off and squashed ("composio-gmail" and "google-calendar" alike), or
 * by its name, since the same app can come from OpenBot's catalogue or from the directory.
 */
export const MOST_USED = [
  "gmail",
  "googlecalendar",
  "slack",
  "notion",
  "googledrive",
  "outlook",
  "microsoftteams",
  "linear",
  "github",
  "hubspot",
] as const;

const MOST = 10;

export type OnboardingApp = {
  key: string;
  /** The app's id once it is added. */
  serverId: string | null;
  directoryEntryId?: string;
  title: string;
  logo: string | null;
  /**
   * What onboarding's analytics call the app: a key OpenBot's catalogue or the directory gave it,
   * NEVER AN ID SOMEBODY TYPED. A server added by its address has the id its admin gave it, which
   * can be anything (a client's name, a project), so it is only ever `custom`.
   */
  reportAs: string;
};

/** How onboarding's analytics name an app added by its address (`OnboardingApp.reportAs`). */
export const CUSTOM_APP = "custom";

function squashed(text: string): string {
  return text.toLowerCase().replace(/[^a-z0-9]/g, "");
}

export type MostUsed = (typeof MOST_USED)[number];

/**
 * Which of {@link MOST_USED} an app is, or null: its key with the directory's prefix taken off and
 * squashed, else its squashed name, so the same app from the catalogue or the directory is one.
 */
export function mostUsedKey(app: {
  key: string;
  title?: string;
}): MostUsed | null {
  const key = directorySlug(app.key) ?? app.key;
  const keys = [squashed(key.replace(/^(?:composio|arcade)-/, ""))];
  if (app.title) keys.push(squashed(app.title));
  return MOST_USED.find((used) => keys.includes(used)) ?? null;
}

/** Where an app sits in {@link MOST_USED}, or past its end. */
function rank(app: { key: string; title: string }): number {
  const key = mostUsedKey(app);
  return key === null ? MOST_USED.length : MOST_USED.indexOf(key);
}

/**
 * Whether this person can connect an added app with their own sign-in now. An app from the
 * directory in each person's own account needs nothing set up first. Any other app signs each
 * person in only where OpenBot holds or registers its client; one that needs an admin to type a
 * client in first is left out.
 */
function connectsOwnNow(
  app: App,
  catalogue: Map<string, CatalogueItem>,
): boolean {
  if (app.source === "directory")
    return (
      app.accountMode === "personal" &&
      app.connectsWith !== "key" &&
      app.connectsWith !== "nothing"
    );
  const ownSignIn =
    app.source === "catalogue"
      ? catalogue.get(app.id)?.auth === "user-oauth"
      : app.signIn;
  return ownSignIn && (app.hasCredential || app.dynamicClient);
}

export function onboardingApps({
  apps,
  catalogue,
  canAdd,
  directory = [],
}: {
  apps: App[];
  catalogue: CatalogueItem[];
  /** The person may add an app from the catalogue (an admin, or the personal edition). */
  canAdd: boolean;
  /** Popular directory entries, read only where the person can add them. */
  directory?: DirectoryApp[];
}): OnboardingApp[] {
  const byKey = new Map(catalogue.map((item) => [item.key, item]));
  const added = new Set(apps.map((app) => app.id));
  const offered: OnboardingApp[] = apps
    .filter((app) => connectsOwnNow(app, byKey))
    .map((app) => ({
      key: app.id,
      serverId: app.id,
      ...(app.directoryEntryId
        ? { directoryEntryId: app.directoryEntryId }
        : {}),
      // One naming rule for an app on every surface (shared/app-name.ts).
      title: appName(app.id, app.title),
      logo: app.logo,
      reportAs: app.source === "address" ? CUSTOM_APP : app.id,
    }));
  if (canAdd) {
    for (const item of catalogue) {
      if (added.has(item.key) || item.auth !== "user-oauth" || !item.oneStep)
        continue;
      const popular = mostUsedKey(item);
      if (popular && offered.some((app) => mostUsedKey(app) === popular))
        continue;
      offered.push({
        key: item.key,
        serverId: null,
        directoryEntryId: `catalogue:${item.key}`,
        title: appName(item.key, item.title),
        logo: null,
        reportAs: item.key,
      });
    }
  }
  const addedEntries = new Set(apps.map((app) => app.directoryEntryId));
  for (const entry of directory) {
    const popular = mostUsedKey({ key: entry.id, title: entry.title });
    if (
      !popular ||
      entry.appId !== null ||
      addedEntries.has(entry.id) ||
      offered.some((app) => mostUsedKey(app) === popular)
    )
      continue;
    offered.push({
      key: popular,
      serverId: null,
      directoryEntryId: entry.id,
      title: vendorName(popular),
      logo: entry.logo,
      reportAs: popular,
    });
  }
  // Catalogue order for the rest: an added app sits where its catalogue entry does.
  const place = (app: OnboardingApp) => {
    const at = catalogue.findIndex((item) => item.key === app.key);
    return at === -1 ? catalogue.length : at;
  };
  return offered
    .map((app, index) => ({ app, index }))
    .sort(
      (a, b) =>
        rank(a.app) - rank(b.app) ||
        place(a.app) - place(b.app) ||
        a.index - b.index,
    )
    .map(({ app }) => app)
    .slice(0, MOST);
}

export const onboardingAppsKey = (canAdd: boolean) =>
  ["plugins", "apps", "onboarding", { canAdd }] as const;

/**
 * How long onboarding waits for the popular directory lookups before it goes on without them. In
 * an object so a test can wait less.
 */
export const onboardingAppsDeps = { directoryWaitMs: 3_000 };

/** Cloud can offer the popular apps before the organization has added them. */
async function cloudDirectoryApps(
  client: QueryClient,
  canAdd: boolean,
): Promise<DirectoryApp[]> {
  // A failed read offers nothing from the directory, like the reads below, rather than failing
  // the apps already added along with it.
  const terms = await client
    .ensureQueryData(serviceTermsQueryOptions())
    .catch(() => null);
  if (!terms?.current) return [];

  const setup = await client
    .fetchQuery(appSetupQueryOptions())
    .catch(() => null);
  if (!setup?.directoryAvailable) return [];
  if (!canAdd) {
    const setting = await client
      .fetchQuery(appsSettingQueryOptions())
      .catch(() => null);
    if (setting?.lockedDown !== false) return [];
  }

  // Reuse Browse apps' cached, bounded name lookups. A broker outage can leave the apps
  // already configured in OpenBot available to connect. ONBOARDING WAITS FOR THIS (the terms
  // screen and onboarding's first step), so a lookup still out after `directoryWaitMs` offers
  // nothing this time; it carries on into the cache for the next read.
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new Error("directory lookup too slow")),
      onboardingAppsDeps.directoryWaitMs,
    );
  });
  const results = await Promise.allSettled(
    MOST_USED.map((key) =>
      Promise.race([
        client.fetchQuery(popularAppQueryOptions(vendorName(key))),
        deadline,
      ]),
    ),
  ).finally(() => clearTimeout(timer));
  return results.flatMap((result, index) => {
    if (result.status !== "fulfilled") return [];
    const match = result.value.apps.find(
      (entry) =>
        mostUsedKey({ key: entry.id, title: entry.title }) ===
          MOST_USED[index] &&
        entry.connectsWith === "sign-in" &&
        !entry.cannotConnect,
    );
    return match ? [match] : [];
  });
}

/**
 * Already added apps, one-step catalogue apps and Cloud's popular directory sign-ins.
 * Under `["plugins"]`, so an app change refreshes it with everything else.
 */
export function onboardingAppsQueryOptions(canAdd: boolean) {
  return queryOptions({
    queryKey: onboardingAppsKey(canAdd),
    // signal not taken: made of other reads, each its own query with its own signal (`fetchQuery`).
    queryFn: async ({ client }): Promise<OnboardingApp[]> => {
      const [apps, catalogue, directory] = await Promise.all([
        client.fetchQuery(appsQueryOptions()),
        client.fetchQuery(catalogueQueryOptions()),
        cloudDirectoryApps(client, canAdd),
      ]);
      return onboardingApps({ apps, catalogue, canAdd, directory });
    },
  });
}

/**
 * The apps step describes capabilities the current OpenBot offers for this person.
 */
export function appsSentence({
  memory,
  proactive,
}: {
  memory: boolean;
  proactive: boolean;
}) {
  const clauses = [
    "run routines",
    ...(memory ? ["learn from past work"] : []),
    ...(proactive ? ["watch your connected accounts for updates"] : []),
  ];
  const last = clauses.pop();
  const listed = clauses.length ? `${clauses.join(", ")} and ${last}` : last;
  return `Your Bots can ${listed}.`;
}
