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
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { ApprovalSettings } from "@/components/approvals/settings";
import { AppToolRows } from "@/components/manage/app-tool-rows";
import { PluginPage } from "@/components/manage/plugin-page";
import { BotListScopeProvider } from "@/lib/agents/list-scope";
import { deploymentKeys } from "@/lib/deployment/queries";
import { toolName } from "@/lib/plugins/tool-words";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  approvalInboxResponse,
  approvalWriteResponse,
  TEAM_TOOL_PERMISSIONS_PATH,
  type TestInbox,
  TOOL_PERMISSIONS_PATH,
} from "./approvals-api";
import { answerAppsApi, type TodayServer } from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessRequestsResponse,
} from "./bot-grants-api";
import { answerBotsList, sentRequest } from "./bots-api";
import { connectionPage, MY_CONNECTIONS_PATH } from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Auto approval mode and per-action tool permissions, through the screens a person uses: the
 * Approval mode row in Settings → Approvals, and the level each action of an app has in its Tools
 * list. Every answer comes from the API's own contract (approvals-api.ts checks each one against the
 * generated schema), so a fake that drifts from what the server sends fails here.
 *
 * As the leaders do it (read 14 Dec 2026): Claude Cowork's Auto and Manual, Claude Code's auto mode
 * that an admin can turn off, and Cowork's per-tool Always allow, Needs approval, Always ask and
 * Blocked on each tool's row.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const APP = "acme-crm";
const TOOLS = ["crm_send_digest", "crm_list_deals", "crm_delete_deal"].map(
  (name) => ({
    name,
    ref: `${APP}/${name}`,
    description:
      name === "crm_delete_deal"
        ? // Wrapped at a fixed width, as vendors often send it, with a second paragraph.
          "Deletes a deal. Its notes and its history go\nwith it, for everybody on the account.\n\nIt can't be undone."
        : `Does ${name}.`,
    serverId: APP,
    inputSchema: {},
    effect: name.includes("list") ? "read" : "write",
    // The connector warns that this one deletes something (an MCP tool's destructiveHint).
    destructive: name.includes("delete"),
    grantedTo: [],
  }),
);
const crm = {
  id: APP,
  title: "Acme CRM",
  vendor: "Acme",
  url: "https://crm.example/mcp",
  summary: "Accounts and deals.",
  docsUrl: "",
  provenance: "custom",
  hasCredential: true,
  toolsRefreshedAt: null,
  lastError: null,
  addedBy: "me",
  dynamicClient: false,
  authScheme: null,
  tools: TOOLS,
  withdrawn: [],
  accountMode: null,
  sharedVendorConnected: false,
  ownerGrants: "any",
  ownerGrantsChosen: null,
} as TodayServer;

const originalFetch = global.fetch;
let inbox: TestInbox;
let sent: ReturnType<typeof sentRequest>[];

beforeEach(() => {
  sent = [];
  global.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = sentRequest(input, init);
      sent.push(request);
      const path = request.path.split("?")[0] ?? "";
      const written = approvalWriteResponse(input, init, inbox);
      if (written) {
        // The server keeps what it was told: the next read answers with it.
        if (written.ok && path.endsWith("/approval-preferences")) {
          const body = JSON.parse(String(init?.body ?? "{}"));
          if ("mode" in body)
            inbox = {
              ...inbox,
              preferences: { ...inbox.preferences, mode: body.mode },
            };
        }
        if (written.ok && path.startsWith(`${TOOL_PERMISSIONS_PATH}/`)) {
          const answer = (await written.clone().json()) as {
            toolRef: string;
            level: string;
          };
          inbox = {
            ...inbox,
            toolPermissions: [
              ...(inbox.toolPermissions ?? []).filter(
                (one) => one.toolRef !== answer.toolRef,
              ),
              ...(answer.level === "needs_approval" ? [] : [answer]),
            ],
          };
        }
        if (written.ok && path.startsWith(`${TEAM_TOOL_PERMISSIONS_PATH}/`)) {
          const answer = (await written.clone().json()) as {
            toolRef: string;
            level: string;
          };
          inbox = {
            ...inbox,
            teamToolPermissions: [
              ...(inbox.teamToolPermissions ?? []).filter(
                (one) => one.toolRef !== answer.toolRef,
              ),
              ...(answer.level === "members_choose" ? [] : [answer]),
            ],
          };
        }
        return written;
      }
      if (request.method !== "GET") return new Response(null, { status: 204 });
      const read = approvalInboxResponse(input, inbox);
      if (read) return read;
      if (path === ME_PATH)
        return meResponse({
          user: {
            id: "user_me",
            name: "Dana Whitfield",
            email: "dana@example.com",
            role: "member",
          },
        });
      if (path === MY_CONNECTIONS_PATH) return connectionPage([]);
      if (path === APP_ACCESS_REQUESTS_PATH)
        return appAccessRequestsResponse([]);
      return (
        answerBotsList(input, init, { visible: [], hidden: [] }) ??
        answerAppsApi(input, init, {
          catalogue: [],
          servers: [crm],
          botsMayCallBack: true,
          redirectUri: null,
          composioConfigured: true,
          provider: "composio",
          authorizesPerAction: false,
        }) ??
        Response.json({ detail: "Not here." }, { status: 404 })
      );
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
});
afterEach(() => {
  global.fetch = originalFetch;
});

