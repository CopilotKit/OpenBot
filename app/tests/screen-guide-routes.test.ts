import { describe, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

// It reads a directory tree (scripts/test-timeouts.ts): bun's 5 s default is too close.
setDefaultTimeout(15_000);

/**
 * EVERY ROUTE IS IN THE ROUTE LIST, SO A BOT CAN EXPLAIN EVERY SCREEN.
 *
 * A Bot answers "how do I..." about OpenBot from the screen guide served by the server (`how_do_i`)
 * and the docs under `docs/`. The route list, `app/src/routes/-screen-guide.json`, says for each
 * route file how the guide covers it: a screen (its guide topic), a page of one, an old address that
 * only redirects, or no screen anybody is sent to for a job, with why. The server's guide test holds
 * each listed screen to a guide entry.
 *
 * FOUND ON 13 DEC 2026. OpenBot PR 3905 added Settings, Where you're signed in, with no guide entry. It
 * merged green here: the only check that knew every route needs one ran on the server's side, after
 * the merge, and turned the server's check of OpenBot main red on every server pull request. So the
 * list is checked here, on every pull request that adds, moves or removes a route, before it merges.
 *
 * HOW OTHERS DO IT. Enumerate what the product has from its source of truth and fail CI on anything
 * the docs don't name, with a checked-in list of exceptions that each say why: x0x's API coverage test
 * fails on any route in its registry with no test (docs.rs/crate/x0x/latest/source/tests/api_coverage.rs);
 * Adobe's spacecat API service fails a route with no OpenAPI entry, against an allowlist that only
 * shrinks (github.com/adobe/spacecat-api-service/pull/2112); route manifests derived from the file
 * tree, diffed in CI, fail a page added without one. Here the source of truth is TanStack Router's
 * own route table, `app/src/routeTree.gen.ts`, which every route change regenerates, so a pull
 * request that adds a route always runs this test.
 */

const repo = join(import.meta.dir, "..", "..");
const LIST = "app/src/routes/-screen-guide.json";
const TREE = "app/src/routeTree.gen.ts";
const routesDir = join(repo, "app", "src", "routes");

/** One route's line in the list: exactly one of these. */
type Entry =
  | { screen: string | readonly string[] }
  | { partOf: string; why: string }
  | { oldAddress: true }
  | { notAScreen: string };

/** Every route file TanStack Router builds, from its generated route table, relative to `routes/`. */
function routesInTree(): string[] {
  const tree = readFileSync(join(repo, TREE), "utf8");
  return [...tree.matchAll(/from '\.\/routes\/([^']+)'/g)]
    .map((match) => match[1] ?? "")
    .map((route) =>
      existsSync(join(routesDir, `${route}.tsx`))
        ? `${route}.tsx`
        : `${route}.ts`,
    )
    .sort();
}

/** Every route file on disk, as TanStack Router reads them: `.ts` and `.tsx`, but a name starting with `-`. */
function routesOnDisk(): string[] {
  const out: string[] = [];
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.name.startsWith("-")) continue;
      const path = join(dir, entry.name);
      if (entry.isDirectory()) walk(path);
      else if (
        /\.tsx?$/.test(entry.name) &&
        !/\.(test|spec)\.tsx?$/.test(entry.name)
      )
        out.push(relative(routesDir, path).split(sep).join("/"));
    }
  };
  walk(routesDir);
  return out.sort();
}

const topic = /^[a-z][a-z0-9_]*$/;
const oneLine = (why: unknown) =>
  typeof why === "string" && why.trim() !== "" && !why.includes("\n");

/** What is wrong with one entry's shape. */
function entryProblems(route: string, entry: unknown): string[] {
  const keys = Object.keys((entry ?? {}) as object)
    .sort()
    .join(",");
  const e = entry as Record<string, unknown>;
  if (keys === "screen") {
    const topics = Array.isArray(e.screen) ? e.screen : [e.screen];
    return topics.length > 0 &&
      topics.every((each) => typeof each === "string" && topic.test(each))
      ? []
      : [`${route}: screen names its guide topic, lower snake case`];
  }
  if (keys === "partOf,why")
    return typeof e.partOf === "string" &&
      topic.test(e.partOf) &&
      oneLine(e.why)
      ? []
      : [`${route}: partOf names a guide topic, and why is one line`];
  if (keys === "oldAddress")
    return e.oldAddress === true ? [] : [`${route}: oldAddress is true`];
  if (keys === "notAScreen")
    return oneLine(e.notAScreen)
      ? []
      : [`${route}: notAScreen says why, in one line`];
  return [
    `${route}: exactly one of screen, partOf (with why), oldAddress or notAScreen`,
  ];
}

