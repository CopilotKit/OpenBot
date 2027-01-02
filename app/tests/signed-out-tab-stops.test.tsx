import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { authKeys } from "@/lib/auth/queries";
import { onSignedOutFound } from "@/lib/auth/session-check";
import { useChannelEvents } from "@/lib/channels/use-channel-events";
import { useComputerControl } from "@/lib/computers/use-control";
import { meBody } from "./accounts-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A TAB SIGNED OUT ELSEWHERE STOPS ASKING. Cloud alert, 2 Dec 2026: one person's tab, signed out
 * since the afternoon, hammered OpenBot for hours and never told them.
 *
 * - The conversation events socket. A browser hides the 401 that refuses a WebSocket's upgrade and
 *   only says the socket closed, so it reconnected for ever, backing off to 30 seconds. Now a socket
 *   refused before it opens asks who is signed in, once; nobody, and it stops (and opens again once
 *   somebody is signed in), and the app is told so it can take the tab to signing in.
 * - The read of who has a Bot's computer's wheel took a 401 for a missed read and asked again every
 *   second or two. Now OpenBot's own 401 stops it, as a Bot that is gone does.
 *
 * Through the real hooks, against a server stand-in at the API's address that answers as OpenBot
 * does and counts what it was asked. The browser journey is in stay-signed-in-browser.test.tsx.
 */

// The organization the test preload works in.
const ORGANIZATION = "default";
const ME = `/api/v2/organizations/${ORGANIZATION}/people/me`;
const CONTROL = `/api/v2/organizations/${ORGANIZATION}/computers/bot_1/control`;

const originalFetch = globalThis.fetch;
type Globals = { WebSocket: typeof WebSocket };
const globals = globalThis as unknown as Globals;
let originalWebSocket: typeof WebSocket;

/** A socket the server refuses before it opens, as a browser reports it: a close, nothing else. */
class RefusedSocket extends EventTarget {
  static made = 0;
  readyState = 0;
  onclose: WebSocket["onclose"] = null;
  onerror: WebSocket["onerror"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onopen: WebSocket["onopen"] = null;
  constructor(readonly url: string) {
    super();
    RefusedSocket.made += 1;
    setTimeout(() => {
      this.readyState = 3;
      this.onclose?.call(
        this as unknown as WebSocket,
        new CloseEvent("close", { code: 1006 }),
      );
    }, 0);
  }
  close() {}
  send() {}
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:3010" });
  originalWebSocket = globals.WebSocket;
  globals.WebSocket = RefusedSocket as unknown as typeof WebSocket;
});
afterEach(() => {
  cleanup();
  globalThis.fetch = originalFetch;
  RefusedSocket.made = 0;
});
afterAll(async () => {
  await settleReactWork();
  globals.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
});

/** OpenBot's own 401, as every operation under /api/v2 refuses somebody signed out. */
function signedOut() {
  return Response.json(
    {
      type: "https://open.bot/errors/unauthenticated",
      title: "Authentication required.",
      status: 401,
      detail: "Authentication required.",
      code: "AUTH_UNAUTHENTICATED",
      category: "authentication",
      retryable: false,
    },
    { status: 401, headers: { "content-type": "application/problem+json" } },
  );
}

const HELD = {
  holder: "human",
  since: new Date(0).toISOString(),
  requested: false,
  transitioning: false,
  resumeSnapshotRequired: false,
  recoveryRequired: false,
};

type Server = {
  signedIn: boolean;
  asked: Map<string, number>;
  /** A gateway in front of OpenBot refusing every request with its own 401 (`gatewayRefusal`). */
  gateway?: () => Response;
};

/*
 * WHAT IS IN FRONT OF OPENBOT answers a 401 of its own, never OpenBot's: as each really sends it.
 * A company proxy's sign-in page (HTML); an identity-aware proxy on an API route, with no body
 * (oauth2-proxy); an API gateway's JSON with only a message (AWS API Gateway's default
 * UNAUTHORIZED response; Kong's key-auth, with its WWW-Authenticate).
 */
const GATEWAYS: Array<[string, () => Response]> = [
  [
    "a company proxy's sign-in page",
    () =>
      new Response("<html>Proxy sign-in</html>", {
        status: 401,
        headers: { "content-type": "text/html" },
      }),
  ],
  [
    "an identity-aware proxy's empty 401",
    () => new Response(null, { status: 401 }),
  ],
  [
    "AWS API Gateway's JSON 401",
    () => Response.json({ message: "Unauthorized" }, { status: 401 }),
  ],
  [
    "Kong's JSON 401",
    () =>
      Response.json(
        { message: "No API key found in request" },
        { status: 401, headers: { "WWW-Authenticate": 'Key realm="kong"' } },
      ),
  ],
];

/** The stand-in: who is signed in, the wheel, and a 404 for anything else. Counts every path. */
function serve(server: Server) {
  globalThis.fetch = (async (input: RequestInfo | URL) => {
    const path = new URL(String(input), "http://127.0.0.1:3010").pathname;
    server.asked.set(path, (server.asked.get(path) ?? 0) + 1);
    if (path.endsWith("/deployment")) return Response.json({ dataChanged: [] });
    if (server.gateway) return server.gateway();
    if (!server.signedIn) return signedOut();
    if (path === ME)
      return Response.json(meBody({ user: { id: "bea", name: "Bea" } }));
    if (path === CONTROL) return Response.json(HELD);
    return Response.json({ error: "not served" }, { status: 404 });
  }) as typeof fetch;
}

