import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  setDefaultTimeout,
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
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { BotAdminHome } from "@/components/bot-admin/home";
import { GeneralRows } from "@/components/settings-frame/general-rows";
import { SettingsNav } from "@/components/settings-frame/settings-nav";
import { ThemeProvider } from "@/components/theme-provider";
import type { Bot, BotAdminSummary } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import {
  type OwnOrganizations,
  organizationKeys,
} from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

setDefaultTimeout(15_000);

/*
 * A BOT ADMIN WHO ISN'T AN ADMIN OF THE ORGANIZATION CAN OPEN BOT ADMIN FROM THE SCREEN.
 *
 * Bot admin went public with the new design, but its only way in was Admin settings' Bots row, which
 * only an admin of the organization has. Somebody made a Bot admin of a Bot (or who owns one) had no
 * control that opened it, only its address to type. The design puts it at "Settings → Bot Admin",
 * for everyone it opens for: Settings' navigation on a computer, General's list on a phone.
 *
 * Drawn here as Settings draws them (`SettingsNav`, `GeneralRows`) beside Bot admin's own home
 * (`BotAdminHome`), with the server's answers in the API's shapes (the spec's BotAdminSummaryExample
 * for the summary): the Bots listed are the server's verdict on who looks after what, the same one
 * Bot admin's pages open by. Who sees the entry:
 *
 * - a Bot admin of a Bot, not an admin: yes, and it opens Bot admin, where their Bot opens;
 * - an admin of the organization: yes;
 * - a member who looks after no Bot: no;
 * - anybody in their Personal organization, even where the server offers Bot admin: no.
 */

const ORG = "acme";
const PERSONAL = "personal-dana";
const BOT_ID = "deal-desk";

const member = (role: "member" | "admin" | "owner") => ({
  id: "user_19ab",
  name: "Omar Haddad",
  email: "omar@example.com",
  role,
  onboarding: null,
});

/** The spec's BotAdminSummaryExample, with the one Bot this person looks after. */
const LOOKS_AFTER_ONE: BotAdminSummary = {
  from: "2026-11-16T18:00:00.000Z",
  to: "2026-12-16T18:00:00.000Z",
  days: 30,
  totals: {
    bots: 1,
    activeBots: 1,
    conversations: 160,
    previousConversations: 140,
    people: 23,
    members: 62,
  },
  bots: [
    {
      botId: BOT_ID,
      conversations: 160,
      previousConversations: 140,
      people: 23,
      status: "active",
      participants: [
        {
          type: "user",
          id: "user_8f2c",
          name: "Maya Chen",
          image: null,
          role: "owner",
        },
        {
          type: "user",
          id: "user_19ab",
          name: "Omar Haddad",
          image: null,
          role: "bot_admin",
        },
      ],
    },
  ],
};

/** What the server answers a member who looks after no Bot. */
const LOOKS_AFTER_NONE: BotAdminSummary = {
  ...LOOKS_AFTER_ONE,
  totals: {
    ...LOOKS_AFTER_ONE.totals,
    bots: 0,
    activeBots: 0,
    conversations: 0,
    previousConversations: 0,
    people: 0,
  },
  bots: [],
};

/** The Bot, as the server lists it to one of its Bot admins (viewerAccess, `administers`). */
const DEAL_DESK: Bot = {
  id: BOT_ID,
  name: "Deal desk",
  title: "",
  roleDescription: "Prices deals and drafts order forms.",
  avatarSeed: BOT_ID,
  visibility: "public",
  hidden: false,
  pinned: false,
  systemOwned: false,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  canManage: true,
  viewerAccess: {
    role: "bot_admin",
    canEdit: true,
    canDelete: false,
    canShare: true,
    canManageAccess: true,
    canTransferOwnership: false,
    canSeeAudit: false,
  },
  mine: false,
  assignedToMe: false,
  builtIn: false,
  runsOnOpenBotModel: true,
  keyFromOpenBot: true,
  isolationActive: false,
  isolationOffReason: null,
};

const originalFetch = globalThis.fetch;
/** Every address read, so a test knows the summary was answered before it says what isn't drawn. */
let asked: string[];

beforeAll(() => {
  GlobalRegistrator.register({
    url: "http://localhost/",
    width: 1440,
    height: 900,
  });
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  delete document.documentElement.dataset.redesign;
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});
beforeEach(() => {
  asked = [];
  queryClient.setDefaultOptions({ queries: { retry: false } });
  document.documentElement.dataset.redesign = "";
});

/**
 * The person, signed in to `organization`, where the server offers Bot admin and the new design,
 * and answers the summary with `summary`.
 */
