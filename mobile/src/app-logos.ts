/**
 * An app's logo, wherever OpenBot has one, so an app is drawn as itself in a conversation: its card and the steps that
 * used it. A Bot's answer often names an app with no logo (one nobody added yet), so the logo is looked for in the
 * organization's apps (listApps), then in the directory of apps OpenBot can add (listAppDirectory), by its id and then
 * by its name. A plug stands in only where none of them has one.
 *
 * Read once and shared: the apps every few minutes, each directory search once.
 */
import { everyPage, ORGANIZATION_ID } from "./api";
import { listApps } from "./api/generated/apps/apps";
import { directoryPage } from "./directory";
import { useLoad } from "./use-load";

const APPS_STALE_MS = 5 * 60_000;

/** The organization's apps' logos, by app id. Empty until read, and if they can't be. */
export function useAppLogos(): ReadonlyMap<string, string> {
  const apps = useLoad({
    queryKey: ["apps", "logos"],
    queryFn: async () => {
      const all = await everyPage(
        (page) => listApps(ORGANIZATION_ID, page),
        (page) => page.apps,
      );
      return new Map(
        all.flatMap((app) => (app.logo ? [[app.id, app.logo] as const] : [])),
      );
    },
    staleTime: APPS_STALE_MS,
  }).data;
  return apps ?? NO_LOGOS;
}

const NO_LOGOS: ReadonlyMap<string, string> = new Map();

/**
 * One app's logo: the one given, else the organization's app of that id, else the directory's entry of that name. Null
 * while looked for and where there is none.
 */
export function useAppLogo(
  appId: string,
  title: string,
  given: string | null | undefined,
): string | null {
  const logos = useAppLogos();
  const known = given || logos.get(appId) || null;
  const found = useLoad(
    {
      queryKey: ["apps", "directory-logo", title.toLocaleLowerCase()],
      queryFn: async () => {
        // One page of the search for its name: an app of that very name is among the first matches.
        const { entries } = await directoryPage(title);
        const named = title.toLocaleLowerCase();
        return (
          entries.find((entry) => entry.title.toLocaleLowerCase() === named)
            ?.logo ?? null
        );
      },
      staleTime: Number.POSITIVE_INFINITY,
    },
    !known && title.trim() !== "",
  ).data;
  return known ?? found ?? null;
}