const count = (server: Server, path: string) => server.asked.get(path) ?? 0;

async function wait(ms: number) {
  await act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

function Events() {
  useChannelEvents();
  return null;
}

function tab(client: QueryClient) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <QueryClientProvider client={client}>
          <Events />
        </QueryClientProvider>
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return <RouterProvider router={router} />;
}

const client = () =>
  new QueryClient({ defaultOptions: { queries: { retry: false } } });

test("a socket refused before it opens, with nobody signed in, stops reconnecting and says so", async () => {
  const server: Server = { signedIn: false, asked: new Map() };
  serve(server);
  let found = 0;
  const stop = onSignedOutFound(() => {
    found += 1;
  });
  try {
    render(tab(client()));
    await waitFor(() => expect(found).toBe(1));
    expect(RefusedSocket.made).toBe(1);
    expect(count(server, ME)).toBe(1);

    // On main it reconnected after half a second, then one, two, four...: not once more here.
    await wait(3_000);
    expect(RefusedSocket.made).toBe(1);
    expect(count(server, ME)).toBe(1);
  } finally {
    stop();
  }
}, 10_000);

test("a socket refused while somebody is signed in goes on reconnecting, and asks again only seldom", async () => {
  const server: Server = { signedIn: true, asked: new Map() };
  serve(server);
  let found = 0;
  const stop = onSignedOutFound(() => {
    found += 1;
  });
  try {
    render(tab(client()));
    await wait(3_000);
    // A refusal that is not a sign-out (the server down, a proxy) is retried as before.
    expect(RefusedSocket.made).toBeGreaterThanOrEqual(3);
    // Who is signed in, asked once, not on every refusal.
    expect(count(server, ME)).toBe(1);
    expect(found).toBe(0);
  } finally {
    stop();
  }
}, 10_000);

test("a socket stopped for nobody signed in opens again once somebody signs in", async () => {
  const server: Server = { signedIn: false, asked: new Map() };
  serve(server);
  const queries = client();
  render(tab(queries));
  await waitFor(() => expect(count(server, ME)).toBe(1));
  await wait(1_000);
  expect(RefusedSocket.made).toBe(1);

  // Signed in again without the tab leaving (OpenBot Desktop renewed the sign-in): the gate's answer.
  server.signedIn = true;
  act(() => {
    queries.setQueryData(authKeys.currentUser(), {
      id: "bea",
      email: "bea@example.com",
      role: "member",
      onboarding: null,
    });
  });
  await waitFor(() => expect(RefusedSocket.made).toBeGreaterThanOrEqual(2));
}, 10_000);

/** What a view of the Bot's computer reads of the wheel. */
function Wheel({ seen }: { seen: Array<string | null> }) {
  const { control, problem } = useComputerControl("bot_1");
  seen.push(problem ?? control?.holder ?? null);
  return null;
}

test("the wheel's read stops on OpenBot's 401, says nothing is reconnecting, and asks who is signed in", async () => {
  const server: Server = { signedIn: true, asked: new Map() };
  serve(server);
  let found = 0;
  const stop = onSignedOutFound(() => {
    found += 1;
  });
  try {
    const seen: Array<string | null> = [];
    render(<Wheel seen={seen} />);
    await waitFor(() => expect(seen).toContain("human"));
    const before = count(server, CONTROL);

    server.signedIn = false;
    await wait(3_300);
    // The read that was refused, and none after it. On main it asked again every second.
    expect(count(server, CONTROL)).toBe(before + 1);
    expect(found).toBe(1);
    expect(seen.at(-1)).toBeNull();
    expect(seen.filter((said) => said?.startsWith("Reconnecting"))).toEqual([]);
  } finally {
    stop();
  }
}, 10_000);

for (const [gateway, refusal] of GATEWAYS) {
  test(`a 401 that is not OpenBot's (${gateway}) is still only a missed read of the wheel`, async () => {
    const server: Server = { signedIn: true, asked: new Map() };
    serve(server);
    let found = 0;
    const stop = onSignedOutFound(() => {
      found += 1;
    });
    try {
      const seen: Array<string | null> = [];
      render(<Wheel seen={seen} />);
      await waitFor(() => expect(seen).toContain("human"));
      const before = count(server, CONTROL);

      server.gateway = refusal;
      await wait(3_300);
      // Read again on its pace: the person is not known to be signed out.
      expect(count(server, CONTROL)).toBeGreaterThanOrEqual(before + 2);
      expect(found).toBe(0);
    } finally {
      stop();
    }
  }, 10_000);

  test(`a socket refused behind ${gateway} goes on reconnecting, and never says nobody is signed in`, async () => {
    const server: Server = { signedIn: true, asked: new Map() };
    server.gateway = refusal;
    serve(server);
    let found = 0;
    const stop = onSignedOutFound(() => {
      found += 1;
    });
    try {
      render(tab(client()));
      await wait(3_000);
      // Who is signed in was asked, and the gateway's 401 is no answer to it: the socket goes on.
      expect(count(server, ME)).toBeGreaterThanOrEqual(1);
      expect(RefusedSocket.made).toBeGreaterThanOrEqual(3);
      expect(found).toBe(0);
    } finally {
      stop();
    }
  }, 10_000);
}
