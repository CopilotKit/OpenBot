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
  SHOW_APP_ACCESS_TOOL,
} from "@openbot/shared/connect-prompt";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
} from "@testing-library/react";
import type { ReactNode } from "react";
import { AppAccessCard } from "@/components/channels/app-access-card";
import { ServerToolLine } from "@/components/channels/chat-transcript";
import type { AppAccess } from "@/lib/app-access/queries";
import { ActiveBotProvider, useActiveBot } from "@/lib/copilot/active-bot";
import { carryOnMessage } from "@/lib/copilot/carry-on";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { REFUSAL_MARKER } from "@/lib/plugins/tool-result";
import { APPS_SETTING_PATH, appsSettingResponse } from "./admin-settings-api";
import { appAccess } from "./app-access-fixture";
import { APPS_PATH, answerAppsApi, appBody } from "./apps-api";
import {
  APP_ACCESS_REQUESTS_PATH,
  appAccessApprovalResponse,
  appAccessRequest,
  botAppPath,
  botAppResponse,
} from "./bot-grants-api";
import { botPath, botResponse } from "./bots-api";
import { startResponse } from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The card a conversation draws when a Bot could not use an app, for every way that happens: the
 * person has not connected, a Shared app has no team account, the vendor lost the account, and the
 * `show_app_access` tool a Bot calls for an app it holds nothing for (switched off, not granted).
 *
 * The card never draws what the refusal said: it asks the server what the app is for this person
 * on the Bot that refused, and draws that. The one exception is an account the vendor lost, which
 * the server cannot know about — drawn as Reconnect over a live `ready`, until a connection newer
 * than the refusal says it has been put back.
 */

// An origin, as the app has: at about:blank a shipped mark's path can't resolve, and fails to load.
beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.test/" }));
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

/**
 * Answers the live read with `live`, and records which Bot and app it was asked about. Apps are
 * locked down unless `open` says how they are open: every test here that pins Request access or an
 * admin's sentence pins it locked down. Open, the Bot is the person's own where `owner` says so.
 */
function serving(live: AppAccess | null, open?: { owner: boolean }) {
  const asked: string[] = [];
  global.fetch = (async (input: RequestInfo | URL) => {
    const url = String(input);
    asked.push(url);
    if (url === APPS_SETTING_PATH) return appsSettingResponse(!open);
    if (url === botPath("expenses"))
      return botResponse({
        id: "expenses",
        name: "Expenses",
        mine: open?.owner ?? false,
      });
    if (url.includes("/apps/"))
      return live
        ? botAppResponse(live)
        : Response.json({ error: "nope" }, { status: 500 });
    if (url.includes("/api/plugins/connections"))
      return Response.json({ connections: [], redirectUri: null });
    // The connect route, answering a sign-in as it does for an app that signs in.
    if (url.endsWith("/connect"))
      return startResponse({
        authorizationUrl: "https://accounts.gmail.test/consent",
      });
    return Response.json({});
  }) as unknown as typeof fetch;
  return asked;
}

