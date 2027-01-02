import { createRouter } from "@tanstack/react-router";
import { PagePending } from "./components/layout/page-pending";
import { restoreParkedReturn } from "./lib/auth/return-address";
import { loadNewBuildOnNextPage } from "./lib/chunk-recovery";
import { reportRoutesOf } from "./lib/error-context";
import { ReportedErrorComponent } from "./lib/error-reporting";
import { followHistory } from "./lib/history-trail";
import { keepListPlaces } from "./lib/list-place";
import { loadCodeEarly } from "./lib/route-code";
import { parseSearchText } from "./lib/search-text";
import type { RouterContext } from "./router-context";
import { routeTree } from "./routeTree.gen";

// Back from signing in with a page too long to carry: its query goes back on the address first.
restoreParkedReturn();

export const router = createRouter({
  routeTree,
  context: {} as RouterContext,
  /*
   * The router's own search parsing, minus the numbers it cannot render back: see
   * `parseSearchText`. Every route that reads a parameter as text reads it through `searchText`,
   * which needs what arrives to be something that text can be recovered from.
   */
  parseSearch: parseSearchText,
  // The router's own error screen, which also tells OpenBot what it caught (lib/error-reporting.tsx).
  defaultErrorComponent: ReportedErrorComponent,
  /*
   * A page whose code or first data is slow says so in its own place once the router's pending wait
   * (its default, a second) is up, instead of the router keeping the last page drawn under the new
   * address. Without it no page had anything to show while it loaded, and Skills stayed on screen
   * at /channel/new for over twenty seconds (components/layout/page-pending.tsx).
   */
  defaultPendingComponent: PagePending,
  /*
   * Links load their page when a pointer rests on them. The query cache decides what is fresh, so
   * the router asks its loaders every time and does not keep a second opinion of its own. The
   * default 50 ms intent delay stays, so a pointer passing over a long sidebar does not flood the
   * server.
   */
  defaultPreload: "intent",
  defaultPreloadStaleTime: 0,
});

/*
 * The page's code, and `_authed`'s chunk with the large shared chunk, download while the sign-in
 * gates are asked instead of after them. router-core 1.171.27 emits `onBeforeLoad` before any
 * `beforeLoad`.
 */
loadCodeEarly(router);

// A part of a page whose file didn't load (a release replaced the build): the next page is the new build.
loadNewBuildOnNextPage(router);

// Each error report says the route's pattern the page was on, never its address (lib/error-context.ts).
reportRoutesOf(router);

// Where this window has been, so a Back link goes back to where the person came from (lib/history-trail.ts).
followHistory(router);

// Back to a list comes back to where the person was in it, on the row they opened (lib/list-place.ts).
keepListPlaces(router);

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}
