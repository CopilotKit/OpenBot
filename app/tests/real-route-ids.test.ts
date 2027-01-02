import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { Route as NewSubthreadRoute } from "@/routes/_authed/_app/new-subthread";
import { Route as AdminAuditRoute } from "@/routes/_authed/admin/audit";
import { Route as AdminRoute } from "@/routes/_authed/admin/route";
import { real, routeTreeWith, under } from "./real-route-ids";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: a test mounts a route file's page only through real-route-ids.ts, under the id the page
 * has in the app.
 *
 * A route file's page reads its match by its `Route`'s id, which is set once any file in the same
 * process builds the app's router. A test that copied the page's options into a route of its own
 * (`component: NewSubthreadRoute.options.component` at `/new-subthread` under its own root) passed
 * alone and failed after such a file with "Could not find an active match from
 * /_authed/_app/new-subthread". A test that mounted the route file's own `Route` with
 * `Route.update({ getParentRoute: ... })` moved that route into its tree for every later file in the
 * process, the app's router included. So, in every file under app/tests but the helper:
 *   - no `.options.component`: the page is mounted with `real(Route)` (a file that only walks the
 *     app's own router, from `@/router`, reads its routes as they are);
 *   - in a file that builds a router, no other option read off a route file's `Route` either
 *     (`real(Route, { take: ["validateSearch", "component"] })`). A file without a router may still
 *     call a `beforeLoad` or `validateSearch` on its own;
 *   - no `.update(` on a route file's `Route`, anywhere.
 */
const TESTS = import.meta.dir;
const HELPER = "real-route-ids.ts";
const SELF = "real-route-ids.test.ts";

function* testFiles(path: string): Generator<string> {
  for (const name of readdirSync(join(TESTS, path))) {
    const child = path ? join(path, name) : name;
    if (statSync(join(TESTS, child)).isDirectory()) yield* testFiles(child);
    else if (/\.(ts|tsx)$/.test(name)) yield child;
  }
}

/** The names a file gives to values it imports from a route file. */
function routeImports(source: string): string[] {
  const names: string[] = [];
  for (const [, list] of source.matchAll(
    /import\s*\{([^}]*)\}\s*from\s*["']@\/routes\/[^"']+["']/g,
  ))
    for (const part of (list ?? "").split(",")) {
      const words = part.trim().split(/\s+/);
      if (words[0] === "type" || !words[0]) continue;
      names.push(words.length >= 3 && words[1] === "as" ? words[2] : words[0]);
    }
  return names.filter((name) => /^[A-Za-z_$][\w$]*$/.test(name));
}

const forPattern = (name: string) => name.replace(/[$]/g, "\\$");

