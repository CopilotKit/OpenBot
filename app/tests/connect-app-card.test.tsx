import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { CAPABILITIES_HEADER } from "@openbot/shared/client-capabilities";
import { CLIENT_HEADER } from "@openbot/shared/client-version";
import {
  deviceTimeZone,
  TIME_ZONE_HEADER,
} from "@openbot/shared/person-time-zone";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { ConnectAppCard } from "@/components/channels/connect-app-card";
import { CAPABILITIES, CLIENT_NAME } from "@/lib/client";
import { carryOnMessage } from "@/lib/copilot/carry-on";
import { ConversationProvider } from "@/lib/copilot/conversation";
import { configureEmbed, resetEmbedForTests } from "@/lib/embed/config";
import { resetConsentTabsForTests } from "@/lib/plugins/consent-tab";
import { queryClient as appQueryClient } from "@/query-client";
import {
  connectionPage,
  connectionsCall,
  connectionsProblem,
  startResponse,
} from "./connections-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The card a Bot's refusal turns into when the app it needed is one this person can connect.
 *
 * Three things it must never do, each of which it did:
 *
 * - navigate THIS tab. The consent screen belongs to the vendor and the trip is a full page load,
 *   so the conversation being read would be replaced by it and the question would be behind them.
 * - say "connected" over a row whose credential has been withdrawn, which takes away the button
 *   that is the only way to get access back.
 * - press Connect for an app that takes a typed key and then do nothing at all, because the route
 *   answers a form rather than a page to visit and there was no url to open.
 *
 * THE HARNESS IS THIS REPOSITORY'S: `GlobalRegistrator` in `beforeAll`/`afterAll`, `cleanup` in
 * `afterEach`, queries off `render()`'s own return, and a `QueryClient` with `retry: false`. The
 * router is real but minimal — the card links to a connector's settings page, and a `Link` has to
 * resolve against a route tree that contains it.
 */

// Captured inside `beforeAll`: there is no `window` until the registrator has made one.
let originalOpen: typeof window.open;
beforeAll(() => {
  GlobalRegistrator.register();
  originalOpen = window.open;
});
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
  window.open = originalOpen;
});

type Row = { serverId: string; holder?: string; revoked?: boolean };