function mount(children: ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const root = createRootRoute({ component: Outlet });
  const page = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <>{children}</>,
  });
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/connections/$key",
    // Where a Reconnect lands, read back by a test as the address it reached.
    component: function AppPage() {
      const at = useRouterState({ select: (state) => state.location.href });
      return <p data-testid="app-page">{at}</p>;
    },
  });
  const router = createRouter({
    routeTree: root.addChildren([page, settings]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return Object.assign(view, { client });
}

const prompt = (overrides: Partial<ConnectPrompt> = {}): ConnectPrompt => ({
  serverId: "composio-gmail",
  title: "Gmail",
  message:
    "You have not connected your Gmail account. Connect it and ask again.",
  agentId: "expenses",
  ...overrides,
});

const card = (view: ReturnType<typeof mount>) =>
  waitFor(() => {
    const found = view.container.querySelector("[data-app-access]");
    if (!found?.getAttribute("data-state")) throw new Error("not drawn yet");
    return found as HTMLElement;
  });

test("asks about the app on the Bot that refused, not on another", async () => {
  const asked = serving(appAccess({ state: "not_connected" }));
  mount(<AppAccessCard prompt={prompt()} />);
  await waitFor(() =>
    expect(asked).toContain(botAppPath("expenses", "composio-gmail")),
  );
});

test("not connected: names the app and offers Connect", async () => {
  serving(appAccess({ state: "not_connected" }));
  const view = mount(<AppAccessCard prompt={prompt()} />);
  const drawn = await card(view);
  expect(drawn.textContent).toContain("Gmail");
  expect(drawn.textContent).toContain(
    "You haven't connected your Gmail account yet.",
  );
  expect(view.getByRole("button", { name: "Connect Gmail" })).toBeTruthy();
});

/*
 * The card handed PluginLogo only the server's logo, which this app doesn't have, so it drew a plug
 * beside "Gmail". It finds the mark the app ships by the app's key.
 */
test("an app the server has no logo for shows the mark the app ships for it", async () => {
  serving(appAccess({ state: "not_connected" }));
  const drawn = await card(mount(<AppAccessCard prompt={prompt()} />));
  expect(
    drawn.querySelector("[data-slot=item-media] img")?.getAttribute("src"),
  ).toEndWith("/brands/gmail.svg");
});

test("connected since the refusal: says so and offers nothing stale", async () => {
  serving(appAccess({ state: "ready" }));
  const view = mount(<AppAccessCard prompt={prompt()} />);
  const drawn = await card(view);
  expect(drawn.textContent).toContain(
    "Gmail is ready now. Ask again and the Bot can use it.",
  );
  expect(view.queryByRole("button")).toBeNull();
});

test("a Shared app with no team account: Request access, not a sentence", async () => {
  serving(
    appAccess({
      state: "shared_not_connected",
      account: "shared",
      requestKind: "connect_shared",
    }),
  );
  const view = mount(
    <AppAccessCard
      prompt={prompt({
        reason: "shared",
        message:
          "Gmail is shared across this deployment and no account is connected to it yet. Ask an admin to connect it.",
      })}
    />,
  );
  const drawn = await card(view);
  expect(drawn.textContent).toContain(
    "Your organization's Gmail account isn't connected yet.",
  );
  expect(
    view.getByRole("button", { name: "Request access to Gmail" }),
  ).toBeTruthy();
});

test("an account the vendor lost: Reconnect, though the server still reads ready, starts its sign-in in one press", async () => {
  const asked = serving(
    appAccess({ state: "ready", connectedAt: "2026-10-01T00:00:00.000Z" }),
  );
  // The sign-in's tab, as the browser hands it over, and where it was sent.
  const opened: string[] = [];
  const originalOpen = window.open;
  window.open = (() => ({
    opener: {},
    closed: false,
    location: { replace: (next: string) => opened.push(next) },
    close: () => {},
  })) as unknown as typeof window.open;
  try {
    const view = mount(
      <AppAccessCard
        prompt={prompt({ reason: "reconnect", at: "2026-10-20T12:00:00.000Z" })}
      />,
    );
    const drawn = await card(view);
    expect(drawn.getAttribute("data-state")).toBe("reconnect");
    expect(drawn.textContent).toContain(
      "Your Gmail account needs reconnecting.",
    );
    fireEvent.click(
      await view.findByRole("button", { name: "Reconnect Gmail" }),
    );
    await waitFor(() =>
      expect(opened).toEqual(["https://accounts.gmail.test/consent"]),
    );
    expect(
      asked.some((url) =>
        url.endsWith("/people/me/connections/composio-gmail/connect"),
      ),
    ).toBe(true);
    // The card stays where it is: the sign-in is in the tab that opened.
    expect(view.queryByTestId("app-page")).toBeNull();
    expect(
      await view.findByText("Finish in the tab that opened."),
    ).toBeTruthy();
  } finally {
    window.open = originalOpen;
  }
});

test("an account lost and then connected again: the newer connection wins", async () => {
  serving(
    appAccess({ state: "ready", connectedAt: "2026-10-20T12:05:00.000Z" }),
  );
  const view = mount(
    <AppAccessCard
      prompt={prompt({ reason: "reconnect", at: "2026-10-20T12:00:00.000Z" })}
    />,
  );
  const drawn = await card(view);
  expect(drawn.getAttribute("data-state")).toBe("ready");
  expect(view.queryByText("Reconnect")).toBeNull();
});

test("a team account the vendor lost: says an admin has to reconnect it, with nothing to press", async () => {
  serving(appAccess({ state: "ready", account: "shared" }));
  const view = mount(<AppAccessCard prompt={prompt({ reason: "shared" })} />);
  const drawn = await card(view);
  expect(drawn.textContent).toContain(
    "Your organization's Gmail account needs reconnecting. Only an admin can reconnect it.",
  );
  expect(view.queryByRole("button")).toBeNull();
});

test.each([
  ["disabled", "enable", /Gmail isn't turned on yet/],
  ["not_granted", "grant", /This Bot hasn't been given Gmail/],
] as const)(
  "apps locked down, the Bot asked about an app that is %s: Request access",
  async (state, kind, sentence) => {
    serving(appAccess({ state, requestKind: kind, granted: false }));
    const view = mount(
      <AppAccessCard prompt={prompt({ reason: "access", message: "" })} />,
    );
    const drawn = await card(view);
    expect(drawn.textContent).toMatch(sentence);
    expect(
      view.getByRole("button", { name: "Request access to Gmail" }),
    ).toBeTruthy();
  },
);

/*
 * APPS OPEN. Nobody asks an admin for an app nobody has added, or for one open to Bot owners: the
 * Bot's owner connects it and gives it to their Bot in one press. Anybody else is told only the
 * owner or an admin can give it, and asks with Request access.
 */
describe("apps open", () => {
  // The tab a press claims for a sign-in, which goes nowhere here.
  let realOpen: typeof window.open;
  beforeEach(() => {
    realOpen = window.open;
    window.open = (() => ({
      opener: {},
      closed: false,
      location: { replace: () => {} },
      close: () => {},
    })) as unknown as typeof window.open;
  });
  afterEach(() => {
    window.open = realOpen;
  });

  /** Every request the card made. */
  function servingOpen(live: AppAccess, owner: boolean) {
    const sent: { method: string; url: string; body: unknown }[] = [];
    global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      sent.push({
        method,
        url,
        body: init?.body ? JSON.parse(String(init.body)) : undefined,
      });
      if (url === APPS_SETTING_PATH) return appsSettingResponse(false);
      if (url === botPath("expenses"))
        return botResponse({ id: "expenses", name: "Expenses", mine: owner });
      if (method === "POST" && url.endsWith("/approve"))
        return appAccessApprovalResponse({
          request: appAccessRequest({ status: "approved" }),
        });
      const apps = answerAppsApi(input, init, {
        directory: [
          { slug: "gmail", name: "Gmail", connection: { kind: "consent" } },
        ],
      });
      if (apps) return apps;
      if (method === "POST" && url === APPS_PATH)
        return Response.json(
          appBody({
            id: "composio-gmail",
            title: "Gmail",
            url: "composio://gmail",
          }),
        );
      if (url.includes("/apps/")) return botAppResponse(live);
      if (url.includes("/api/plugins/connections"))
        return Response.json({ connections: [], redirectUri: null });
      return Response.json({});
    }) as unknown as typeof fetch;
    return sent;
  }

  const notAdded = appAccess({
    state: "disabled",
    unavailable: "absent",
    granted: false,
    requestKind: "enable",
  });

  test("the Bot's owner: Connect and give it to the Bot, in one press, and no Request access", async () => {
    const sent = servingOpen(notAdded, true);
    const view = mount(
      <AppAccessCard prompt={prompt({ reason: "access", message: "" })} />,
    );
    const press = await view.findByRole("button", {
      name: "Connect Gmail and give it to Expenses",
    });
    expect((await card(view)).textContent).toContain(
      "Gmail isn't connected yet.",
    );
    expect(view.container.textContent).not.toMatch(/admin/i);
    expect(view.queryByRole("button", { name: /Request access/ })).toBeNull();
    fireEvent.click(press);
    await waitFor(() =>
      expect(
        sent.some(
          (call) =>
            call.method === "POST" &&
            call.url === `${botAppPath("expenses", "composio-gmail")}/approve`,
        ),
      ).toBe(true),
    );
    // Nothing was asked of an admin.
    expect(sent.some((call) => call.url === APP_ACCESS_REQUESTS_PATH)).toBe(
      false,
    );
  });

  /*
   * FOUND IN DOGFOODING: "Connect it, and this Bot's owner can give it to the Bot". A member did, on
   * a shared Bot he could only view, and the Bot still didn't have it. The card says first who can
   * give it, and Request access asks; his own Connect is beside it, said to be his.
   */
  test("anybody else: told only the owner or an admin can give it, Request access asks, and Connect is only their own account", async () => {
    const sent = servingOpen(notAdded, false);
    const view = mount(
      <AppAccessCard prompt={prompt({ reason: "access", message: "" })} />,
    );
    const press = await view.findByRole("button", { name: "Connect Gmail" });
    expect(
      await view.findByRole("button", { name: "Request access to Gmail" }),
    ).toBeTruthy();
    await waitFor(async () =>
      expect((await card(view)).textContent).toContain(
        "Only Expenses's owner or an admin can give it Gmail. Request access to ask for it. You can connect your own account now too.",
      ),
    );
    expect(view.container.textContent).not.toMatch(/owner can give it to/);
    fireEvent.click(press);
    await waitFor(() =>
      expect(
        sent.find((call) => call.method === "POST" && call.url === APPS_PATH)
          ?.body,
      ).toEqual({ from: "directory", directoryEntryId: "directory:gmail" }),
    );
    // Added for everybody, never given to somebody else's Bot.
    expect(sent.some((call) => call.url.endsWith("/approve"))).toBe(false);
    expect(sent.some((call) => call.url === APP_ACCESS_REQUESTS_PATH)).toBe(
      false,
    );
  });

  /*
   * FOUND IN DOGFOODING: connected, and still "This Bot hasn't been given Gmail. Its owner can give
   * it." with nothing to press, on a shared Bot whose owner the member couldn't reach from here.
   */
  test("an app open to owners on somebody else's Bot: only its owner or an admin can give it, and Request access asks for it", async () => {
    const sent = servingOpen(
      appAccess({
        state: "not_granted",
        granted: false,
        requestKind: "grant",
        connectedAt: "2026-10-01T00:00:00.000Z",
      }),
      false,
    );
    const view = mount(
      <AppAccessCard prompt={prompt({ reason: "access", message: "" })} />,
    );
    await waitFor(async () =>
      expect((await card(view)).textContent).toContain(
        "Only Expenses's owner or an admin can give it Gmail. Request access to ask for it.",
      ),
    );
    const ask = await view.findByRole("button", {
      name: "Request access to Gmail",
    });
    // His account is connected: nothing of his own to connect.
    expect(view.queryByRole("button", { name: "Connect Gmail" })).toBeNull();
    fireEvent.click(ask);
    fireEvent.click(
      await view.findByRole("button", { name: "Send request for Gmail" }),
    );
    await waitFor(() =>
      expect(
        sent.find(
          (call) =>
            call.method === "POST" && call.url === APP_ACCESS_REQUESTS_PATH,
        )?.body,
      ).toEqual({ botId: "expenses", appId: "composio-gmail" }),
    );
  });

  test("an app an admin kept to admins still asks an admin, open or not", async () => {
    servingOpen(
      appAccess({
        state: "not_granted",
        granted: false,
        requestKind: "grant",
        ownerGrants: "admin",
      }),
      false,
    );
    const view = mount(
      <AppAccessCard prompt={prompt({ reason: "access", message: "" })} />,
    );
    expect(
      await view.findByRole("button", { name: "Request access to Gmail" }),
    ).toBeTruthy();
    expect((await card(view)).textContent).toContain(
      "This Bot hasn't been given Gmail. Only an admin can give it.",
    );
  });
});

test("asked about an app that is ready, it says so without claiming it was just connected", async () => {
  serving(appAccess());
  const view = mount(<AppAccessCard prompt={prompt({ reason: "access" })} />);
  const drawn = await card(view);
  expect(drawn.textContent).toContain("Ready to use.");
});

test("an account lost on somebody else's Team Bot that runs on its owner's: only the owner can reconnect it", async () => {
  serving(
    appAccess({
      state: "ready",
      accountHolder: "owner",
      connectedAt: "2026-10-01T00:00:00.000Z",
    }),
  );
  const view = mount(
    <AppAccessCard
      prompt={prompt({ reason: "reconnect", at: "2026-10-20T12:00:00.000Z" })}
    />,
  );
  const drawn = await card(view);
  expect(drawn.getAttribute("data-state")).toBe("reconnect");
  expect(drawn.textContent).toContain(
    "This Bot uses its owner's Gmail account, which needs reconnecting. Only the Bot's owner can reconnect it.",
  );
  expect(view.queryByRole("button")).toBeNull();
  expect(view.queryByRole("link")).toBeNull();
});

test("a Shared app whose audience is not approved: says so, with nothing to press", async () => {
  serving(
    appAccess({
      state: "shared_not_approved",
      account: "shared",
    }),
  );
  const view = mount(<AppAccessCard prompt={prompt({ reason: "access" })} />);
  const drawn = await card(view);
  expect(drawn.textContent).toContain("Only an admin can approve it.");
  expect(view.queryByRole("button")).toBeNull();
});

/** Declares a Bot the way a channel does, around whatever it is given. */
function Declaring({
  botId,
  children,
}: {
  botId: string;
  children: ReactNode;
}) {
  useActiveBot(botId);
  return <>{children}</>;
}

test("an older refusal that names no Bot asks about the Bot the surface declared", async () => {
  const asked = serving(appAccess({ state: "not_connected" }));
  const view = mount(
    <ActiveBotProvider>
      <Declaring botId="travel">
        <AppAccessCard prompt={prompt({ agentId: undefined })} />
      </Declaring>
    </ActiveBotProvider>,
  );
  const drawn = await card(view);
  expect(drawn.getAttribute("data-state")).toBe("not_connected");
  expect(asked).toContain(botAppPath("travel", "composio-gmail"));
});

test("with no Bot to ask about at all, it is the Connect card it always was", async () => {
  const asked = serving(null);
  const view = mount(<AppAccessCard prompt={prompt({ agentId: undefined })} />);
  expect(await view.findByText("Connect Gmail")).toBeTruthy();
  expect(asked.some((url) => url.includes("/apps/"))).toBe(false);
});

test("a live read that fails falls back to the Connect card for a connect refusal", async () => {
  serving(null);
  const view = mount(<AppAccessCard prompt={prompt()} />);
  expect(await view.findByText("Connect Gmail")).toBeTruthy();
});

test("a live read that fails says so in the person's words, never the model's", async () => {
  serving(null);
  const view = mount(
    <AppAccessCard
      prompt={prompt({
        reason: "access",
        message:
          "Gmail is switched off. Do not browse to its website or ask them to sign in there.",
      })}
    />,
  );
  const alert = await view.findByRole("alert");
  expect(alert.textContent).toBe(
    "Gmail's status couldn't be loaded. Try again in a moment.",
  );
  expect(view.container.textContent).not.toContain("Do not browse");
});

/*
 * THROUGH THE TRANSCRIPT'S OWN LINE. The card is drawn from a server tool's answer — a refusal, or
 * the `show_app_access` result — by `ServerToolLine`, and only those two are read for a marker.
 * That it is drawn rather than folded into "Used N tools" is `tool-activity.test.tsx`'s.
 */
test("the transcript draws a refusal's card", async () => {
  serving(appAccess({ state: "not_connected" }));
  const view = mount(
    <ServerToolLine
      name="mcp__composio-gmail__GMAIL_FETCH_EMAILS"
      result={`${REFUSAL_MARKER} ${connectAppRefusal(prompt())}`}
    />,
  );
  const drawn = await card(view);
  expect(drawn.getAttribute("data-state")).toBe("not_connected");
});

test("the transcript draws show_app_access's card from its ordinary answer", async () => {
  serving(
    appAccess({ state: "disabled", requestKind: "enable", granted: false }),
  );
  const view = mount(
    <ServerToolLine
      name={SHOW_APP_ACCESS_TOOL}
      result={connectAppRefusal(
        prompt({
          reason: "access",
          message: "Gmail is switched off on this deployment.",
        }),
      )}
    />,
  );
  const drawn = await card(view);
  expect(drawn.getAttribute("data-state")).toBe("disabled");
});

test("an ordinary tool's answer is never read for a card, whatever it starts with", async () => {
  serving(appAccess({ state: "not_connected" }));
  const view = mount(
    <ServerToolLine name="run_command" result={connectAppRefusal(prompt())} />,
  );
  await settleReactWork();
  expect(view.container.querySelector("[data-app-access]")).toBeNull();
});

test("show_app_access is named for the person while it runs, not by its identifier", () => {
  const view = mount(<ServerToolLine name={SHOW_APP_ACCESS_TOOL} />);
  return waitFor(() => {
    expect(view.getByText("Checking connector access")).toBeTruthy();
    expect(view.container.textContent).not.toContain(SHOW_APP_ACCESS_TOOL);
  });
});

test("show_app_access about an app nobody can name draws the line, never its words to the model", async () => {
  const view = mount(
    <ServerToolLine
      name={SHOW_APP_ACCESS_TOOL}
      result="This deployment has no app called Gmial, so there is nothing to show. Say so plainly; do not browse to it instead."
    />,
  );
  expect(await view.findByText("Checked connector access")).toBeTruthy();
  expect(view.container.textContent).not.toContain("Say so plainly");
  // Nothing behind a disclosure either: the line is not expandable.
  expect(view.container.querySelector("details")).toBeNull();
});

/*
 * CARRYING ON. Once the app is ready the conversation goes on by itself — one message, as the
 * person, through the conversation's `ask` — but only from the card that is still the latest thing,
 * only once, and only where the card saw the change; a card drawn already ready offers Continue.
 */
describe("carrying the task on once the app is ready", () => {
  let calls = 0;
  const nextId = () => {
    calls += 1;
    return `call_${calls}_${Math.random().toString(36).slice(2)}`;
  };

  /** Answers the live read with whatever `state.live` is now, so a test can change it. */
  function servingNow(state: { live: AppAccess }) {
    global.fetch = (async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/apps/")) return botAppResponse(state.live);
      if (url.includes("/api/plugins/connections"))
        return Response.json({ connections: [], redirectUri: null });
      return Response.json({});
    }) as unknown as typeof fetch;
  }

  function inConversation(
    children: ReactNode,
  ): ReturnType<typeof mount> & { asked: string[] } {
    const asked: string[] = [];
    const view = mount(
      <ConversationProvider ask={(text) => asked.push(text)}>
        {children}
      </ConversationProvider>,
    );
    return Object.assign(view, { asked });
  }

  test("a card that sees the app become ready carries on, once", async () => {
    const state = { live: appAccess({ state: "not_connected" }) };
    servingNow(state);
    const place = { toolCallId: nextId(), latest: true };
    const view = inConversation(
      <AppAccessCard place={place} prompt={prompt()} />,
    );
    expect((await card(view)).getAttribute("data-state")).toBe("not_connected");
    state.live = appAccess({ state: "ready" });
    await act(() => view.client.invalidateQueries());
    await waitFor(() => expect(view.asked).toEqual([carryOnMessage("Gmail")]));
    expect((await card(view)).textContent).toContain("Gmail is ready now.");
    expect(view.container.textContent).not.toContain("Ask again");
    // Read again and drawn again: still the one message.
    await act(() => view.client.invalidateQueries());
    await settleReactWork();
    expect(view.asked).toHaveLength(1);
    expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  });

  test("a card the conversation has moved on from only says the app is ready", async () => {
    const state = { live: appAccess({ state: "not_connected" }) };
    servingNow(state);
    const view = inConversation(
      <AppAccessCard
        place={{ toolCallId: nextId(), latest: false }}
        prompt={prompt()}
      />,
    );
    await card(view);
    state.live = appAccess({ state: "ready" });
    await act(() => view.client.invalidateQueries());
    await waitFor(async () =>
      expect((await card(view)).getAttribute("data-state")).toBe("ready"),
    );
    await settleReactWork();
    expect(view.asked).toEqual([]);
    expect((await card(view)).textContent).toContain(
      "Gmail is ready now. Ask again and the Bot can use it.",
    );
  });

  test("a card drawn already ready offers Continue, which carries on once", async () => {
    servingNow({ live: appAccess({ state: "ready" }) });
    const place = { toolCallId: nextId(), latest: true };
    const view = inConversation(
      <AppAccessCard place={place} prompt={prompt()} />,
    );
    fireEvent.click(await view.findByRole("button", { name: "Continue" }));
    expect(view.asked).toEqual([carryOnMessage("Gmail")]);
    await waitFor(() =>
      expect(view.queryByRole("button", { name: "Continue" })).toBeNull(),
    );
    cleanup();
    // The same card drawn again, here or in another tab, has nothing left to offer.
    const again = inConversation(
      <AppAccessCard place={place} prompt={prompt()} />,
    );
    expect((await card(again)).textContent).toContain("Gmail is ready now.");
    expect(again.queryByRole("button", { name: "Continue" })).toBeNull();
    expect(again.asked).toEqual([]);
  });

  test.each([
    [true, true],
    [false, false],
    [undefined, false],
  ])(
    "show_app_access drawn ready offers Continue only if the app was blocked when asked (blocked: %p)",
    async (blocked, offered) => {
      servingNow({ live: appAccess({ state: "ready" }) });
      const view = inConversation(
        <AppAccessCard
          place={{ toolCallId: nextId(), latest: true }}
          prompt={prompt({
            reason: "access",
            ...(blocked === undefined ? {} : { blocked }),
          })}
        />,
      );
      await card(view);
      await settleReactWork();
      expect(view.queryByRole("button", { name: "Continue" }) !== null).toBe(
        offered,
      );
      expect(view.asked).toEqual([]);
    },
  );

  /*
   * FOUND IN DOGFOODING. Asked to connect a personal mailbox beside a connected work one, a Bot
   * showed Gmail's card, the latest thing in the conversation, and it read "Gmail is ready now": the
   * job looked done. Gmail had been ready all along, and the card says only what is true of it.
   */
  test("show_app_access about an app ready all along never says it is ready now", async () => {
    servingNow({ live: appAccess({ state: "ready" }) });
    const view = inConversation(
      <AppAccessCard
        place={{ toolCallId: nextId(), latest: true }}
        prompt={prompt({ reason: "access", blocked: false })}
      />,
    );
    const drawn = await card(view);
    await settleReactWork();
    expect(drawn.textContent).toContain("Ready to use.");
    expect(drawn.textContent).not.toContain("ready now");
    expect(view.asked).toEqual([]);
  });

  test("with no conversation around it, the card only says the app is ready", async () => {
    servingNow({ live: appAccess({ state: "ready" }) });
    const view = mount(
      <AppAccessCard
        place={{ toolCallId: nextId(), latest: true }}
        prompt={prompt()}
      />,
    );
    expect((await card(view)).textContent).toContain(
      "Ask again and the Bot can use it.",
    );
    expect(view.queryByRole("button", { name: "Continue" })).toBeNull();
  });
});
