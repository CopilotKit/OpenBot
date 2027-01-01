import { expect, setDefaultTimeout, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

/**
 * Guard: every view transition in the web app, OpenBot Desktop and the phone app starts through
 * `changeView` (app/src/lib/view-transition.ts), the one place that commits at once, waits for its
 * new view only with a short bound and never with animation frames, skips a transition whose view
 * isn't drawn, and handles every promise a transition has.
 *
 * FOUND ON STAGING, 1 JAN 2027: making a Bot threw "Transition was aborted because of timeout in DOM
 * update" into the page. Its transition's update waited with requestAnimationFrame, which never runs
 * while the update does (rendering is suppressed), so the browser timed it out, and the rejected
 * `ready` was nobody's. A transition started anywhere else could do the same, so none may be:
 * `document.startViewTransition` outside view-transition.ts, and the router's `viewTransition` and
 * `defaultViewTransition` options, which start one around a navigation whose route may still be
 * loading.
 */
const REPO = join(import.meta.dir, "..", "..");
const ROOTS = ["app/src", "desktop/src", "mobile/src"];
const SKIPPED = new Set(["node_modules", "generated", "dist", "tests"]);
const HOME = "app/src/lib/view-transition.ts";
const IS_TEST = /\.(test|spec|probe|fixture)\.tsx?$/;

function* sourceFiles(path: string): Generator<string> {
  const full = join(REPO, path);
  if (!statSync(full, { throwIfNoEntry: false })) return;
  for (const name of readdirSync(full)) {
    if (SKIPPED.has(name)) continue;
    const child = join(path, name);
    if (statSync(join(REPO, child)).isDirectory()) yield* sourceFiles(child);
    else if (/\.(ts|tsx)$/.test(name) && !IS_TEST.test(name)) yield child;
  }
}

/** The lines of one file that start a view transition some other way. */
export function otherTransitions(file: string, source: string): string[] {
  if (file === HOME) return [];
  const found: string[] = [];
  source.split("\n").forEach((text, index) => {
    if (/\bstartViewTransition\b/.test(text))
      found.push(`${file}:${index + 1} startViewTransition`);
    if (/\b(defaultViewTransition|viewTransition)\s*:/.test(text))
      found.push(`${file}:${index + 1} the router's viewTransition`);
  });
  return found;
}

test("finds a transition started outside changeView, and passes the one place", () => {
  expect(
    otherTransitions(
      "app/src/x.tsx",
      "const t = document.startViewTransition(async () => {});",
    ),
  ).toEqual(["app/src/x.tsx:1 startViewTransition"]);
  expect(
    otherTransitions(
      "app/src/router.tsx",
      "createRouter({ routeTree,\n  defaultViewTransition: true })",
    ),
  ).toEqual(["app/src/router.tsx:2 the router's viewTransition"]);
  expect(
    otherTransitions(
      "app/src/x.tsx",
      "navigate({ to: '/', viewTransition: true })",
    ),
  ).toEqual(["app/src/x.tsx:1 the router's viewTransition"]);
  expect(
    otherTransitions(
      "app/src/x.tsx",
      "changeView({ commit, drawn: () => true });",
    ),
  ).toEqual([]);
  expect(
    otherTransitions(HOME, "document.startViewTransition?.bind(document)"),
  ).toEqual([]);
});

test("every view transition starts through changeView", () => {
  const found: string[] = [];
  for (const root of ROOTS)
    for (const file of sourceFiles(root))
      found.push(
        ...otherTransitions(file, readFileSync(join(REPO, file), "utf8")),
      );
  expect(found).toEqual([]);
});

test("changeView's update never waits on an animation frame", () => {
  // Animation frames don't run while a transition's update does: a wait on one never ends.
  expect(readFileSync(join(REPO, HOME), "utf8")).not.toMatch(
    /requestAnimationFrame\s*\(/,
  );
});