/** The app's own query client: its writes update the screen through that one cache. */
function draw(screen: () => ReactNode) {
  const client = queryClient;
  client.clear();
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: screen }),
  });
  return render(
    <QueryClientProvider client={client}>
      <BotListScopeProvider scope="caller">
        <RouterProvider router={router as never} />
      </BotListScopeProvider>
    </QueryClientProvider>,
  );
}

const writes = (suffix: string) =>
  sent.filter(
    (request) => request.method !== "GET" && request.path.endsWith(suffix),
  );

describe("Approval mode in Settings → Approvals", () => {
  test("a person following the default picks Auto, then goes back to the default", async () => {
    inbox = { preferences: { mode: null }, team: { defaultMode: "manual" } };
    const view = draw(() => <ApprovalSettings />);
    const user = userEvent.setup({ document });
    const mode = await view.findByRole("combobox", { name: "Approval mode" });
    expect(mode.textContent).toContain("Default (Manual)");
    expect(mode.hasAttribute("disabled")).toBe(false);

    await user.click(mode);
    await user.click(await view.findByRole("option", { name: "Auto" }));
    await waitFor(() =>
      expect(
        writes("/people/me/approval-preferences").map((one) => one.body),
      ).toEqual([{ mode: "auto" }]),
    );
    await waitFor(() =>
      expect(
        view.getByRole("combobox", { name: "Approval mode" }).textContent,
      ).toContain("Auto"),
    );

    // Back to following the organization: null, not "manual", so a later default reaches them.
    await user.click(view.getByRole("combobox", { name: "Approval mode" }));
    await user.click(
      await view.findByRole("option", { name: "Default (Manual)" }),
    );
    await waitFor(() =>
      expect(
        writes("/people/me/approval-preferences").map((one) => one.body),
      ).toEqual([{ mode: "auto" }, { mode: null }]),
    );
  });

  test("on a server whose own default is Auto (one person or a team), a person who never chose follows Auto", async () => {
    inbox = {
      preferences: { mode: null },
      team: { defaultMode: "auto", defaultModeSet: false },
    };
    const view = draw(() => <ApprovalSettings />);
    const mode = await view.findByRole("combobox", { name: "Approval mode" });
    expect(mode.textContent).toContain("Default (Auto)");
    expect(mode.hasAttribute("disabled")).toBe(false);
  });

  test("where an admin turned Auto off, the row stays but can't be changed", async () => {
    inbox = {
      preferences: { mode: "auto" },
      team: { defaultMode: "auto", autoModeAvailable: false },
    };
    const view = draw(() => <ApprovalSettings />);
    const mode = await view.findByRole("combobox", { name: "Approval mode" });
    expect(mode.hasAttribute("disabled")).toBe(true);
    // What applies, not what they once chose: their Bots ask.
    expect(mode.textContent).toContain("Manual");
  });

  test("a server from before approval modes offers no choice of mode", async () => {
    inbox = { preferences: {} };
    const view = draw(() => <ApprovalSettings />);
    await view.findByRole("combobox", { name: "Ask before" });
    expect(view.queryByRole("combobox", { name: "Approval mode" })).toBeNull();
  });
});

/*
 * The new design draws Approval mode as one row per choice, the chosen one pressed (its Settings
 * page, scene approvals). Same saving, same rule: Default sends null so a later default reaches them.
 */