function mounted(
  options: {
    connections?: Row[];
    /**
     * What connectApp answers: a page to visit, a form to fill in, or an account the vendor
     * already held, which the route records on the press and lists from then on.
     */
    answers?: "url" | "fields" | "failure" | "connected";
    /** False stands in for a browser that refused the tab, which answers null. */
    popupsAllowed?: boolean;
    /** Drawn inside a conversation, as the latest thing in it: what the card sends is kept here. */
    asked?: string[];
    /** The server offers the page that closes a sign-in's tab (`windowConnections`). */
    windowOffered?: boolean;
  } = {},
) {
  const { connections = [], answers = "url", popupsAllowed = true } = options;
  /** The body of each connect request, as sent. */
  const connectBodies: Record<string, unknown>[] = [];

  /** Where a claimed tab was pointed, which is the only evidence the vendor was reached. */
  const sentTo: string[] = [];
  let closed = 0;
  let claimed = 0;
  /** Whether the person has closed the consent tab, which is what the card's wait watches for. */
  let tabGone = false;
  /** Each request to the verifier, with how it was asked. */
  const verifierCalls: RequestInit[] = [];
  window.open = ((url?: string) => {
    claimed += 1;
    if (url) sentTo.push(url);
    if (!popupsAllowed) return null;
    const tab = {
      get closed() {
        return tabGone;
      },
      opener: {} as unknown,
      location: {
        replace: (next: string) => {
          sentTo.push(next);
        },
      },
      close: () => {
        closed += 1;
      },
    };
    return tab as unknown as Window;
  }) as typeof window.open;

  /** Whether the route has recorded the account, which is what the connections read lists. */
  let recorded = false;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const json = (body: unknown, status = 200) =>
      new Response(JSON.stringify(body), {
        status,
        headers: { "content-type": "application/json" },
      });
    if (url === "/api/plugins/arcade/verify") {
      verifierCalls.push(init ?? {});
      // The verifier finished what was held, and sent the window to the app's page.
      const landed = new Response("<!doctype html>", {
        headers: { "content-type": "text/html" },
      });
      Object.defineProperty(landed, "url", {
        value: "http://localhost/connections/srv_notion",
      });
      return landed;
    }
    if (url.endsWith("/deployment"))
      return json({
        edition: "team",
        ...(options.windowOffered ? { windowConnections: true } : {}),
      });
    if (url.endsWith("/app-setup")) return json({ authorizesPerAction: false });
    const call = connectionsCall(url, init);
    // A person's own connections. A Shared app's one account is never among them.
    if (call?.operation === "list")
      return connectionPage(
        (recorded
          ? [...connections, { serverId: "srv_notion", holder: "person" }]
          : connections
        ).filter((row) => row.holder !== "deployment"),
      );
    if (call?.operation === "connect") {
      connectBodies.push(
        typeof init?.body === "string"
          ? (JSON.parse(init.body) as Record<string, unknown>)
          : {},
      );
      if (answers === "failure")
        return connectionsProblem(502, "That account could not be connected.");
      // What a key-entry app answers: a form to fill in, and no page to visit.
      if (answers === "fields")
        return startResponse({
          fields: [
            {
              name: "api_key",
              label: "API key",
              help: "",
              required: true,
              secret: true,
            },
          ],
        });
      // What the route answers once it has recorded an account the vendor already held.
      if (answers === "connected") {
        recorded = true;
        return startResponse({ connected: true });
      }
      return startResponse({ authorizationUrl: "https://notion.test/consent" });
    }
    return json({});
  }) as unknown as typeof fetch;

  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  // One card, one tool call, however often the route draws it.
  const toolCallId = `call_${Math.random().toString(36).slice(2)}`;
  const root = createRootRoute({ component: Outlet });
  const card = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => {
      const drawn = (
        <ConnectAppCard
          message="You have not connected your Notion account. Connect it and ask again."
          place={{ toolCallId, latest: true }}
          serverId="srv_notion"
          title="Notion"
        />
      );
      const { asked } = options;
      return asked ? (
        <ConversationProvider ask={(text) => asked.push(text)}>
          {drawn}
        </ConversationProvider>
      ) : (
        drawn
      );
    },
  });
  // The destination the card links to for an app connected with a typed key.
  const settings = createRoute({
    getParentRoute: () => root,
    path: "/connections/$key",
    component: () => null,
  });
  const router = createRouter({
    routeTree: root.addChildren([card, settings]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return {
    view,
    client,
    sentTo,
    tabsClosed: () => closed,
    tabsClaimed: () => claimed,
    closeTab: () => {
      tabGone = true;
    },
    /** The person finished the vendor's sign-in: the route has recorded the account. */
    record: () => {
      recorded = true;
    },
    /** A fresh tab for the next press, as a browser opens one. */
    reopenTabs: () => {
      tabGone = false;
    },
    verifierCalls,
    connectBodies,
  };
}

const press = (card: ReturnType<typeof mounted>) =>
  fireEvent.click(card.view.getByRole("button", { name: /^Connect$/ }));

test("asks for the app by name, in the words the Bot used", async () => {
  const card = mounted();

  await waitFor(() =>
    expect(card.view.getByText(/Connect Notion/)).toBeTruthy(),
  );
  expect(
    card.view.getByText(/You have not connected your Notion account/),
  ).toBeTruthy();
});

test("sends the person to the vendor in another tab, never in this one", async () => {
  const card = mounted();
  const before = window.location.href;
  await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));

  press(card);

  await waitFor(() =>
    expect(card.sentTo).toContain("https://notion.test/consent"),
  );
  expect(window.location.href).toBe(before);
  expect(card.view.getByText(/Finish in the tab that opened/)).toBeTruthy();
});

/*
 * EMBEDDED IN ANOTHER APP'S PAGE, the card's tab is the one the sign-in runs in, so it asks to come
 * back to the page that closes it: OpenBot's own pages there need a session the person doesn't have.
 */
test("embedded, the card's connect asks to come back to a page that closes its tab", async () => {
  configureEmbed({
    apiBaseUrl: "https://openbot.example.com",
    getAssertion: async () => "assertion",
  });
  try {
    const card = mounted({ windowOffered: true });
    await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));

    press(card);

    await waitFor(() =>
      expect(card.sentTo).toContain("https://notion.test/consent"),
    );
    expect(card.connectBodies.at(-1)?.returnTo).toBe("window");
  } finally {
    resetEmbedForTests();
    resetConsentTabsForTests();
  }
});

