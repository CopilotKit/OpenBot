import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  MutationObserver,
  QueryClient,
  QueryObserver,
} from "@tanstack/react-query";
import { waitFor } from "@testing-library/react";
import { connectAccountMutationOptions } from "@/lib/plugins/mutations";
import { connectionsQueryOptions } from "@/lib/plugins/queries";
import { answerAppsApi } from "./apps-api";
import {
  confirmationResponse,
  connectionPage,
  connectionsCall,
  startResponse,
} from "./connections-api";

/**
 * A consent started anywhere in OpenBot Desktop's window is confirmed when the window is back in front.
 *
 * The window sends the app's sign-in to the person's default browser, and that browser comes back to
 * `/desktop-return`, which asks the API nothing. So the window confirms the account itself once it has
 * the focus again, whichever screen it is on: Connections, Browse apps, a conversation. Before this,
 * only the account's own page did, and every list went on saying "Not connected" until somebody
 * opened it. Driven through the connect press a list makes, with a list of connections being read.
 */

const realFetch = globalThis.fetch;
const CONSENT_URL = "https://accounts.example.com/consent?flow=gmail";

beforeAll(() => GlobalRegistrator.register({ url: "http://127.0.0.1:57221/" }));
afterEach(() => {
  globalThis.fetch = realFetch;
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});
afterAll(() => GlobalRegistrator.unregister());

function inDesktopWindow() {
  (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {
    invoke: async () => null,
    transformCallback: () => 0,
  };
}

/**
 * A deployment where Gmail, from the directory, is consented to: the connect press answers the
 * consent page, and the confirm records the account (the app says yes), so the connections read lists
 * it from then on.
 *
 * Notion is an app OpenBot signs the person in to itself, as the server does: its sign-in page
 * records the connection before the person is back, and a confirm of it is refused, because there is
 * no broker account to ask about.
 */
function deployment(options: { authorizesPerAction?: boolean } = {}) {
  const server = {
    confirms: [] as string[],
    refused: [] as string[],
    recorded: [] as string[],
    /** Whether the person has finished the sign-in in their browser: until then the vendor says no. */
    finished: true,
  };
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const call = connectionsCall(input, init);
    if (call?.operation === "list")
      return connectionPage(server.recorded.map((serverId) => ({ serverId })));
    if (call?.operation === "connect") {
      // OpenBot's own sign-in page records an app it signs the person in to as they finish there.
      if (call.appId === "notion") server.recorded.push("notion");
      return startResponse({ authorizationUrl: CONSENT_URL });
    }
    if (call?.operation === "confirm") {
      if (call.appId === "notion") {
        server.refused.push("notion");
        return new Response(
          JSON.stringify({
            type: "https://open.bot/errors/invalid-argument",
            title: "Invalid argument.",
            status: 400,
            detail: "That app doesn't connect this way.",
            code: "INVALID_ARGUMENT",
          }),
          {
            status: 400,
            headers: { "content-type": "application/problem+json" },
          },
        );
      }
      server.confirms.push(call.appId ?? "");
      if (!server.finished) return confirmationResponse(false);
      server.recorded.push(call.appId ?? "");
      return confirmationResponse(true);
    }
    const apps = answerAppsApi(input, init, {
      composioConfigured: true,
      authorizesPerAction: options.authorizesPerAction ?? false,
      provider: options.authorizesPerAction ? "arcade" : "composio",
      servers: [
        {
          id: "gmail",
          title: "Gmail",
          url: "composio://gmail",
          provenance: "composio",
          authScheme: "OAUTH2",
        },
        {
          id: "notion",
          title: "Notion",
          url: "https://mcp.notion.com/mcp",
          provenance: "first-party",
          signIn: true,
        },
      ],
    });
    if (apps) return apps;
    return new Response(null, { status: 404 });
  }) as typeof fetch;
  return server;
}