describe("Approval mode in the new design", () => {
  beforeEach(() => document.documentElement.setAttribute("data-redesign", ""));
  afterEach(() => document.documentElement.removeAttribute("data-redesign"));

  const pressed = (view: ReturnType<typeof draw>) =>
    within(view.getByRole("group", { name: "Approval mode" }))
      .getAllByRole("button")
      .filter((row) => row.getAttribute("aria-pressed") === "true")
      .map((row) => row.textContent);

  test("a person following the default picks Auto, then goes back to the default", async () => {
    inbox = { preferences: { mode: null }, team: { defaultMode: "manual" } };
    const view = draw(() => <ApprovalSettings />);
    const user = userEvent.setup({ document });
    const group = await view.findByRole("group", { name: "Approval mode" });
    expect(within(group).getAllByRole("button")).toHaveLength(3);
    await waitFor(() =>
      expect(pressed(view)).toEqual([expect.stringContaining("Default")]),
    );
    expect(pressed(view)[0]).toContain("· Manual");
    // The old picker is gone, so the choice is on one control only.
    expect(view.queryByRole("combobox", { name: "Approval mode" })).toBeNull();

    await user.click(within(group).getByRole("button", { name: /^Auto/ }));
    await waitFor(() =>
      expect(
        writes("/people/me/approval-preferences").map((one) => one.body),
      ).toEqual([{ mode: "auto" }]),
    );
    await waitFor(() =>
      expect(pressed(view)).toEqual([expect.stringContaining("Auto")]),
    );

    await user.click(within(group).getByRole("button", { name: /^Default/ }));
    await waitFor(() =>
      expect(
        writes("/people/me/approval-preferences").map((one) => one.body),
      ).toEqual([{ mode: "auto" }, { mode: null }]),
    );
  });

  test("where an admin turned Auto off, one Manual row says so and can't be pressed", async () => {
    inbox = {
      preferences: { mode: "auto" },
      team: { defaultMode: "auto", autoModeAvailable: false },
    };
    const view = draw(() => <ApprovalSettings />);
    const group = await view.findByRole("group", { name: "Approval mode" });
    const rows = within(group).getAllByRole("button");
    expect(rows).toHaveLength(1);
    expect(rows[0]?.textContent).toContain("Your admin turned off Auto.");
    expect(rows[0]?.getAttribute("aria-pressed")).toBe("true");
    expect(rows[0]?.hasAttribute("disabled")).toBe(true);
  });
});

