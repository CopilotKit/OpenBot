import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useParams,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";
import { setupServer } from "msw/node";
import { ActionPermissionsSection } from "@/components/manage/action-permissions-section";
import { PluginPage } from "@/components/manage/plugin-page";
import { Toaster, toast } from "@/components/ui/toast";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { connectorPageAnswer } from "./connector-read-only-page";
import { settleReactWork } from "./settle-react-work";
import {
  googleCalendar,
  type ToolPermissionsServer,
} from "./tool-permissions-api";

/**
 * A switch per kind of action on a connector's page ("a person can toggle all actions by group on or
 * off"): Off blocks every action of the kind, On puts every one back to its default, each through one
 * review and one save with the review's token. On Admin's page for everyone's Bots, on a member's own
 * page for their Bots, where what an admin holds can't be switched.
 *
 * The server is MSW answering review and apply at both scopes as the contract says
 * (tool-permissions-api.ts checks every body and answer against the generated schema). Google
 * Calendar is the reported one, its changes sorted into kinds as the server sorts them: three
 * deletes (two already blocked for everybody), two shares, and 23 other changes.
 */

let state: ToolPermissionsServer;
let role: "admin" | "member" = "admin";

const server = setupServer();

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  state = googleCalendar();
  for (const tool of state.app.tools ?? []) {
    const at = Number(tool.name.slice(-2));
    if (tool.name.includes("CHANGE"))
      tool.group = at <= 3 ? "deleting" : at <= 5 ? "sharing" : "other_change";
    else tool.group = "read";
  }
  role = "admin";
  server.use(
    http.all("*", ({ request }) => connectorPageAnswer(state, request, role)),
  );
});
afterEach(() => {
  toast.close();
  cleanup();
  server.resetHandlers();
  queryClient.clear();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

const APP = "googlecalendar";

function capabilities() {
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
}

/** The connector's admin page at its address, in the app's own cache. */
function drawAdmin() {
  capabilities();
  const root = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <Toaster />
      </>
    ),
  });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/admin/plugins/$key",
    component: function Page() {
      const { key } = useParams({ strict: false }) as { key: string };
      return <PluginPage pluginKey={key} />;
    },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [`/admin/plugins/${APP}`] }),
    routeTree: root.addChildren([page]),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <BotListScopeProvider scope="caller">
        <RouterProvider router={router as never} />
      </BotListScopeProvider>
    </QueryClientProvider>,
  );
}

