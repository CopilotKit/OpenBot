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
import type { ConnectPrompt } from "@openbot/shared/connect-prompt";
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
import { AppAccessCard } from "@/components/channels/app-access-card";
import type { OrganizationMember } from "@/lib/api/generated/model";
import type { AppAccess } from "@/lib/app-access/queries";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { queryClient } from "@/query-client";
import { ME_PATH, meResponse } from "./accounts-api";
import {
  APPS_SETTING_PATH,
  appsSettingResponse,
  DEPLOYMENT_PATH,
} from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import {
  APP_SETUP_PATH,
  appSetupResponse,
  botAppPath,
  botAppResponse,
} from "./bot-grants-api";
import { botPath } from "./bots-api";
import { connectionPage, MY_CONNECTIONS_PATH } from "./connections-api";
import {
  MEMBERS_PATH,
  membersResponse,
  organizationMember,
} from "./organizations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * THE CARD OFFERS ONLY WHAT CAN HAPPEN.
 *
 * Found in dogfooding (Desktop 1.2.14 on OpenBot Cloud): asked "Are you able to connect to
 * DocuSign?", a Bot put up DocuSign's card. The card said, in red, that DocuSign can't be connected
 * on this OpenBot, and under it offered Connect and give it to E-Signature Bot, which can never work:
 * the directory lists DocuSign, but OpenBot isn't registered with it. The server now says so on the
 * app (`cannotConnect`), and the card shows that sentence and no button, to an admin, a member, the
 * Bot's owner and the one person of a personal OpenBot alike.
 *
 * And the sibling the audit found: an organization that allows only approved apps. The card offered
 * the Bot's owner Connect and give it for an app the allowlist doesn't name, and the press was
 * refused. The server now says why the step is an admin's (`app_not_approved`), and the card asks
 * an admin with Request access.
 *
 * Drawn as a conversation draws it, with the app's one query client and the API answered at its own
 * addresses in its own shapes.
 */

beforeAll(() =>
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010/channel/one" }),
);
beforeEach(() => queryClient.clear());
const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  global.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const BOT = "esign";
const DOCUSIGN = "composio-docusign";
const SAID =
  "DocuSign only allows sign-ins through apps registered with DocuSign. That's DocuSign's rule, not OpenBot's. To use DocuSign here, OpenBot has to be registered with DocuSign first.";

const MEMBERS: OrganizationMember[] = [
  organizationMember("Priya Raman", "priya@northwind.test", "owner"),
];

/** DocuSign as the server answers it: listed by the directory, and nobody can connect it here. */
const cannotConnect = appAccess({
  key: DOCUSIGN,
  displayName: "DocuSign",
  state: "disabled",
  unavailable: "absent",
  granted: false,
  connect: null,
  cannotConnect: SAID,
  requestKind: null,
  restrictedBy: null,
});

/** The server for one person: their edition and role, whether apps are open, and whose Bot. */
function serving(options: {
  edition: "team" | "personal";
  role: "admin" | "member";
  open: boolean;
  mine: boolean;
  app: AppAccess;
}) {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const path = url.split("?")[0] ?? url;
    if (path === DEPLOYMENT_PATH)
      return Response.json({ edition: options.edition });
    if (path === APPS_SETTING_PATH) return appsSettingResponse(!options.open);
    if (path === ME_PATH)
      return meResponse({
        user: { id: "usr_me", role: options.role, name: "Me" },
      });
    if (path === MEMBERS_PATH) return membersResponse(url, MEMBERS);
    if (path === botPath(BOT))
      return Response.json({
        bot: { id: BOT, name: "E-Signature Bot", mine: options.mine },
      });
    if (path === APP_SETUP_PATH) return appSetupResponse();
    if (
      (method === "GET" && path === botAppPath(BOT, DOCUSIGN)) ||
      (method === "POST" && path === `${botAppPath(BOT, DOCUSIGN)}/read`)
    )
      return botAppResponse(options.app);
    if (path.startsWith(MY_CONNECTIONS_PATH)) return connectionPage([]);
    return Response.json({});
  }) as unknown as typeof fetch;
}

const prompt: ConnectPrompt = {
  serverId: DOCUSIGN,
  title: "DocuSign",
  message:
    "DocuSign only allows sign-ins through apps registered with DocuSign.",
  agentId: BOT,
  reason: "access",
  blocked: true,
};

function drawCard() {
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <ConversationProvider ask={() => undefined}>
        <AppAccessCard prompt={prompt} />
      </ConversationProvider>
    ),
  });
  const appPage = createRoute({
    getParentRoute: () => root,
    path: "/connections/$key",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([page, appPage]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

/** The drawn card, once it shows `words`, with the names of its buttons. */
async function card(words: string) {
  const view = drawCard();
  const found = await waitFor(() => {
    const drawn = view.container.querySelector("[data-app-access]");
    if (!drawn?.getAttribute("data-state")) throw new Error("not drawn yet");
    return drawn as HTMLElement;
  });
  await waitFor(() => expect(found.textContent).toContain(words), {
    timeout: 3_000,
  });
  await settleReactWork();
  return {
    text: found.textContent ?? "",
    buttons: [...found.querySelectorAll("button, a[role=button], a")].map(
      (button) =>
        button.getAttribute("aria-label") ?? button.textContent?.trim() ?? "",
    ),
  };
}

describe("an app nobody can connect on this OpenBot", () => {
  test.each([
    ["an admin", { edition: "team", role: "admin", open: true, mine: true }],
    [
      "the Bot's owner, apps open",
      { edition: "team", role: "member", open: true, mine: true },
    ],
    [
      "a member, apps locked down",
      { edition: "team", role: "member", open: false, mine: false },
    ],
    [
      "somebody else's Bot, apps open",
      { edition: "team", role: "member", open: true, mine: false },
    ],
    [
      "the one person of a personal OpenBot",
      { edition: "personal", role: "admin", open: true, mine: true },
    ],
  ] as const)("says why and offers nothing to press: %s", async (_, who) => {
    serving({ ...who, app: cannotConnect });
    const drawn = await card(SAID);
    expect(drawn.buttons).toEqual([]);
    expect(drawn.text).not.toContain("Connect and give");
  });
});

describe("an app the organization hasn't approved", () => {
  const notApproved = appAccess({
    key: DOCUSIGN,
    displayName: "DocuSign",
    state: "disabled",
    unavailable: "absent",
    granted: false,
    connect: "consent",
    requestKind: "enable",
    restrictedBy: "app_not_approved",
  });

  test("the Bot's owner is offered Request access, never a press an admin's rule refuses", async () => {
    serving({
      edition: "team",
      role: "member",
      open: true,
      mine: true,
      app: notApproved,
    });
    const drawn = await card("isn't one yet");
    expect(drawn.buttons).toContain("Request access to DocuSign");
    expect(drawn.buttons.some((name) => name.startsWith("Connect"))).toBe(
      false,
    );
  });
});
