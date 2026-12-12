import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { SettingsPageRows } from "@/components/settings/settings-pages";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { forgetNativeShellForTests } from "@/lib/native-shell/shell";
import { settleReactWork } from "./settle-react-work";

/**
 * Settings' General page in the phone app's shell lists the way to Admin, for an admin.
 *
 * In a browser an admin reaches Admin from Settings through the Personal and Admin switch at the
 * top of Settings' sidebar, and since 2026-12-09 the account menu lists Settings alone. The shell
 * has no sidebar, so no switch: on that day's main an admin in the phone app was left with no way
 * to Admin but typing its address. The shell's General page already listed Settings' other pages
 * in the sidebar's place, so Admin is its last row.
 */

type ShellWindow = { __OPENBOT_NATIVE_SHELL__?: unknown };

function inShell(on: boolean) {
  const page = window as ShellWindow;
  if (on)
    page.__OPENBOT_NATIVE_SHELL__ = {
      platform: "ios",
      version: "0.1",
      bridge: 1,
    };
  else delete page.__OPENBOT_NATIVE_SHELL__;
  forgetNativeShellForTests();
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/settings" });
});

afterEach(() => {
  cleanup();
  inShell(false);
});

afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The rows as `role` sees them, with nothing asked of a server. */
function rowsFor(role: "admin" | "owner" | "member") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false, staleTime: Infinity } },
  });
  client.setQueryData(authKeys.currentUser(), {
    id: "u1",
    email: "ada@example.com",
    name: "Ada",
    role,
  });
  client.setQueryData(deploymentKeys.capabilities(), {
    edition: "team",
    hostedSignIn: false,
  });
  // Every other question the rows ask goes unanswered: the list is drawn from the two above.
  const calls = globalThis.fetch;
  globalThis.fetch = (async () =>
    new Response("{}", { status: 404 })) as unknown as typeof fetch;
  const router = createRouter({
    routeTree: createRootRoute({ component: () => <SettingsPageRows /> }),
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return {
    view,
    restore: () => {
      globalThis.fetch = calls;
    },
  };
}

describe("Settings' rows in the phone app's shell", () => {
  for (const role of ["admin", "owner"] as const)
    test(`an ${role} has a row to Admin, after Settings' own pages`, async () => {
      inShell(true);
      const { view, restore } = rowsFor(role);
      try {
        const admin = await view.findByRole("link", { name: "Admin" });
        expect(admin.getAttribute("href")).toBe("/admin");
        const links = [...view.container.querySelectorAll("a")];
        // Settings' own pages are there too, and Admin comes after every one of them.
        expect(links.length).toBeGreaterThan(1);
        expect(links.indexOf(admin as HTMLAnchorElement)).toBe(
          links.length - 1,
        );
        expect(
          links.some((link) => link.getAttribute("href") === "/settings"),
        ).toBe(false);
      } finally {
        restore();
      }
    });

  test("a member has Settings' own pages and no row to Admin", async () => {
    inShell(true);
    const { view, restore } = rowsFor("member");
    try {
      await waitFor(() => {
        expect(view.container.querySelectorAll("a").length).toBeGreaterThan(0);
      });
      expect(view.queryByRole("link", { name: "Admin" })).toBeNull();
      expect(view.container.querySelector('a[href^="/admin"]')).toBeNull();
    } finally {
      restore();
    }
  });

  test("in a browser nothing is drawn: the sidebar lists these, and holds the switch", async () => {
    inShell(false);
    const { view, restore } = rowsFor("admin");
    try {
      await settleReactWork();
      expect(view.container.querySelectorAll("a")).toHaveLength(0);
    } finally {
      restore();
    }
  });
});