/** Where one test file mounts a route file's page some other way than through the helper. */
export function otherMounts(file: string, source: string): string[] {
  if (file === HELPER || file === SELF) return [];
  const found: string[] = [];
  const buildsRouter = /\bcreateRouter\s*\(/.test(source);
  const names = routeImports(source);
  const at = (index: number) => {
    const line = source.slice(0, index).split("\n").length;
    return `${file}:${line}`;
  };
  // The app's own router, walked as it is, holds every page under its real id already.
  const onlyAppRouter =
    !buildsRouter && /from\s*["']@\/router["']/.test(source);
  if (!onlyAppRouter)
    for (const match of source.matchAll(/\.options\s*\.\s*component\b/g))
      found.push(`${at(match.index ?? 0)} reads a page's .options.component`);
  for (const match of source.matchAll(
    /\(\s*await\s+import\(\s*["']@\/routes\/[^"']+["']\s*\)\s*\)\s*\.\s*Route\s*\.\s*(options|update)\b/g,
  ))
    found.push(
      `${at(match.index ?? 0)} reads a route file's Route.${match[1]}`,
    );
  for (const name of names) {
    const id = forPattern(name);
    const direct = new RegExp(`\\b${id}\\s*\\.\\s*update\\s*\\(`, "g");
    const cast = new RegExp(
      // A cast's type may hold `;` (`{ update: (o: unknown) => X; }`), so it reads a bounded stretch.
      `\\(\\s*${id}\\s+as\\b[\\s\\S]{0,400}?\\)\\s*\\.\\s*update\\s*\\(`,
      "g",
    );
    for (const match of [...source.matchAll(direct), ...source.matchAll(cast)])
      found.push(`${at(match.index ?? 0)} moves ${name} with .update(...)`);
    if (buildsRouter)
      for (const match of source.matchAll(
        new RegExp(
          `\\b${id}\\s*\\.\\s*options\\b(?!\\s*\\.\\s*component\\b)`,
          "g",
        ),
      ))
        found.push(
          `${at(match.index ?? 0)} copies ${name}.options into its own router`,
        );
  }
  return [...new Set(found)];
}

test("every test mounts a route file's page under its real id, through real-route-ids.ts", () => {
  const found: string[] = [];
  for (const file of testFiles(""))
    found.push(...otherMounts(file, readFileSync(join(TESTS, file), "utf8")));
  expect(found).toEqual([]);
});

test("the guard finds each way a page was mounted under an id of the test's own", () => {
  const copied = `import { createRouter, createRoute } from "@tanstack/react-router";
import { Route as NewSubthreadRoute } from "@/routes/_authed/_app/new-subthread";
createRoute({ path: "/new-subthread", validateSearch: NewSubthreadRoute.options.validateSearch, component: NewSubthreadRoute.options.component });
createRouter({ routeTree });`;
  expect(otherMounts("planted.test.tsx", copied)).toEqual([
    "planted.test.tsx:3 reads a page's .options.component",
    "planted.test.tsx:3 copies NewSubthreadRoute.options into its own router",
  ]);
  const moved = `import { Route as StartRoute } from "@/routes/_authed/_app/start.$startId";
import { Route } from "@/routes/_authed/onboarding";
StartRoute.update({ id: "/start/$startId", getParentRoute: () => rootRoute });
(Route as unknown as { update: (o: unknown) => unknown }).update({ id: "/onboarding" });`;
  expect(otherMounts("planted.fixture.tsx", moved)).toEqual([
    "planted.fixture.tsx:3 moves StartRoute with .update(...)",
    "planted.fixture.tsx:4 moves Route with .update(...)",
  ]);
  const castWithMembers = `import { Route as OnboardingRoute } from "@/routes/_authed/onboarding";
const onboarding = (
  OnboardingRoute as unknown as {
    update: (options: unknown) => typeof OnboardingRoute;
    id: string;
  }
).update({ id: "/onboarding" });`;
  expect(otherMounts("planted.fixture.tsx", castWithMembers)).toEqual([
    "planted.fixture.tsx:2 moves OnboardingRoute with .update(...)",
  ]);
  const dynamic = `const Page = (await import("@/routes/_authed/_app/index")).Route.options.component;`;
  expect(otherMounts("planted.tsx", dynamic)).toContain(
    "planted.tsx:1 reads a route file's Route.options",
  );
  // Without a router of its own, a file may call a route's own check.
  const called = `import { Route as AdminRoute } from "@/routes/_authed/admin/route";
const beforeLoad = AdminRoute.options.beforeLoad;`;
  expect(otherMounts("called.test.tsx", called)).toEqual([]);
});

test("a page copied under the test's own root matches under an id its own Route never reads", async () => {
  // What the tests did before: the page's options in a route of the test's own.
  const root = createRootRoute();
  const copy = createRoute({
    getParentRoute: () => root,
    path: "/new-subthread",
    validateSearch: (NewSubthreadRoute.options as { validateSearch?: never })
      .validateSearch,
  });
  const router = createRouter({
    routeTree: root.addChildren([copy]),
    history: createMemoryHistory({ initialEntries: ["/new-subthread"] }),
  });
  // Any helper use (or the app's router) gives the route file its app id.
  routeTreeWith(createRootRoute(), [real(NewSubthreadRoute)]);
  await router.load();
  const matched: string[] = router.state.matches.map((match) => match.routeId);
  expect(matched).toEqual(["__root__", "/new-subthread"]);
  // `Route.useSearch()` looks for this id, which the copy's router has no match for.
  expect(matched).not.toContain(NewSubthreadRoute.id);
});

test("a page mounted through the helper has the app's id and address, under bare layouts", async () => {
  const root = createRootRoute();
  const stand = createRoute({ getParentRoute: () => root, path: "/" });
  const router = createRouter({
    routeTree: routeTreeWith(root, [
      stand,
      real(NewSubthreadRoute, { take: ["validateSearch", "component"] }),
      real(AdminRoute, { component: undefined }),
      real(AdminAuditRoute),
      under(AdminRoute, { path: "/license" }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/admin/audit"] }),
  });
  // The helper gave the route files their app ids, as the app's router does.
  expect(NewSubthreadRoute.id).toBe("/_authed/_app/new-subthread");
  expect(AdminAuditRoute.id).toBe("/_authed/admin/audit");
  const byId = router.routesById as Record<string, { fullPath: string }>;
  for (const route of [
    NewSubthreadRoute,
    AdminRoute,
    AdminAuditRoute,
  ] as unknown as { id: string; fullPath: string }[])
    expect(byId[route.id]?.fullPath).toBe(route.fullPath);
  expect(Object.keys(router.routesById).sort()).toEqual(
    [
      "__root__",
      "/",
      "/_authed",
      "/_authed/_app",
      "/_authed/_app/new-subthread",
      "/_authed/admin",
      "/_authed/admin/audit",
      "/_authed/admin/license",
    ].sort(),
  );
  await router.load();
  expect(router.state.matches.map((match) => match.routeId)).toEqual([
    "__root__",
    "/_authed",
    "/_authed/admin",
    "/_authed/admin/audit",
  ]);
});