function signIn({
  role,
  summary,
  personal = false,
}: {
  role: "member" | "admin" | "owner";
  summary: BotAdminSummary;
  personal?: boolean;
}) {
  const organization = personal ? PERSONAL : ORG;
  const base = `/api/v2/organizations/${organization}`;
  const answers: Record<string, unknown> = {
    [`${base}/bot-admin/summary`]: summary,
    [`${base}/bots/read`]: { bots: [DEAL_DESK] },
    [`${base}/bot-folders`]: {
      folders: [],
      nextCursor: null,
      canAddToLibrary: false,
    },
    [`${base}/bot-places`]: { places: [], nextCursor: null },
    [`${base}/bot-admin/app-requests`]: {
      waiting: [],
      waitingTotal: 0,
      handled: [],
    },
  };
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = new URL(
        input instanceof Request ? input.url : String(input),
        "http://localhost",
      ).pathname;
      asked.push(path);
      const body = answers[path];
      if (body === undefined)
        return Response.json(
          { title: "Not Found", status: 404, detail: "Not here." },
          {
            status: 404,
            headers: { "content-type": "application/problem+json" },
          },
        );
      return Response.json(body);
    },
    { preconnect: originalFetch.preconnect },
  );
  setCurrentOrganization(organization);
  const mine: OwnOrganizations = {
    organizations: [
      {
        id: organization,
        slug: organization,
        name: personal ? "Personal" : "Acme",
        personal,
        role,
        active: true,
      },
    ],
    canCreate: false,
    currentId: organization,
  };
  queryClient.setQueryData(organizationKeys.mine(), mine);
  queryClient.setQueryData(authKeys.currentUser(), member(role));
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    dataChanged: [],
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
  });
  queryClient.setQueryData(deploymentKeys.botAdmin(organization), true);
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  return { summaryPath: `${base}/bot-admin/summary` };
}

/** Settings as the new design draws it (its navigation, and General's list a phone shows). */
function drawSettings() {
  const root = createRootRoute({
    component: () => (
      <ThemeProvider>
        <Outlet />
      </ThemeProvider>
    ),
  });
  const page = (path: string, component: () => ReactNode) =>
    createRoute({ getParentRoute: () => root, path, component });
  const router = createRouter({
    routeTree: root.addChildren([
      page("/settings", () => (
        <>
          <SettingsNav />
          <GeneralRows />
        </>
      )),
      page("/admin", () => null),
      page("/bot-admin", () => <BotAdminHome />),
      page("/bot-admin/$botId", () => null),
    ]),
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { view, router, user: userEvent.setup({ document }) };
}

/** Settings' navigation entry for Bot admin, and General's row for it on a phone. */
const navEntry = () =>
  document.querySelector<HTMLAnchorElement>(
    "nav[aria-label=Settings] a[data-section=bot-admin]",
  );
const phoneRow = () =>
  document.querySelector<HTMLAnchorElement>(
    "a[data-slot=item][data-pref=bot-admin]",
  );

/** Once the summary is answered and drawn: nothing shows after this that wasn't there. */
async function settled(summaryPath: string | null) {
  await waitFor(() =>
    expect(document.querySelector("nav[aria-label=Settings]")).not.toBeNull(),
  );
  if (summaryPath) await waitFor(() => expect(asked).toContain(summaryPath));
  await settleReactWork();
}

test("a Bot admin who isn't an admin opens Bot admin from Settings, and their Bot from there", async () => {
  signIn({ role: "member", summary: LOOKS_AFTER_ONE });
  const { router, user } = drawSettings();

  // Settings' navigation on a computer, and General's list on a phone, each to Bot admin.
  await waitFor(() =>
    expect(navEntry()?.getAttribute("href")).toBe("/bot-admin"),
  );
  expect(phoneRow()?.getAttribute("href")).toBe("/bot-admin");

  const entry = navEntry();
  if (!entry) throw new Error("no Bot admin entry");
  await user.click(entry);
  await waitFor(() =>
    expect(router.state.location.pathname).toBe("/bot-admin"),
  );

  // Bot admin's home lists the Bot they look after, and it opens the Bot there.
  await waitFor(() =>
    expect(
      document
        .querySelector(`a[data-slot=item][data-bot=${BOT_ID}]`)
        ?.getAttribute("href"),
    ).toBe(`/bot-admin/${BOT_ID}`),
  );
});

test("an admin of the organization has the entry too", async () => {
  signIn({ role: "admin", summary: LOOKS_AFTER_ONE });
  drawSettings();
  await waitFor(() =>
    expect(navEntry()?.getAttribute("href")).toBe("/bot-admin"),
  );
  expect(phoneRow()?.getAttribute("href")).toBe("/bot-admin");
});

test("a member who looks after no Bot has no entry", async () => {
  const { summaryPath } = signIn({ role: "member", summary: LOOKS_AFTER_NONE });
  drawSettings();
  await settled(summaryPath);
  expect({ nav: navEntry(), phone: phoneRow() }).toEqual({
    nav: null,
    phone: null,
  });
});

for (const role of ["member", "owner"] as const)
  test(`in their Personal organization, nobody has the entry (${role})`, async () => {
    // Even where the server offers Bot admin there, and lists a Bot the person looks after.
    signIn({ role, summary: LOOKS_AFTER_ONE, personal: true });
    drawSettings();
    await settled(null);
    expect({ nav: navEntry(), phone: phoneRow() }).toEqual({
      nav: null,
      phone: null,
    });
  });
