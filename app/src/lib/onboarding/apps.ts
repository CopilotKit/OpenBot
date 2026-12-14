import { appName } from "@openbot/shared/app-name";
import { queryOptions } from "@tanstack/react-query";
import type { App } from "@/lib/api/generated/model";
import {
  appsQueryOptions,
  type CatalogueItem,
  catalogueQueryOptions,
} from "@/lib/apps/queries";
import { appConfig } from "@/lib/generated/application-config";
import { queryClient } from "@/query-client";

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
  /** The app's id once it is added; null for a catalogue entry the press adds first. */
  serverId: string | null;
  title: string;
  logo: string | null;
};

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
  const keys = [squashed(app.key.replace(/^(?:composio|arcade)-/, ""))];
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
  if (app.source === "directory") return app.accountMode === "personal";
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
}: {
  apps: App[];
  catalogue: CatalogueItem[];
  /** The person may add an app from the catalogue (an admin, or the personal edition). */
  canAdd: boolean;
}): OnboardingApp[] {
  const byKey = new Map(catalogue.map((item) => [item.key, item]));
  const added = new Set(apps.map((app) => app.id));
  const offered: OnboardingApp[] = apps
    .filter((app) => connectsOwnNow(app, byKey))
    .map((app) => ({
      key: app.id,
      serverId: app.id,
      // One naming rule for an app on every surface (shared/app-name.ts).
      title: appName(app.id, app.title),
      logo: app.logo,
    }));
  if (canAdd) {
    for (const item of catalogue) {
      if (added.has(item.key) || item.auth !== "user-oauth" || !item.oneStep)
        continue;
      offered.push({
        key: item.key,
        serverId: null,
        title: appName(item.key, item.title),
        logo: null,
      });
    }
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
 * The apps Your apps offers, from the apps added here and, for whoever may add one, the catalogue.
 * Under `["plugins"]`, so an app change refreshes it with everything else.
 */
export function onboardingAppsQueryOptions(canAdd: boolean) {
  return queryOptions({
    queryKey: onboardingAppsKey(canAdd),
    queryFn: async (): Promise<OnboardingApp[]> => {
      const [apps, catalogue] = await Promise.all([
        queryClient.fetchQuery(appsQueryOptions()),
        queryClient.fetchQuery(catalogueQueryOptions()),
      ]);
      return onboardingApps({ apps, catalogue, canAdd });
    },
  });
}

/**
 * The line above the apps, saying only what this OpenBot does: memory only where it is offered
 * (never in the personal edition), proactive work only where it is on for the person. `[name]` is
 * an icon, drawn like a word and left out of what a screen reader reads.
 */
export function appsSentence({
  memory,
  proactive,
}: {
  memory: boolean;
  proactive: boolean;
}) {
  const clauses = [
    "create [routines] routines",
    ...(memory ? ["learn from past interactions [memory]"] : []),
    ...(proactive ? ["do proactive work on your behalf [proactive]"] : []),
  ];
  const last = clauses.pop();
  const listed = clauses.length ? `${clauses.join(", ")} and ${last}` : last;
  return `${appConfig.brand.productName}'s Bots can ${listed}.`;
}