describe("each action's level in an app's Tools", () => {
  const send = toolName(APP, "crm_send_digest");
  const list = toolName(APP, "crm_list_deals");
  const remove = toolName(APP, "crm_delete_deal");

  /*
   * OB-DESIGN-8, found in dogfooding (20 Dec 2026): one line per action, and "changes things" for
   * adding an emoji and for deleting a project alike, so a person couldn't tell what they were
   * turning on or how it would affect them. Each row says which of the three kinds it is, and its
   * info button opens the connector's whole description, the kind, and what the setting means.
   */
  test("each action says whether it reads, changes or deletes things, and its info button explains it", async () => {
    inbox = {
      preferences: { mode: null },
      toolPermissions: [
        { toolRef: `${APP}/crm_delete_deal`, level: "always_ask" },
      ],
    };
    const view = draw(() => (
      <AppToolRows
        appId={APP}
        appName="Acme CRM"
        levelsFor="me"
        listed={[]}
        personal={false}
      />
    ));
    const user = userEvent.setup({ document });
    await view.findByRole("combobox", { name: `${remove}: permission` });
    const row = (name: string) =>
      view.getByText(name).closest("[data-slot=item]") as HTMLElement;
    expect(within(row(list)).getByText("reads")).toBeTruthy();
    expect(within(row(send)).getByText("changes things")).toBeTruthy();
    expect(within(row(remove)).getByText("deletes things")).toBeTruthy();

    const about = view.getByRole("button", { name: `About ${remove}` });
    await user.click(about);
    const dialog = await view.findByRole("dialog", { name: remove });
    expect(about.getAttribute("aria-expanded")).toBe("true");
    // The whole description, not only the first sentence the row shows, its wrapped lines joined
    // and its paragraphs kept.
    const said = within(dialog)
      .getAllByText(/./, { selector: "p" })
      .map((paragraph) => paragraph.textContent);
    expect(said).toContain(
      "Deletes a deal. Its notes and its history go with it, for everybody on the account.",
    );
    expect(said).toContain("It can't be undone.");
    expect(dialog.textContent).toContain("deletes things");
    expect(dialog.textContent).toContain(
      "Acme CRM says this can delete or destroy things.",
    );
    // What the setting the row shows means: the person's own Always ask.
    expect(dialog.textContent).toContain(
      "Always ask: Your Bots ask you every time.",
    );
    // It explains and changes nothing.
    expect(sent.filter((request) => request.method !== "GET")).toEqual([]);

    await user.keyboard("{Escape}");
    await waitFor(() =>
      expect(view.queryByRole("dialog", { name: remove })).toBeNull(),
    );
    expect(document.activeElement).toBe(about);
  });

  test("a member reads and sets their own level; an action an admin set for everybody is the admin's, locked", async () => {
    inbox = {
      preferences: { mode: null },
      toolPermissions: [
        // Their own Always allow, kept underneath, while the admin's Blocked holds.
        { toolRef: `${APP}/crm_send_digest`, level: "always_allow" },
      ],
      teamToolPermissions: [
        { toolRef: `${APP}/crm_send_digest`, level: "blocked" },
      ],
    };
    // The list a member's own page for the app draws.
    const view = draw(() => (
      <AppToolRows
        appId={APP}
        appName="CRM"
        levelsFor="me"
        listed={[]}
        personal={false}
      />
    ));
    const user = userEvent.setup({ document });
    const sendLevel = await view.findByRole("combobox", {
      name: `${send}: permission`,
    });
    await waitFor(() => expect(sendLevel.textContent).toContain("Blocked"));
    expect(sendLevel.hasAttribute("disabled")).toBe(true);
    expect(view.getByText("Set by your admin")).toBeTruthy();
    const listLevel = view.getByRole("combobox", {
      name: `${list}: permission`,
    });
    expect(listLevel.textContent).toContain("Needs approval");
    expect(listLevel.hasAttribute("disabled")).toBe(false);
    // A member's list opens no admin page.
    expect(view.queryByRole("link", { name: list })).toBeNull();

    await user.click(listLevel);
    await user.click(await view.findByRole("option", { name: "Always ask" }));
    await waitFor(() =>
      expect(
        writes(`/people/me/tool-permissions/${APP}/crm_list_deals`).map(
          (one) => ({ method: one.method, body: one.body }),
        ),
      ).toEqual([{ method: "PUT", body: { level: "always_ask" } }]),
    );
    await waitFor(() =>
      expect(
        view.getByRole("combobox", { name: `${list}: permission` }).textContent,
      ).toContain("Always ask"),
    );
    // Nothing written for everybody from a member's list.
    expect(
      sent.filter(
        (request) =>
          request.method !== "GET" &&
          request.path.startsWith(TEAM_TOOL_PERMISSIONS_PATH),
      ),
    ).toEqual([]);
  });

  test("an admin's Tools list sets each action for everybody, and the row still opens its page", async () => {
    inbox = {
      preferences: { mode: null },
      teamToolPermissions: [
        { toolRef: `${APP}/crm_send_digest`, level: "always_ask" },
      ],
    };
    const view = draw(() => <PluginPage pluginKey={APP} />);
    const user = userEvent.setup({ document });
    const sendLevel = await view.findByRole("combobox", {
      name: `${send}: permission for everybody`,
    });
    expect(sendLevel.textContent).toContain("Always ask");
    const listLevel = view.getByRole("combobox", {
      name: `${list}: permission for everybody`,
    });
    expect(listLevel.textContent).toContain("Members choose");

    await user.click(listLevel);
    await user.click(await view.findByRole("option", { name: "Blocked" }));
    await waitFor(() =>
      expect(
        writes(
          `/organizations/default/tool-permissions/${APP}/crm_list_deals`,
        ).map((one) => ({ method: one.method, body: one.body })),
      ).toEqual([{ method: "PUT", body: { level: "blocked" } }]),
    );
    await waitFor(() =>
      expect(
        view.getByRole("combobox", {
          name: `${list}: permission for everybody`,
        }).textContent,
      ).toContain("Blocked"),
    );
    // The other action is untouched, nobody's own level is written, and every row still opens the
    // action's own page.
    expect(writes(`/tool-permissions/${APP}/crm_send_digest`)).toEqual([]);
    expect(
      sent.some(
        (request) =>
          request.method !== "GET" &&
          request.path.startsWith(TOOL_PERMISSIONS_PATH),
      ),
    ).toBe(false);
    const link = view.getByRole("link", { name: list });
    expect(link.getAttribute("href")).toContain(`${APP}`);
    expect(within(link).queryByRole("combobox")).toBeNull();

    // The info button sits beside the link, not in it: it opens the dialog and stays on the list.
    const about = view.getByRole("button", { name: `About ${send}` });
    expect(link.contains(about)).toBe(false);
    await user.click(about);
    const dialog = await view.findByRole("dialog", { name: send });
    expect(dialog.textContent).toContain(
      "Always ask: Everybody's Bots ask every time.",
    );
    // The footer's Close shuts it, back on the list.
    const footer = dialog.querySelector("[data-slot=dialog-footer]");
    await user.click(
      within(footer as HTMLElement).getByRole("button", { name: "Close" }),
    );
    await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
    expect(view.getByRole("link", { name: list })).toBeTruthy();
  });

  test("a server from before tool permissions is never asked for them, and offers no select", async () => {
    inbox = { preferences: {} };
    const view = draw(() => <PluginPage pluginKey={APP} />);
    await view.findByRole("link", { name: send });
    await settleReactWork();
    expect(
      view.queryByRole("combobox", {
        name: `${send}: permission for everybody`,
      }),
    ).toBeNull();
    expect(
      sent.some(
        (request) =>
          request.path.startsWith(TOOL_PERMISSIONS_PATH) ||
          request.path.startsWith(TEAM_TOOL_PERMISSIONS_PATH),
      ),
    ).toBe(false);
  });
});
