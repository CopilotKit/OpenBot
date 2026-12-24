import type { AssistantImport, ReconnectApp } from "@/lib/api/generated/model";

/**
 * THE APPS AN IMPORT FROM ANOTHER ASSISTANT LEFT FOR THE PERSON TO CONNECT.
 *
 * An import from ChatGPT, Claude or Grok Bot brings the apps the person had connected there as a
 * list to connect again: no sign-in moves, as with every importer (ChatGPT's desktop import,
 * Hermes, MausBot). The server finds each app in OpenBot and adds it where the person may, and the
 * finished import lists it (`reconnect`). They join the apps a move left on the same reconnect
 * list, by the same rules (moved-apps.ts), each saying where it came from ("From ChatGPT").
 */

/**
 * Every app the person's finished imports listed, once each, newest import first: the same app
 * listed by two imports (ChatGPT, then Claude) is one app to connect. Only `imported` ones count.
 * Each says where it came from, by the import's own name for its source where the app doesn't.
 */
export function importedApps(
  imports: readonly AssistantImport[],
): ReconnectApp[] {
  const seen = new Set<string>();
  const apps: ReconnectApp[] = [];
  for (const one of imports) {
    if (one.status !== "imported") continue;
    for (const app of one.reconnect ?? []) {
      if (seen.has(app.appId)) continue;
      seen.add(app.appId);
      const from = app.importedFrom ?? one.sourceName;
      apps.push(from ? { ...app, importedFrom: from } : app);
    }
  }
  return apps;
}

/**
 * The moves' apps and the imports' apps as one list, an app both listed once (the move's entry,
 * which knows its account and Bots).
 */
export function appsToReconnect(
  moved: readonly ReconnectApp[],
  imported: readonly ReconnectApp[],
): ReconnectApp[] {
  const ids = new Set(moved.map((app) => app.appId));
  return [...moved, ...imported.filter((app) => !ids.has(app.appId))];
}

/** "From ChatGPT", for an app an import listed; null for one a move listed. */
export function cameFrom(
  app: Pick<ReconnectApp, "importedFrom">,
): string | null {
  return app.importedFrom ? `From ${app.importedFrom}` : null;
}

/**
 * Where the listed apps were connected, as the end of "They were connected …": in OpenBot on the
 * person's computer for a move's, in the one assistant they came from, or where they worked before
 * where they came from several places.
 */
export function connectedWhere(
  apps: readonly Pick<ReconnectApp, "importedFrom">[],
): string {
  const places = new Set(apps.map((app) => app.importedFrom ?? null));
  if (places.size === 1) {
    const [only] = places;
    return only ? `in ${only}` : "in OpenBot on your computer";
  }
  return "where you worked before";
}
