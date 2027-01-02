import { describe, expect, test } from "bun:test";
import { join } from "node:path";
import { browserBuild } from "./browser-bundle";

/**
 * The route tree a fixture loads only to give route files their app ids (./real-route-ids.ts), left out of what the
 * page is counted as loading. The app's build splits every route file's page out of the tree (the router plugin's
 * `autoCodeSplitting`, app/vite.config.ts), so the tree there costs the routes' small options; a test build doesn't
 * split it, and counted whole it is every page of the app (22.9 MB), whatever page the fixture draws.
 */
const routeIdsOnly: Bun.BunPlugin = {
  name: "route-ids-only",
  setup(build) {
    build.onResolve({ filter: /routeTree\.gen$/ }, (args) =>
      args.importer.endsWith("real-route-ids.ts")
        ? { path: "route-tree", namespace: "route-ids-only" }
        : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: "route-ids-only" }, () => ({
      contents: "export {};",
      loader: "js",
    }));
  },
};

/**
 * WHAT A SETTINGS PAGE AND THE CHAT PAGE LOAD AT ONCE STAYS NEAR WHAT THEY LOADED BEFORE.
 *
 * FOUND IN 1.5 (1 January 2027): Admin → AI providers loaded 14.0 MB with its entry point, where
 * main loaded 2.9, and admin-providers-connection.test.tsx, which opens about twenty of them at
 * once, timed out on every test. No single change was big: parts drawn on every page imported what
 * only one screen draws, all statically. The palette imported the new design's search menu, which
 * imports opening a Bot's main chat and with it every chat card (Recharts among them); the rails
 * toggle in every page's head imported every skin to ask whether one draws a top bar; Settings' and
 * Admin's routes imported the new design's whole frame for today's design too. The same tangle was in
 * the app's own build. The one ceiling every browser test shares (`ENTRY_CEILING_BYTES`, 24 MB) is
 * set for the heaviest page, so a Settings page five times its size passed it. The main chat had the
 * same tangle: every side panel's opener imported its view, and every conversation imported all
 * eighty settings cards, with the pages behind their buttons, about 2.7 MB it draws only on a press.
 *
 * So each page here has a budget of its own, built as every browser test builds (`browserBuild`,
 * split as the app's build is), over what it loads with its entry point: the entry and the chunks it
 * imports statically. Over it, the build fails naming what is biggest in it. Bring what only some
 * screens draw in with `import()` (a route's frame through `lazyRouteComponent`, warmed in its
 * loader), or raise the budget here with the reason. A performance budget per page, checked on every
 * change, as size-limit and web.dev's performance budgets keep one per entry
 * (https://github.com/ai/size-limit, https://web.dev/articles/incorporate-performance-budgets-into-your-build-tools).
 */
const PAGES: { fixture: string; budget: number; why: string }[] = [
  {
    // main loaded 2.94 MB (1 January 2027), untangled 1.5 3.75 MB: the rest of 1.5's growth is spread
    // thin (setup, client versions, Bot finishes, toasts), no one part. About 20% above that.
    fixture: "admin-providers-connection.fixture.tsx",
    budget: 4_500_000,
    why: "Admin and Settings in today's frame",
  },
  {
    // main's conversation page loaded 13.2 MB (conversation-switch.fixture.tsx), 1.5's Home and main
    // chat in the new design's frame 16.4 MB, 13.7 MB once the side panels' views and the settings
    // cards loaded where they are drawn (side-panel/lazy-view.ts, settings-tools/lazy-cards.tsx).
    // About 6% above that.
    fixture: "home-main-chat.fixture.tsx",
    budget: 14_500_000,
    why: "Home and a Bot's main chat in the new design's frame",
  },
];

describe("what a page loads with its entry point", () => {
  test.each(PAGES)(
    "$fixture ($why) stays under its budget",
    async ({ fixture, budget }) => {
      const built = await browserBuild(
        {
          entrypoints: [join(import.meta.dir, fixture)],
          target: "browser",
          define: { "process.env.NODE_ENV": JSON.stringify("production") },
          plugins: [routeIdsOnly],
        },
        budget,
      );
      if (!built.success) throw new AggregateError(built.logs, "bundle failed");
      expect(built.success).toBe(true);
    },
    120_000,
  );
});
