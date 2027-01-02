import type { QueryClient } from "@tanstack/react-query";
import { lazyRouteComponent } from "@tanstack/react-router";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { FIRST_SCREEN_WAIT_MS } from "@/lib/route-data";

/*
 * THE NEW DESIGN'S FRAME LOADS ONLY WHERE IT IS DRAWN. Settings and Admin draw today's frame, or in
 * the new design the app's frame (`RedesignFrame`), which brings the Bot rail, the lists, the side
 * panel and what they open. Imported by those routes, all of it was in their first load for
 * everybody, though only the new design draws it. So each route draws it through this, TanStack
 * Router's `lazyRouteComponent` (drawn at once once its code is in, with `preload`), and warms it in
 * its loader, so a new-design page never draws without its frame. (Bot admin sits under `_app`, whose
 * layout draws the app's frame itself, so its own import of the frame costs nothing more.)
 */
export const LazySettingsFrame = lazyRouteComponent(
  () => import("./settings-frame"),
  "SettingsFrame",
);

type Preloadable = { preload?: () => Promise<void> | undefined };

/**
 * For a route's loader: where the new design is on, the frames it draws are fetched before the page
 * is. Whether it is on is waited for as long as a page waits for its first screen's data
 * (`FIRST_SCREEN_WAIT_MS`), as the page itself would read it; a later answer still fetches them, in
 * the background, as the page draws today's frame meanwhile as it always has. Never rejects.
 */
export async function preloadNewDesignFrames(
  client: QueryClient | undefined,
  frames: readonly Preloadable[] = [LazySettingsFrame],
): Promise<void> {
  if (!client || currentOrganizationId() === undefined) return;
  const answered = client
    .ensureQueryData(redesignQueryOptions())
    .catch(() => false);
  const loaded = answered.then(async (on) => {
    if (on) await Promise.all(frames.map((frame) => frame.preload?.()));
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<"late">((resolve) => {
    timer = setTimeout(() => resolve("late"), FIRST_SCREEN_WAIT_MS);
  });
  const on = await Promise.race([answered, late]);
  clearTimeout(timer);
  // On in time: the page draws the frame, so it waits for it. Else the page doesn't wait.
  if (on === true) await loaded;
}