/** A list of the person's connections on screen, and a Connect pressed from it. */
async function connectFromAList(app = "gmail") {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const list = new QueryObserver(client, connectionsQueryOptions());
  const stop = list.subscribe(() => undefined);
  await waitFor(() =>
    expect(list.getCurrentResult().data?.connections).toEqual([]),
  );
  const start = await new MutationObserver(
    client,
    connectAccountMutationOptions("settings"),
  ).mutate(app);
  expect(start).toEqual({ authorizationUrl: CONSENT_URL });
  const listed = () =>
    (list.getCurrentResult().data?.connections ?? []).map(
      (row) => row.serverId,
    );
  return { listed, stop };
}

/** Long enough for anything a focus started to have finished. */
const settle = () => new Promise((resolve) => setTimeout(resolve, 50));

test("in the Desktop window, a connect started from a list is confirmed once the window is back, and the list shows it", async () => {
  inDesktopWindow();
  const server = deployment();
  const { listed, stop } = await connectFromAList();
  try {
    // Nothing is asked while the person is still in their browser.
    await settle();
    expect(server.confirms).toEqual([]);

    window.dispatchEvent(new Event("focus"));

    await waitFor(() => expect(server.confirms).toEqual(["gmail"]));
    await waitFor(() => expect(listed()).toEqual(["gmail"]));

    // Once per consent: a later focus asks nothing more.
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(server.confirms).toEqual(["gmail"]);
    expect(server.refused).toEqual([]);
  } finally {
    stop();
  }
});

/*
 * Found in dogfooding, 8 Dec: Jerel connected Slack from a Bot's card in OpenBot Desktop, looked
 * back at the window while he was still signing in, then finished in the browser and was sent back.
 * The window had asked once, on that first look, been told not yet, and asked nothing when he really
 * came back: Slack's account sat unrecorded and the card asked him to connect it again.
 */
test("in the Desktop window, a return before the sign-in is finished does not end it: the next return confirms it", async () => {
  inDesktopWindow();
  const server = deployment();
  server.finished = false;
  const { listed, stop } = await connectFromAList();
  try {
    // Back in the window mid-sign-in: the vendor has nothing yet.
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(server.confirms).toEqual(["gmail"]));
    await settle();
    expect(listed()).toEqual([]);

    // Finished in the browser, and sent back to the window.
    server.finished = true;
    window.dispatchEvent(new Event("focus"));
    await waitFor(() => expect(server.confirms).toEqual(["gmail", "gmail"]));
    await waitFor(() => expect(listed()).toEqual(["gmail"]));

    // Connected now: a later return asks nothing more.
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(server.confirms).toEqual(["gmail", "gmail"]);
  } finally {
    stop();
  }
});

/*
 * Found on OpenBot Cloud, 30 Nov: every sign-in to an app OpenBot signs the person in to itself
 * (Neon, Notion, Vercel, Clay and others) was followed by a confirm the server refused with a 400,
 * though each had connected. Current Desktop sent it as well as older ones.
 */
test("in the Desktop window, an app OpenBot signs the person in to itself is not confirmed, and the list shows it", async () => {
  inDesktopWindow();
  const server = deployment();
  const { listed, stop } = await connectFromAList("notion");
  try {
    window.dispatchEvent(new Event("focus"));
    // The lists are read again, and say it is connected.
    await waitFor(() => expect(listed()).toEqual(["notion"]));
    await settle();
    expect(server.refused).toEqual([]);
    expect(server.confirms).toEqual([]);
  } finally {
    stop();
  }
});

test("in a browser, coming back to the window confirms nothing: the consent comes back to its own page", async () => {
  const server = deployment();
  const { stop } = await connectFromAList();
  try {
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(server.confirms).toEqual([]);
  } finally {
    stop();
  }
});

test("where each action is authorized on its own, the window leaves the consent to the verifier", async () => {
  inDesktopWindow();
  const server = deployment({ authorizesPerAction: true });
  const { stop } = await connectFromAList();
  try {
    window.dispatchEvent(new Event("focus"));
    await settle();
    expect(server.confirms).toEqual([]);
  } finally {
    stop();
  }
});
