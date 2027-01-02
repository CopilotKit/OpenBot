import {
  type AnyRoute,
  createRootRoute,
  createRoute,
} from "@tanstack/react-router";
// Loading the generated tree is what gives every route file's `Route` its parent, id and path.
import "@/routeTree.gen";

/**
 * A ROUTE FILE'S PAGE, MOUNTED IN A TEST'S OWN ROUTER UNDER THE ID IT HAS IN THE APP.
 *
 * A route file's page reads its own match through its `Route`: `Route.useSearch()`,
 * `Route.useParams()`, `Route.useNavigate()` look the match up by `Route.id`. That id is empty until
 * a router is built from the app's route tree, and the page then reads the nearest match, whatever
 * its id. Once any file in the same process has built one (every file that imports `@/router`
 * does), the id is the app's, `/_authed/_app/new-subthread`, and a test that mounted the page at
 * `/new-subthread` under its own root finds no match with that id: "Could not find an active match
 * from /_authed/_app/new-subthread". Each such file passed alone and failed after another, as bun
 * runs them when several files share a process.
 *
 * So a test never copies a route file's options into a route of its own. It names the route file's
 * `Route` here, and this builds the test's tree with that route's real ancestors (pathless `_authed`
 * and `_app` and any layout with a path, read from the generated route tree) as bare parents that
 * only render their child, so the copy gets the app's own id and full path. It also gives the app's
 * routes their ids at once, so a page always reads its match by its real id, as in the app, whether
 * the file runs alone or after another. app/tests/real-route-ids.test.ts holds every test file to
 * it.
 */

type OptionName = Exclude<
  keyof AnyRoute["options"],
  "id" | "path" | "getParentRoute"
> &
  string;

/** A route file's `Route`, mounted in the test's tree under its real id. */
export interface RealRoute {
  readonly kind: "real";
  readonly route: AnyRoute;
  readonly options: Record<string, unknown>;
}

/** A route of the test's own, placed under a route file's real address. */
export interface UnderRealRoute {
  readonly kind: "under";
  readonly parent: AnyRoute;
  readonly options: Record<string, unknown>;
}

type Entry = AnyRoute | RealRoute | UnderRealRoute;

/** What places a route in a tree; the helper sets it from the generated tree, never a test. */
const WIRING = new Set(["id", "path", "getParentRoute"]);

/**
 * `route` (a route file's `Route`) in the test's tree at its real id. It takes the route's own
 * `component`, or the options named in `take` (as `["validateSearch", "component"]`, or `"all"`:
 * everything the route file gives it, its checks and loader too), and anything else in `options`
 * replaces or adds to them: a stand-in `component`, a test's own `beforeLoad`.
 */
export function real(
  route: unknown,
  {
    take = ["component"],
    ...options
  }: { take?: readonly OptionName[] | "all" } & Record<string, unknown> = {},
): RealRoute {
  const file = route as AnyRoute;
  const own = file.options as unknown as Record<string, unknown>;
  const taken: Record<string, unknown> = {};
  for (const name of take === "all" ? Object.keys(own) : take)
    if (!WIRING.has(name)) taken[name] = own[name];
  return { kind: "real", route: file, options: { ...taken, ...options } };
}

/**
 * A route of the test's own (its `path` or `id`, `component` and the rest, without
 * `getParentRoute`) under `parent`'s real address: a stand-in page beside the real ones, inside
 * the same layout.
 */
export function under(
  parent: unknown,
  options: Record<string, unknown>,
): UnderRealRoute {
  return { kind: "under", parent: parent as AnyRoute, options };
}

function wiring(route: AnyRoute): Record<string, unknown> {
  const { id, path } = route.options as { id?: string; path?: string };
  if (id === undefined && path === undefined)
    throw new Error(
      "real-route-ids: this route is not in the app's route tree (no id or path from routeTree.gen)",
    );
  return {
    ...(id === undefined ? {} : { id }),
    ...(path === undefined ? {} : { path }),
  };
}