test("claims the tab on the click itself, before the request that mints the url", async () => {
  /*
   * A browser only lets a page open a tab while a click is still recent — about five seconds in
   * Chrome. Opening after the request came back put that window at the mercy of how slow the
   * deployment was, and a blocked tab left the card telling somebody to finish in one that was
   * never there.
   */
  const card = mounted();
  await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));

  press(card);

  // Claimed synchronously: the count has already moved before anything is awaited.
  expect(card.tabsClaimed()).toBe(1);
  await waitFor(() =>
    expect(card.sentTo).toContain("https://notion.test/consent"),
  );
});

test("offers the link when the browser blocked the tab anyway", async () => {
  const card = mounted({ popupsAllowed: false });
  await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));

  press(card);

  const link = await waitFor(() =>
    card.view.getByRole("link", { name: /Open Notion's sign-in/ }),
  );
  expect(link.getAttribute("href")).toBe("https://notion.test/consent");
});

test("says where to type a key for an app that has no page to visit", async () => {
  const card = mounted({ answers: "fields" });
  await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));

  press(card);

  const link = await waitFor(() =>
    card.view.getByRole("link", { name: /Enter it on Notion's page/ }),
  );
  expect(link.getAttribute("href")).toBe("/connections/srv_notion");
  // The blank tab claimed on the click is let go rather than left sitting on about:blank.
  expect(card.tabsClosed()).toBe(1);
});

test("says connected when the press records an account the vendor already held", async () => {
  /*
   * The vendor refused a second link because it already held this person's account, and the route
   * recorded that account on the press. Read as "no url", the card told the person to type a key
   * for an app that had just been connected through a sign-in.
   */
  const card = mounted({ answers: "connected" });
  await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));

  press(card);

  await waitFor(() =>
    expect(card.view.getByText(/Notion is connected/)).toBeTruthy(),
  );
  expect(card.view.queryByText(/needs a key from you/)).toBeNull();
  // Nothing to visit: the claimed tab is let go without ever being pointed anywhere.
  expect(card.tabsClosed()).toBe(1);
  expect(card.sentTo).toEqual([]);
});

/*
 * An account connected reads again what it changed: the person's connections, the app's access and
 * what each Bot holds. It used to read every query on screen again, the Bots, the conversations and
 * the inbox among them, for one app.
 */
test("connecting reads the app's reads again, and leaves the Bots and conversations alone", async () => {
  const card = mounted({ answers: "connected" });
  await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));
  // A session that has seen the Bots, the conversations and the inbox, in both clients the card uses.
  const elsewhere = [
    ["agents", "list", { hidden: false }],
    ["channels", "list"],
    ["approvals"],
  ] as const;
  for (const client of [card.client, appQueryClient])
    for (const key of elsewhere) client.setQueryData(key, { read: 1 });

  press(card);

  await waitFor(() =>
    expect(card.view.getByText(/Notion is connected/)).toBeTruthy(),
  );
  for (const client of [card.client, appQueryClient]) {
    for (const key of elsewhere)
      expect(client.getQueryState(key)?.isInvalidated).toBe(false);
  }
  // What the press changed was read again.
  await waitFor(() =>
    expect(
      card.client
        .getQueryCache()
        .findAll({ queryKey: ["plugins", "connections"] })
        .some((query) => query.state.dataUpdateCount > 1),
    ).toBe(true),
  );
  appQueryClient.clear();
});

test("lets go of the claimed tab when connecting fails", async () => {
  const card = mounted({ answers: "failure" });
  await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));

  press(card);

  await waitFor(() => expect(card.tabsClosed()).toBe(1));
  // The tab was claimed and let go without ever being pointed at the vendor.
  expect(card.sentTo).toEqual([]);
  expect(card.view.getByText(/could not be connected/)).toBeTruthy();
});

test("says so once the account is actually listed, rather than once they return", async () => {
  const card = mounted({
    connections: [{ serverId: "srv_notion", holder: "person" }],
  });

  await waitFor(() =>
    expect(card.view.getByText(/Notion is connected/)).toBeTruthy(),
  );
  // No button to press any more: the next step is to ask the Bot again.
  expect(card.view.queryByRole("button", { name: /^Connect$/ })).toBeNull();
});

test("does not read a withdrawn credential as a connected account", async () => {
  /*
   * The row outlives the secret. Drawn over the "your access was withdrawn" refusal, a card
   * reading the row alone said the app was connected and removed the only way back.
   */
  const card = mounted({
    connections: [{ serverId: "srv_notion", holder: "person", revoked: true }],
  });

  await waitFor(() =>
    expect(card.view.getByRole("button", { name: /^Connect$/ })).toBeTruthy(),
  );
  expect(card.view.queryByText(/Notion is connected/)).toBeNull();
});