/**
 * What is wrong with the route list for these routes: a route it leaves out, a listed route that is
 * gone, a route listed twice, an entry of the wrong shape, an old address that doesn't redirect.
 */
function routeListProblems(
  routes: readonly string[],
  listText: string,
  read: (route: string) => string | null,
): string[] {
  const problems: string[] = [];
  const listed = (JSON.parse(listText) as { routes: Record<string, unknown> })
    .routes;
  // JSON.parse keeps the last of two equal keys without a word, so twice is read from the text.
  const keys = [...listText.matchAll(/^ {4}"([^"]+)":/gm)].map(
    (match) => match[1] ?? "",
  );
  for (const key of new Set(keys.filter((key, at) => keys.indexOf(key) !== at)))
    problems.push(`${key}: listed twice`);
  const present = new Set(routes);
  for (const route of routes)
    if (!(route in listed))
      problems.push(
        `${route}: not in ${LIST}. Add it: a screen with its guide topic (its guide entry lands in the server's change that moves the pin to this one), a page of a screen, an old address, or not a screen, with why.`,
      );
  for (const [route, entry] of Object.entries(listed)) {
    if (!present.has(route)) {
      problems.push(`${route}: listed in ${LIST}, but no such route`);
      continue;
    }
    problems.push(...entryProblems(route, entry));
    if (
      (entry as Partial<Extract<Entry, { oldAddress: true }>>).oldAddress ===
      true
    ) {
      if (!/\bredirect\(|<Navigate\b/.test(read(route) ?? ""))
        problems.push(`${route}: an old address only redirects`);
    }
  }
  return problems;
}

const listText = readFileSync(join(repo, LIST), "utf8");
const readRoute = (route: string) => {
  const path = join(routesDir, route);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
};

describe("every route is in the route list, so the guide covers it", () => {
  const routes = routesInTree();

  test("TanStack Router's route table and the route files are the same routes", () => {
    expect(routes.length).toBeGreaterThan(100);
    expect(routes).toEqual(routesOnDisk());
  });

  test("every route is listed once, as a screen, a page of one, an old address or not a screen", () => {
    expect(routeListProblems(routes, listText, readRoute)).toEqual([]);
  });

  /*
   * The check on the real list, with a route taken out and one put in that isn't there: what a pull
   * request like OpenBot PR 3905, or one that removes a screen, would meet.
   */
  test("catches a route left out, and a listed route that is gone", () => {
    const list = JSON.parse(listText) as { routes: Record<string, unknown> };
    const { "_authed/settings/sessions.tsx": _left, ...rest } = list.routes;
    const without = JSON.stringify({ routes: rest }, null, 2);
    const left = routeListProblems(routes, without, readRoute);
    expect(left).toHaveLength(1);
    expect(left[0]).toStartWith("_authed/settings/sessions.tsx: not in ");
    const gone = JSON.stringify(
      {
        routes: {
          ...list.routes,
          "_authed/settings/gone.tsx": { screen: "gone" },
        },
      },
      null,
      2,
    );
    expect(routeListProblems(routes, gone, readRoute)).toEqual([
      `_authed/settings/gone.tsx: listed in ${LIST}, but no such route`,
    ]);
  });

  test("catches a route listed twice, a shape it doesn't take, and an old address that stays", () => {
    const twice = listText.replace(
      /^ {4}"__root\.tsx": \{/m,
      '    "__root.tsx": { "notAScreen": "Twice." },\n    "__root.tsx": {',
    );
    expect(routeListProblems(routes, twice, readRoute)).toContain(
      "__root.tsx: listed twice",
    );
    const list = JSON.parse(listText) as { routes: Record<string, unknown> };
    const wrong = {
      routes: {
        ...list.routes,
        "__root.tsx": { screen: "Root", notAScreen: "Both." },
        "_authed/settings/sessions.tsx": { oldAddress: true },
      },
    };
    expect(
      routeListProblems(routes, JSON.stringify(wrong, null, 2), readRoute),
    ).toEqual([
      "__root.tsx: exactly one of screen, partOf (with why), oldAddress or notAScreen",
      "_authed/settings/sessions.tsx: an old address only redirects",
    ]);
  });
});