/** The route's parent in the app, or null under the root. */
function parentInApp(route: AnyRoute): AnyRoute | null {
  const parent = (
    route.options as { getParentRoute?: () => AnyRoute }
  ).getParentRoute?.();
  if (!parent)
    throw new Error(
      "real-route-ids: a route file's Route has no parent; is it in routeTree.gen?",
    );
  return parent.isRoot ? null : parent;
}

/** Gives the route and its ancestors their app ids, as the app's router does when it is built. */
function giveAppIds(route: AnyRoute): void {
  const chain: AnyRoute[] = [];
  for (let at: AnyRoute | null = route; at; at = parentInApp(at))
    chain.unshift(at);
  const top = chain[0]?.options as
    | { getParentRoute?: () => AnyRoute }
    | undefined;
  const root = top?.getParentRoute?.();
  for (const at of root ? [root, ...chain] : chain) {
    const route = at as unknown as {
      originalIndex?: number;
      init: (opts: { originalIndex: number }) => void;
    };
    route.init({ originalIndex: route.originalIndex ?? 0 });
  }
}

/**
 * A test's root route with the app's root route's options (its `component`, or those named in
 * `take`) and `options` over them. A root's id is always `__root__`, so nothing is wired.
 */
export function realRoot(
  route: unknown,
  {
    take = ["component"],
    ...options
  }: { take?: readonly OptionName[] | "all" } & Record<string, unknown> = {},
): AnyRoute {
  const { options: taken } = real(route, { take });
  return createRootRoute({
    ...taken,
    ...options,
  } as never) as unknown as AnyRoute;
}

/**
 * `root` with `entries` as its tree: routes of the test's own (made with
 * `getParentRoute: () => root`) at the top, `real(...)` copies under their real ids, `under(...)`
 * routes beneath theirs. Returns `root`, ready for `createRouter({ routeTree })`.
 */
export function routeTreeWith<TRoot extends AnyRoute>(
  root: TRoot,
  entries: readonly Entry[],
): TRoot {
  const mounted = new Map<AnyRoute, Record<string, unknown>>();
  for (const entry of entries) {
    if (!("kind" in entry) || entry.kind !== "real") continue;
    if (mounted.has(entry.route))
      throw new Error("real-route-ids: the same route is mounted twice");
    mounted.set(entry.route, entry.options);
  }

  const top: AnyRoute[] = [];
  const copies = new Map<AnyRoute, { copy: AnyRoute; children: AnyRoute[] }>();
  const copyOf = (
    route: AnyRoute,
  ): { copy: AnyRoute; children: AnyRoute[] } => {
    const known = copies.get(route);
    if (known) return known;
    const parent = parentInApp(route);
    const parentCopy = parent ? copyOf(parent) : null;
    const copy = createRoute({
      ...(mounted.get(route) ?? {}),
      getParentRoute: () => (parentCopy ? parentCopy.copy : root),
    } as never) as unknown as AnyRoute;
    // Both, as the generated tree sets them, so the copy's id and full path are the route's own.
    copy.update(wiring(route) as never);
    const made = { copy, children: [] as AnyRoute[] };
    copies.set(route, made);
    (parentCopy ? parentCopy.children : top).push(copy);
    giveAppIds(route);
    return made;
  };

  for (const entry of entries) {
    if (!("kind" in entry)) top.push(entry as AnyRoute);
    else if (entry.kind === "real") copyOf(entry.route);
    else {
      const parent = copyOf(entry.parent);
      parent.children.push(
        createRoute({
          ...entry.options,
          getParentRoute: () => parent.copy,
        } as never) as unknown as AnyRoute,
      );
    }
  }
  for (const { copy, children } of copies.values())
    if (children.length > 0) copy.addChildren(children);
  root.addChildren(top);
  return root;
}