test("does not read a Shared app's deployment account as this person's", async () => {
  const card = mounted({
    connections: [{ serverId: "srv_notion", holder: "deployment" }],
  });

  await waitFor(() =>
    expect(card.view.getByRole("button", { name: /^Connect$/ })).toBeTruthy(),
  );
  expect(card.view.queryByText(/Notion is connected/)).toBeNull();
});

test("once connected in front of the person, the conversation carries on by itself, once", async () => {
  const asked: string[] = [];
  const card = mounted({ answers: "connected", asked });
  await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));

  press(card);

  await waitFor(() => expect(asked).toEqual([carryOnMessage("Notion")]));
  expect(card.view.getByText("Notion is connected.")).toBeTruthy();
  await settleReactWork();
  expect(asked).toHaveLength(1);
});

/*
 * OPENBOT DESKTOP'S WINDOW SENDS THE CONSENT TO THE PERSON'S BROWSER, which the OpenBot on this
 * computer does not admit as its person. Where each action is authorized on its own, the server holds
 * what that browser brought back for the window to finish at the verifier. The card must not move the
 * conversation to do it, so the window asks in the background once the person is back, and then reads
 * the connections again. In a browser the consent comes back to the verifier itself.
 */

/** Close the consent tab and come back to this one, until the card has stopped waiting. */
async function comeBack(card: ReturnType<typeof mounted>) {
  await waitFor(() =>
    expect(card.view.getByText(/Finish in the tab that opened/)).toBeTruthy(),
  );
  card.closeTab();
  await waitFor(
    () => {
      window.dispatchEvent(new Event("focus"));
      expect(card.view.queryByText(/Finish in the tab that opened/)).toBeNull();
    },
    { timeout: 3_000 },
  );
  await settleReactWork();
}

test("in OpenBot Desktop, coming back finishes a held consent in the background, once, and stays put", async () => {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async () => null,
    transformCallback: () => 0,
  };
  try {
    const card = mounted();
    const before = window.location.href;
    await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));
    press(card);

    await comeBack(card);

    expect(card.verifierCalls).toEqual([
      {
        credentials: "same-origin",
        // Followed, to read where the verifier sends the window, and whether it held anything.
        redirect: "follow",
        // Naming this app, what it understands and the device's zone, as every request to OpenBot does.
        headers: {
          [CLIENT_HEADER]: CLIENT_NAME,
          [CAPABILITIES_HEADER]: CAPABILITIES,
          [TIME_ZONE_HEADER]: deviceTimeZone() as string,
        },
      },
    ]);
    expect(window.location.href).toBe(before);
  } finally {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
  }
});

test("in a browser, coming back asks the verifier nothing", async () => {
  const card = mounted();
  await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));
  press(card);

  await comeBack(card);

  expect(card.verifierCalls).toEqual([]);
});

/*
 * A SIGN-IN THE APP REFUSED ON ITS OWN PAGE never strands the person. The app's page said no (they
 * declined, or their organization has to approve the app) and its words never reach this tab; the
 * tab is closed and the person comes back. Reported: the card silently went back to Connect and
 * the person started over from the beginning. It says the sign-in didn't finish, and Connect, one
 * press, starts it again from here.
 */
test("a sign-in tab closed without an account says it didn't finish, with Connect one press away", async () => {
  const card = mounted();
  await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));
  press(card);

  await comeBack(card);

  await waitFor(() =>
    expect(
      card.view.container.querySelector("[data-sign-in-unfinished]"),
    ).not.toBeNull(),
  );
  expect(
    card.view.container
      .querySelector("[data-sign-in-unfinished]")
      ?.getAttribute("role"),
  ).toBe("status");

  card.reopenTabs();
  press(card);

  await waitFor(() =>
    expect(
      card.sentTo.filter((url) => url === "https://notion.test/consent"),
    ).toHaveLength(2),
  );
  expect(
    card.view.container.querySelector("[data-sign-in-unfinished]"),
  ).toBeNull();
});

test("a sign-in that finished before the tab closed never says it didn't", async () => {
  const card = mounted();
  await waitFor(() => card.view.getByRole("button", { name: /^Connect$/ }));
  press(card);
  card.record();

  await comeBack(card);

  await waitFor(() =>
    expect(card.view.getByRole("status").textContent).toContain(
      "Notion is connected",
    ),
  );
  expect(
    card.view.container.querySelector("[data-sign-in-unfinished]"),
  ).toBeNull();
});
