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
import {
  type ConnectPrompt,
  connectAppRefusal,
  readConnectPrompt,
} from "@openbot/shared/connect-prompt";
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
import { settleReactWork } from "./settle-react-work";

/**
 * A RUN NOBODY COULD ANSWER CARRIES ON WITHOUT THE APP, AND THE PERSON GETS A NOTICE, NOT A CARD THAT
 * WAITS (`ConnectPrompt.carriedOn`).
 *
 * Found on a walk-away task (candidate 4, HX-06): Fireflies' sign-in was lost, the call came back with
 * the Reconnect card, nobody was there to press it, and the task read Needs you. The server now writes
 * the card of such a run as `carriedOn` (plugins/nobody-to-answer.ts), and the conversation draws it as
 * OpenBot's note: a `note`, not a card, still offering the step that lets the next run use the app,
 * and never carrying the conversation on. A run somebody was watching still gets the card.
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

const BOT = "notes";
const FIREFLIES = "composio-fireflies";

/** Fireflies as the server answers it for this person: their account needs reconnecting. */
const lost = appAccess({
  key: FIREFLIES,
  displayName: "Fireflies",
  state: "reconnect",
  granted: true,
});

function serving() {
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    const path = url.split("?")[0] ?? url;
    if (path === DEPLOYMENT_PATH) return Response.json({ edition: "team" });
    if (path === APPS_SETTING_PATH) return appsSettingResponse(false);
    if (path === ME_PATH)
      return meResponse({ user: { id: "usr_me", role: "member", name: "Me" } });
    if (path === botPath(BOT))
      return Response.json({ bot: { id: BOT, name: "Notes Bot", mine: true } });
    if (path === APP_SETUP_PATH) return appSetupResponse();
    if (
      (method === "GET" && path === botAppPath(BOT, FIREFLIES)) ||
      (method === "POST" && path === `${botAppPath(BOT, FIREFLIES)}/read`)
    )
      return botAppResponse(lost);
    if (path.startsWith(MY_CONNECTIONS_PATH)) return connectionPage([]);
    return Response.json({});
  }) as unknown as typeof fetch;
}

function draw(prompt: ConnectPrompt) {
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => (
      <ConversationProvider ask={() => undefined}>
        <AppAccessCard
          place={{ toolCallId: "t1", latest: true }}
          prompt={prompt}
        />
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

async function drawn(prompt: ConnectPrompt) {
  const view = draw(prompt);
  const found = await waitFor(
    () => {
      const at = view.container.querySelector("[data-app-access]");
      if (!at?.getAttribute("data-state")) throw new Error("not drawn yet");
      if (!at.querySelector("button, a")) throw new Error("no step yet");
      return at as HTMLElement;
    },
    { timeout: 3_000 },
  );
  await settleReactWork();
  return found;
}

const reconnect: ConnectPrompt = {
  serverId: FIREFLIES,
  title: "Fireflies",
  message: "Your Fireflies account needs you to sign in again.",
  agentId: BOT,
  reason: "reconnect",
};

describe("an app a run met with nobody there to answer", () => {
  test("the marker carries carriedOn both ways, and a card from before reads without it", () => {
    const text = connectAppRefusal({ ...reconnect, carriedOn: true });
    expect(readConnectPrompt(text)?.carriedOn).toBe(true);
    expect(readConnectPrompt(connectAppRefusal(reconnect))?.carriedOn).toBe(
      undefined,
    );
  });

  test("is drawn as OpenBot's note, with the step for the next run and nothing that waits", async () => {
    serving();
    const notice = await drawn({ ...reconnect, carriedOn: true });
    expect(notice.getAttribute("role")).toBe("note");
    expect(notice.hasAttribute("data-carried-on")).toBe(true);
    expect(notice.getAttribute("data-state")).toBe("reconnect");
    // The step that lets the next run use the app is still offered: a press, not a wait.
    expect(notice.querySelectorAll("button, a").length).toBeGreaterThan(0);
  });

  test("a run somebody watched still gets the card", async () => {
    serving();
    const card = await drawn(reconnect);
    expect(card.getAttribute("role")).toBe(null);
    expect(card.hasAttribute("data-carried-on")).toBe(false);
  });
});
