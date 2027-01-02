import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { PageShell } from "@/components/layout/page-shell";
import { SettingsBehaviour } from "@/components/settings-frame/behaviour";
import { inSettings } from "@/components/settings-frame/places";
import { inboxTitle } from "@/lib/inbox/model";
import { windowTitle } from "@/lib/window-title";
import { settleReactWork } from "./settle-react-work";

// It draws every page Settings' frame holds, one after another: bun's 5 s default is too close.
setDefaultTimeout(15_000);

/**
 * THE WINDOW'S TITLE NEVER SAYS A NAME TWICE, on any page in Settings' frame.
 *
 * FOUND ON STAGING, JAN 2027: Settings > Organization's tab read "OrganizationOrganization · Se…".
 * The frame read the window's title off the page's heading, and a page that gives a phone's title
 * beside the wide one (`PageShell`'s `phoneTitle`) draws both in that heading, one hidden, so the
 * heading's words ran the two together. Every page with a phone's title had it: Organization,
 * Billing, Usage, Every Bot, Account access, Notifications, Switch organization.
 *
 * So here: the real frame's rule (`SettingsBehaviour`) over the real page (`PageShell`, new design),
 * at every address TanStack Router's own route table (`routeTree.gen.ts`) puts in Settings' frame,
 * with each shape of title a page gives: a title alone, a phone's title the same as it, and a
 * phone's title of its own.
 */

const TREE = join(import.meta.dir, "..", "src", "routeTree.gen.ts");

/** Every address the app has that Settings' frame draws, a parameter filled in. */
function settingsAddresses(): string[] {
  const tree = readFileSync(TREE, "utf8");
  const paths = [...tree.matchAll(/fullPath: '([^']+)'/g)].map(
    (match) => match[1] ?? "",
  );
  return [...new Set(paths)]
    .map((path) => path.replace(/\$[A-Za-z_]+/g, "x"))
    .filter((path) => inSettings(path))
    .sort();
}

const ADDRESSES = settingsAddresses();

/** The name a page at `path` might give itself: its last part, as a word ("Organization"). */
function nameFor(path: string): string {
  const last = path.split("/").filter(Boolean).at(-1) ?? "settings";
  const words = last.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
beforeEach(() => {
  document.documentElement.setAttribute("data-redesign", "");
  document.title = "OpenBot";
});
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-redesign");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

function draw(path: string, title: string, phoneTitle?: string) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, enabled: false } },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [path] }),
    routeTree: createRootRoute({
      component: () => (
        <>
          <SettingsBehaviour />
          <PageShell phoneTitle={phoneTitle} title={title}>
            <p>page</p>
          </PageShell>
        </>
      ),
    }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

function segments(title: string): string[] {
  return title.split(" · ").map((part) => part.toLowerCase());
}

test("the route table gives Settings' frame its pages", () => {
  // Organization is the page the bug was seen on; General and an Admin page share the frame.
  expect(ADDRESSES).toContain("/settings/organization");
  expect(ADDRESSES).toContain("/settings");
  expect(ADDRESSES.some((path) => path.startsWith("/admin"))).toBe(true);
});

describe("every page in Settings' frame", () => {
  for (const path of ADDRESSES) {
    test(path, async () => {
      const name = nameFor(path);
      const general = path === "/settings" || path === "/settings/";
      const expected = general
        ? "Settings · OpenBot"
        : windowTitle(name, "Settings");
      for (const phoneTitle of [undefined, name, "Settings"]) {
        document.title = "OpenBot";
        const view = draw(path, name, phoneTitle);
        await waitFor(() => expect(document.title).not.toBe("OpenBot"));
        const shown = document.title;
        expect(shown).toBe(expected);
        expect(new Set(segments(shown)).size).toBe(segments(shown).length);
        view.unmount();
      }
    });
  }
});

test("the one rule drops a name already given, in Settings and the Inbox alike", () => {
  expect(windowTitle("Settings", "Settings")).toBe("Settings · OpenBot");
  expect(windowTitle("Organization", "Settings")).toBe(
    "Organization · Settings · OpenBot",
  );
  expect(windowTitle("  ", "Settings")).toBe("Settings · OpenBot");
  expect(inboxTitle()).toBe("Inbox · OpenBot");
  expect(inboxTitle("Inbox")).toBe("Inbox · OpenBot");
  expect(inboxTitle("Weekly report")).toBe("Weekly report · Inbox · OpenBot");
});