/** The section as the member's own connector page draws it, for their Bots. */
function drawMine() {
  capabilities();
  const root = createRootRoute({
    component: () => <ActionPermissionsSection appId={APP} scope="mine" />,
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: root,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const reviews = () => state.sent.filter((one) => one.op === "review");
const applies = () => state.sent.filter((one) => one.op === "apply");
const checked = (element: HTMLElement) => element.getAttribute("aria-checked");
const disabled = (element: HTMLElement) =>
  element.getAttribute("aria-disabled") === "true" ||
  element.hasAttribute("data-disabled");

describe("a kind of action switched for everyone's Bots, on Admin's connector page", () => {
  test("Off blocks every delete in one save, On puts each back to Members choose, and only kinds it has are listed", async () => {
    const view = drawAdmin();
    const user = userEvent.setup({ document });

    const deleting = await view.findByRole("switch", {
      name: "Deleting for everyone's Bots",
    });
    // Two of three blocked already: still on, and the row says some are blocked.
    expect(checked(deleting)).toBe("true");
    expect(
      deleting
        .closest("[data-action-group]")
        ?.getAttribute("data-action-group"),
    ).toBe("deleting");
    for (const name of ["Reads", "Sharing", "Other changes"])
      expect(
        view.getByRole("switch", { name: `${name} for everyone's Bots` }),
      ).toBeTruthy();
    // No payments in Calendar: no switch for them.
    expect(
      view.queryByRole("switch", { name: "Payments for everyone's Bots" }),
    ).toBeNull();

    await user.click(deleting);
    await waitFor(() => expect(applies().length).toBe(1));
    // Reviewed, then saved with that review's token: only the one delete not blocked yet.
    expect(reviews().map((one) => one.body)).toEqual([
      { changes: [{ toolName: "GOOGLECALENDAR_CHANGE_03", level: "blocked" }] },
    ]);
    const body = applies()[0]?.body as { reviewToken?: string } | undefined;
    expect(String(body?.reviewToken).startsWith("review:")).toBe(true);
    expect(state.levels.GOOGLECALENDAR_CHANGE_03).toBe("blocked");
    await waitFor(() => expect(checked(deleting)).toBe("false"));
    const said = view.getByRole("status", { name: "" });
    expect(said.getAttribute("aria-live")).toBe("polite");
    await waitFor(() => expect(said.textContent).not.toBe(""));

    // On again: every delete back to Members choose, the two set before included.
    await user.click(deleting);
    await waitFor(() => expect(applies().length).toBe(2));
    expect(reviews()[1]?.body).toEqual({
      changes: ["01", "02", "03"].map((at) => ({
        toolName: `GOOGLECALENDAR_CHANGE_${at}`,
        level: "members_choose",
      })),
    });
    await waitFor(() => expect(checked(deleting)).toBe("true"));
    // Nothing else moved.
    expect(state.levels.GOOGLECALENDAR_CHANGE_04).toBeUndefined();
    expect(state.app.organizationReadOnly).toBe(false);
  });

  test("when the connector changed between review and save, it reviews again once and saves that", async () => {
    const view = drawAdmin();
    const user = userEvent.setup({ document });
    const sharing = await view.findByRole("switch", {
      name: "Sharing for everyone's Bots",
    });
    // Another admin sets an unrelated action after this review was worked out.
    state.afterReview = () => {
      state.levels.GOOGLECALENDAR_CHANGE_20 = "always_ask";
    };
    await user.click(sharing);
    await waitFor(() => expect(checked(sharing)).toBe("false"));
    expect(reviews().length).toBe(2);
    expect(applies().length).toBe(2);
    expect(state.operations).toBe(1);
    expect(state.levels.GOOGLECALENDAR_CHANGE_04).toBe("blocked");
    expect(state.levels.GOOGLECALENDAR_CHANGE_05).toBe("blocked");
    expect(view.queryByRole("alert")).toBeNull();
  });

  test("while the connector is read-only, the kinds of change can't be switched and Reads still can", async () => {
    state.app.organizationReadOnly = true;
    const view = drawAdmin();
    const deleting = await view.findByRole("switch", {
      name: "Deleting for everyone's Bots",
    });
    expect(checked(deleting)).toBe("false");
    expect(disabled(deleting)).toBe(true);
    const reads = view.getByRole("switch", {
      name: "Reads for everyone's Bots",
    });
    expect(checked(reads)).toBe("true");
    expect(disabled(reads)).toBe(false);
  });
});

describe("a kind of action switched for a member's own Bots", () => {
  test("Off blocks the shares for their Bots, On puts them back to Needs approval, and what the admin holds stays", async () => {
    role = "member";
    const view = drawMine();
    const user = userEvent.setup({ document });

    // Two of the three deletes are blocked by the admin: only the third is theirs to switch.
    const deleting = await view.findByRole("switch", {
      name: "Deleting for my Bots",
    });
    expect(checked(deleting)).toBe("true");
    expect(disabled(deleting)).toBe(false);

    const sharing = view.getByRole("switch", { name: "Sharing for my Bots" });
    await user.click(sharing);
    await waitFor(() => expect(checked(sharing)).toBe("false"));
    expect(applies().every((one) => one.scope === "mine")).toBe(true);
    expect(state.mine).toEqual({
      GOOGLECALENDAR_CHANGE_04: "blocked",
      GOOGLECALENDAR_CHANGE_05: "blocked",
    });
    // Nothing set for everybody.
    expect(state.levels.GOOGLECALENDAR_CHANGE_04).toBeUndefined();

    await user.click(deleting);
    await waitFor(() => expect(checked(deleting)).toBe("false"));
    // The admin's two were never sent: the server refuses a change to an action it holds.
    expect(reviews().at(-1)?.body).toEqual({
      changes: [{ toolName: "GOOGLECALENDAR_CHANGE_03", level: "blocked" }],
    });

    await user.click(sharing);
    await waitFor(() => expect(checked(sharing)).toBe("true"));
    expect(state.mine).toEqual({ GOOGLECALENDAR_CHANGE_03: "blocked" });
  });

  test("a kind the admin holds whole, by a block or by Read only, can't be switched", async () => {
    role = "member";
    state.levels.GOOGLECALENDAR_CHANGE_03 = "blocked";
    state.app.organizationReadOnly = true;
    const view = drawMine();
    for (const name of ["Deleting", "Sharing", "Other changes"]) {
      const kind = await view.findByRole("switch", {
        name: `${name} for my Bots`,
      });
      expect(checked(kind)).toBe("false");
      expect(disabled(kind)).toBe(true);
    }
    const reads = view.getByRole("switch", { name: "Reads for my Bots" });
    expect(disabled(reads)).toBe(false);
  });
});

/*
 * ON A SERVER THAT KEEPS KINDS TURNED OFF (organizationBlockedGroups), the admin's switch is the
 * kind's own setting: Off is saved for the kind, so it covers deletes the connector adds later too,
 * and each action's own level is left as it was set.
 */
describe("a kind of action turned off for everybody, as its own setting", () => {
  test("Off saves the kind, not each action, the row says it covers later actions, and On turns it back on", async () => {
    state.app.organizationBlockedGroups = [];
    const view = drawAdmin();
    const user = userEvent.setup({ document });
    const deleting = await view.findByRole("switch", {
      name: "Deleting for everyone's Bots",
    });
    expect(checked(deleting)).toBe("true");
    const row = deleting.closest("[data-action-group]") as HTMLElement;
    expect(row.textContent).toContain("Covers actions added later");

    await user.click(deleting);
    await waitFor(() => expect(applies().length).toBe(1));
    expect(reviews().map((one) => one.body)).toEqual([
      { groups: [{ group: "deleting", blocked: true }] },
    ]);
    expect(state.app.organizationBlockedGroups).toEqual(["deleting"]);
    // Each delete's own level is kept: the two blocked one by one, the third untouched.
    expect(state.levels.GOOGLECALENDAR_CHANGE_03).toBeUndefined();
    await waitFor(() => expect(checked(deleting)).toBe("false"));
    // Each delete below says why it is blocked.
    await waitFor(() =>
      expect(
        view.container.querySelectorAll('[data-blocked-by-group="deleting"]')
          .length,
      ).toBe(3),
    );

    // Survives a fresh read of the page, as after a reload.
    view.unmount();
    queryClient.clear();
    const again = drawAdmin();
    const kept = await again.findByRole("switch", {
      name: "Deleting for everyone's Bots",
    });
    await waitFor(() => expect(checked(kept)).toBe("false"));

    await user.click(kept);
    await waitFor(() => expect(applies().length).toBe(2));
    expect(reviews()[1]?.body).toEqual({
      groups: [{ group: "deleting", blocked: false }],
    });
    expect(state.app.organizationBlockedGroups).toEqual([]);
    await waitFor(() => expect(checked(kept)).toBe("true"));
    expect(state.levels.GOOGLECALENDAR_CHANGE_01).toBe("blocked");
  });

  test("on a member's own page, a kind the admin turned off is off and can't be turned back on", async () => {
    role = "member";
    state.app.organizationBlockedGroups = ["sharing"];
    const view = drawMine();
    const sharing = await view.findByRole("switch", {
      name: "Sharing for my Bots",
    });
    expect(checked(sharing)).toBe("false");
    expect(disabled(sharing)).toBe(true);
    const deleting = view.getByRole("switch", { name: "Deleting for my Bots" });
    expect(disabled(deleting)).toBe(false);
  });
});
