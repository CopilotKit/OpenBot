import { expect } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import {
  act,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import { settleReactWork } from "./settle-react-work";

/*
 * THE WALK OVER EVERY PAGE BEHIND SIGN-IN, for a bar that must be on each of them once (a failed
 * payment's, a support session's), in each design the app ships.
 *
 * The pages are the route tree's own list, so a route added tomorrow is walked without anybody adding
 * it here. On each the bar is there once, and the page opens, or says why not: an old address in the
 * screen guide (-screen-guide.json) sends the visit on, and so does a page named for the design walked
 * (SENT_ON_BY_DESIGN) or for the walk's world, each with what sends it. Any other page that lands
 * elsewhere fails by name, and so does a name for a page that has gone. The walks once only asked that
 * more than 70% of pages open; a design's pages sent to their place in the other took them under it
 * while nothing was wrong, and a page that broke could hide in the other 30%.
 */

export type Design = "today" | "new";
export const DESIGNS = [
  ["today's design", "today"],
  ["the new design", "new"],
] as const;

/** The design's desktop width: under 1120px its side panel is a sheet over the page (side-panel.tsx). */
export const DESKTOP_WIDTH = 1440;

/** The routes the screen guide calls old addresses, by the id each route file gives its route. */
function oldAddressIds(): Set<string> {
  const routes = join(import.meta.dir, "..", "src", "routes");
  const guide = JSON.parse(
    readFileSync(join(routes, "-screen-guide.json"), "utf8"),
  ) as { routes: Record<string, { oldAddress?: boolean }> };
  const ids = new Set<string>();
  for (const [file, entry] of Object.entries(guide.routes)) {
    if (entry.oldAddress !== true) continue;
    const id = /createFileRoute\(\s*["']([^"']+)["']/.exec(
      readFileSync(join(routes, file), "utf8"),
    )?.[1];
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * The routes only the new design opens, by the id each route file gives its route: each sends today's
 * design to its page for the same setting through `onlyWithRedesign` (-checks-gate.ts). Read from the
 * route files, as old addresses are from the screen guide, so a page added behind that gate tomorrow
 * is named with what sends it on without anybody adding it here.
 */
function newDesignOnlyIds(): Set<string> {
  const routes = join(import.meta.dir, "..", "src", "routes");
  const ids = new Set<string>();
  for (const file of readdirSync(routes, { recursive: true })) {
    if (typeof file !== "string" || !/\.tsx?$/.test(file)) continue;
    const source = readFileSync(join(routes, file), "utf8");
    if (!/\bonlyWithRedesign\(/.test(source)) continue;
    const id = /createFileRoute\(\s*["']([^"']+)["']/.exec(source)?.[1];
    if (id) ids.add(id);
  }
  return ids;
}

/**
 * Every page behind sign-in, as the generated route tree lists them, at an address that opens it,
 * whether the screen guide calls it an old address (one that only sends the visit on), and whether
 * only the new design opens it (`onlyWithRedesign`).
 */
export function pagesBehindSignIn(): {
  page: string;
  oldAddress: boolean;
  newDesignOnly: boolean;
}[] {
  const router = createRouter({ routeTree, context: {} as never });
  const routes = Object.values(router.routesById) as AnyRoute[];
  const old = oldAddressIds();
  const newOnly = newDesignOnlyIds();
  const leaves = routes.filter(
    (route) =>
      route.id.startsWith("/_authed/") &&
      // The catch-all for an address with no page (`_authed/_app/$.tsx`) is no page of its own.
      route.id !== "/_authed/_app/$" &&
      !routes.some((other) => other.parentRoute === route),
  );
  const byPage = new Map<
    string,
    { oldAddress: boolean; newDesignOnly: boolean }
  >();
  for (const route of leaves) {
    const page =
      route.fullPath.replace(/\$[A-Za-z]*\b/g, "x").replace(/\/$/, "") || "/";
    // An address two routes share is old, or the new design's only, only if both are.
    const before = byPage.get(page) ?? {
      oldAddress: true,
      newDesignOnly: true,
    };
    byPage.set(page, {
      oldAddress: before.oldAddress && old.has(route.id),
      newDesignOnly: before.newDesignOnly && newOnly.has(route.id),
    });
  }
  return [...byPage]
    .map(([page, kind]) => ({ page, ...kind }))
    .sort((a, b) => a.page.localeCompare(b.page));
}

export function each(pages: string[], cause: string): Record<string, string> {
  return Object.fromEntries(pages.map((page) => [page, cause]));
}

/**
 * The pages that aren't old addresses but that one design sends on, whatever the world: the pages
 * only the other design has, and today's pages the new design holds elsewhere, each with what sends
 * it. A walk adds what its own world sends on (an edition, a setting that's off, a record the fake has
 * none of). The new design's pages behind `onlyWithRedesign` aren't listed: their route files name
 * them (`newDesignOnlyIds`).
 */
export const SENT_ON_BY_DESIGN: Record<Design, Record<string, string>> = {
  today: each(
    [
      "/admin/spend",
      "/admin/spend/x",
      "/inbox",
      "/inbox/findings/x",
      "/new-subthread",
      "/settings/account-access",
      "/settings/billing",
      "/settings/billing/estimate",
      "/settings/every-bot",
      "/settings/notifications/x",
      "/settings/organization/cancel-plan",
      "/settings/organization/invite",
      "/settings/organization/invoices",
      "/settings/organization/members/x",
      "/settings/organizations",
    ],
    "new design only, sent to its place in today's",
  ),
  new: {
    ...each(
      ["/bots", "/bots/templates", "/bots/templates/x"],
      "the new design has no Bots page: Explore Bots or New Bot opens over Home (bots-address.tsx)",
    ),
    ...each(
      [
        "activity",
        "approvals",
        "apps",
        "computer",
        "connectors",
        "connectors/new",
        "instructions",
        "memory",
        "proactivity",
        "proactivity/events/new",
        "proactivity/focuses/new",
        "proactivity/learned",
        "proactivity/reports-to",
        "proactivity/schedule",
        "reach",
        "routines",
        "settings",
        "setup",
        "setup/key",
        "setup/x",
        "sharing",
        "skills",
      ].map((tab) => `/bots/x/${tab}`),
      "a Bot's page opens as that page of Bot settings, on the Bot (-bot-settings-address.ts)",
    ),
    ...each(
      [
        "activity",
        "connectors",
        "connectors/new",
        "routines",
        "sharing",
        "skills",
      ].map((tab) => `/bot-admin/x/${tab}`),
      "Bot Admin's tab opens as that page of Bot settings, on the Bot (-bot-settings-address.ts)",
    ),
    ...each(
      [
        "/routines",
        "/routines/check-ins/x",
        "/routines/goals/x",
        "/routines/new",
        "/routines/schedules/x",
        "/routines/schedules/x/edit",
      ],
      "Routines open in the side panel over Home (routines.tsx)",
    ),
    "/settings/notifications/x": "no kind of update is called x",
  },
};

/**
 * The pages that send a visit on in the world the every-page walks' fakes answer: a team
 * organization on OpenBot Cloud (Google sign-in through CopilotKit), with no token usage or
 * organization instructions, no new-design capabilities such as main chats, setup done and the terms
 * agreed, and nothing on record, so an address that names a record finds none. By design, each with
 * what sends it.
 */
const TEAM_ON_CLOUD_IN_EITHER: Record<string, string> = {
  "/admin/identity-providers":
    "OpenBot Cloud signs in with CopilotKit, so no identity provider",
  "/admin/instructions": "organization instructions are off",
  "/admin/usage": "token usage is off",
  "/settings/usage/tokens": "token usage is off",
  ...each(
    [
      "/settings/activity",
      "/settings/plugins/$",
      "/settings/vault/new",
      "/skills/new",
    ],
    "the personal edition's",
  ),
  "/admin/artifacts/turn-off/x": "no such setting",
  "/admin/computers/x/x": "no such change",
  "/admin/history-sync/x": "no such source",
  "/reconnect": "nothing to reconnect",
  "/reconnect/x": "nothing to reconnect",
  "/s/x": "no skin has this screen",
  "/start/x": "no conversation being started",
  "/onboarding": "setup is done",
  "/terms": "the terms are agreed",
};
export const TEAM_ON_CLOUD: Record<Design, Record<string, string>> = {
  today: {
    ...TEAM_ON_CLOUD_IN_EITHER,
    // The new design opens My usage without token counts (usage.tsx).
    "/settings/usage": "token usage is off",
  },
  new: {
    ...TEAM_ON_CLOUD_IN_EITHER,
    "/new-subthread":
      "main chats are off, so a conversation starts at /channel/new",
    "/settings/organization/cancel-plan":
      "no saved card pays for a plan, so there is nothing to cancel here",
    "/settings/organization/invoices":
      "no saved card pays for a plan, so there are no invoices",
  },
};

export function openApp(page = "/") {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [page] }),
    context: { queryClient },
    defaultErrorComponent: ReportedErrorComponent,
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { ...view, router };
}
export type App = ReturnType<typeof openApp>;

/** A bar the walk looks for: its name, and what it says (its state, where it has more than one). */
export type Bar = {
  name: string;
  says?: (bar: HTMLElement) => string | null;
};

const DIALOG = "[aria-modal=true], [role=dialog], [role=alertdialog]";

/**
 * What the one bar there is says, or how many there are. An address the new design opens as a dialog
 * over the screen (New Bot at /bots/templates, Bot settings at a Bot's old tabs) makes the page behind
 * it inert, the bar with it, as a modal should: there the bar is read behind the dialog, one in the
 * page and none in the dialog.
 */
export function barSays(bar: Bar): string | null {
  const dialog = document.querySelector(DIALOG);
  const found = dialog
    ? [
        ...document.querySelectorAll<HTMLElement>(
          `[role=complementary][aria-label="${bar.name}"], aside[aria-label="${bar.name}"]`,
        ),
      ].filter((shown) => !dialog.contains(shown))
    : // The page's own document: the walk's window is made after this module is read.
      within(document.body).queryAllByRole("complementary", {
        name: bar.name,
      });
  const [one] = found;
  if (found.length !== 1 || !one)
    return `${found.length} bars${dialog ? " behind a dialog" : ""}`;
  return bar.says ? bar.says(one) : "shown";
}

/**
 * Closes what a page opened over itself, as the person would with Escape, so the next page is read
 * as it opens and not through the last one's dialog: New Bot is the app's own, not the address's,
 * and stays open across pages.
 */
async function closeDialogs() {
  for (let tries = 0; tries < 3; tries += 1) {
    const open = document.querySelector(DIALOG);
    if (!open) return;
    await act(async () => {
      fireEvent.keyDown(open, { key: "Escape", code: "Escape" });
    });
    await settleReactWork();
  }
}

/**
 * Every page, in one design and one world, in an app already open: the bar says `said` once on each,
 * and each opens, or is an old address, or is named for this design or in `worldSendsOn` with what
 * sends it on.
 */
export async function walkEveryPage({
  app,
  design,
  bar,
  said,
  worldSendsOn,
}: {
  app: App;
  design: Design;
  bar: Bar;
  said: string;
  /** The pages this walk's world sends on in this design, each with why. */
  worldSendsOn: Record<string, string>;
}) {
  const named = { ...SENT_ON_BY_DESIGN[design], ...worldSendsOn };
  const pages = pagesBehindSignIn();
  const missing: string[] = [];
  const sentOn: string[] = [];
  const stuck: string[] = [];
  for (const { page, oldAddress, newDesignOnly } of pages) {
    /*
     * Each address is opened in place, as a bookmark, a link from an email or a reload opens it. A
     * push is a press inside the app, which the new design takes over for some addresses and opens
     * what they name over the screen instead (bots-address.tsx `BotsAddressesOpenHere`): that
     * navigation is stopped and never settles, and the walk waited on it for ever.
     *
     * The walk waits on what the visit says, that it is done, with no clock of its own
     * (scripts/real-clock-bounds.ts): a visit that never says so meets the wait's own limit and is
     * named, and the walk goes on.
     */
    let went = false;
    act(() => {
      void app.router
        .navigate({ to: page, replace: true } as never)
        .then(() => {
          went = true;
        });
    });
    await waitFor(() => expect(went).toBe(true), { timeout: 10_000 }).catch(
      () => stuck.push(page),
    );
    const landed = app.router.state.location.pathname;
    await waitFor(() => expect(barSays(bar)).toBe(said), {
      timeout: 5_000,
    }).catch(() => missing.push(`${page} (at ${landed}): ${barSays(bar)}`));
    await closeDialogs();
    // Opened, not sent elsewhere: every page but an old address, the new design's own in today's, and those named.
    const sentByGate = design === "today" && newDesignOnly;
    if (landed !== page && !oldAddress && !sentByGate && !(page in named))
      sentOn.push(`${page} -> ${landed}`);
  }
  expect(stuck).toEqual([]);
  expect(missing).toEqual([]);
  expect(sentOn).toEqual([]);
  // Every page named is still a page, so the lists name nothing that has gone.
  const walked = new Set(pages.map(({ page }) => page));
  expect(Object.keys(named).filter((page) => !walked.has(page))).toEqual([]);
}
