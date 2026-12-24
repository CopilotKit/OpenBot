import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  CHANNEL_SETUP_DOCS,
  UpdateRoutingSection,
} from "@/components/settings/update-routing";
import { authKeys } from "@/lib/auth/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import {
  NOTIFICATION_SETTINGS_PATH,
  notificationsResponse,
  TRANSPORTS_PATH,
} from "./notifications-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Where updates go, now in Settings: one decision for all of a person's Bots, so it is no longer
 * repeated on every Bot's page.
 */

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

const ADMIN = { role: "admin", localEvaluation: false };
const writes: { request: string; body: unknown }[] = [];
const everyKind = {
  progress: ["push"],
  decision: "all",
  question: "all",
  attention: "all",
};
const everyChannel = {
  slack: true,
  teams: true,
  telegram: true,
  sms: true,
  push: true,
};
let routing: Record<string, unknown> = everyKind;
let available: Record<string, boolean> = everyChannel;
afterEach(() => {
  routing = everyKind;
  available = everyChannel;
});
function serving() {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      writes.push({
        request: `${method} ${String(input)}`,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      return Response.json({ ok: true });
    }
    // Every channel set up unless a case says otherwise, so each switch reflects the person's preference.
    if (String(input).startsWith(TRANSPORTS_PATH))
      return notificationsResponse("GET", String(input), {
        available,
      }) as Response;
    return Response.json({ routing });
  }) as unknown as typeof fetch;
}

test("switching a transport on for one kind of update saves that kind's transports", async () => {
  serving();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <UpdateRoutingSection />
    </QueryClientProvider>,
  );
  fireEvent.click(await view.findByRole("switch", { name: "Progress by SMS" }));
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    request: `PATCH ${NOTIFICATION_SETTINGS_PATH}`,
    body: { routing: { progress: ["push", "sms"] } },
  });
});

test("pings get their own row, Something needs you", async () => {
  routing = {
    progress: ["push"],
    decision: "all",
    question: "all",
    attention: ["push", "slack"],
  };
  serving();
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const view = render(
    <QueryClientProvider client={client}>
      <UpdateRoutingSection />
    </QueryClientProvider>,
  );
  expect(await view.findByText("Something needs you")).toBeTruthy();
  const sms = view.getByRole("switch", { name: "Something needs you by SMS" });
  expect(sms.getAttribute("aria-checked")).toBe("false");
  fireEvent.click(sms);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    request: `PATCH ${NOTIFICATION_SETTINGS_PATH}`,
    body: { routing: { attention: ["push", "slack", "sms"] } },
  });
});

/** Who is looking: an admin, or someone running OpenBot themselves, can set channels up; anyone else can't. */
function draw(who: { role: string; localEvaluation: boolean } = ADMIN) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(authKeys.currentUser(), { role: who.role });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: who.localEvaluation,
    edition: "team",
  });
  return render(
    <QueryClientProvider client={client}>
      <UpdateRoutingSection />
    </QueryClientProvider>,
  );
}

test("only channels that are set up get a switch, and a save keeps the others as they were", async () => {
  available = {
    slack: true,
    teams: false,
    telegram: false,
    sms: false,
    push: true,
  };
  routing = { ...everyKind, progress: ["push", "sms"] };
  serving();
  const view = draw();
  const slack = await view.findByRole("switch", { name: "Progress by Slack" });
  expect(view.queryByRole("switch", { name: "Progress by SMS" })).toBeNull();
  expect(view.queryByText("Microsoft Teams")).toBeNull();
  expect(view.queryByText("Not set up")).toBeNull();
  fireEvent.click(slack);
  await waitFor(() => expect(writes).toHaveLength(1));
  // SMS is not set up and has no switch, but the person's choice for it is still saved as it was.
  expect(writes[0]).toEqual({
    request: `PATCH ${NOTIFICATION_SETTINGS_PATH}`,
    body: { routing: { progress: ["push", "slack", "sms"] } },
  });
});

test("with no channel set up, it says updates stay in OpenBot, and whoever can set them up gets the way to", async () => {
  available = {
    slack: false,
    teams: false,
    telegram: false,
    sms: false,
    push: false,
  };
  serving();
  const view = draw(ADMIN);
  expect(await view.findByText("Updates stay in OpenBot")).toBeTruthy();
  expect(view.queryAllByRole("switch")).toHaveLength(0);
  expect(
    view.getByText(
      "Push, Slack, Microsoft Teams, Telegram and text messages show up here once they're set up where OpenBot runs.",
    ),
  ).toBeTruthy();
  const how = view.getByRole("link", { name: "How to set them up" });
  expect(how.getAttribute("href")).toBe(CHANNEL_SETUP_DOCS);
  expect(how.getAttribute("target")).toBe("_blank");
});

test("the section asks where updates go only above switches to choose with", async () => {
  const ASK = /Every update also stays in OpenBot/;
  available = {
    slack: false,
    teams: false,
    telegram: false,
    sms: false,
    push: false,
  };
  serving();
  const empty = draw(ADMIN);
  expect(await empty.findByText("Updates stay in OpenBot")).toBeTruthy();
  expect(empty.queryByText(ASK)).toBeNull();
  cleanup();
  available = everyChannel;
  serving();
  const choosing = draw(ADMIN);
  await choosing.findByRole("switch", { name: "Progress by Slack" });
  expect(choosing.getByText(ASK)).toBeTruthy();
});

test("in OpenBot Desktop, where these channels can't reach anyone, it says so and links no setup docs", async () => {
  // What the Desktop window injects (`desktopShell`): the page is inside OpenBot Desktop.
  const shell = window as { __TAURI_INTERNALS__?: unknown };
  shell.__TAURI_INTERNALS__ = {
    invoke: async () => undefined,
    transformCallback: () => 0,
  };
  try {
    available = {
      slack: false,
      teams: false,
      telegram: false,
      sms: false,
      push: false,
    };
    serving();
    const view = draw({ role: "member", localEvaluation: true });
    expect(
      await view.findByText(
        "Push, Slack, Microsoft Teams, Telegram and text messages need OpenBot running on a server.",
      ),
    ).toBeTruthy();
    expect(view.queryByRole("link", { name: "How to set them up" })).toBeNull();
  } finally {
    delete shell.__TAURI_INTERNALS__;
  }
});

/** Every way a kind of update can go, as the server knows them. */
const EVERY_TRANSPORT = ["push", "slack", "teams", "sms"];

/**
 * The server as it stores a person's routing: `routing` sets a kind's whole route, `routingChanges`
 * turns single ways on or off in the route as stored now, an `all` route counting every way, and a
 * route with every way on is `all` again.
 */
function servingAsTheServer(stored: Record<string, string[] | "all">) {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      const body = JSON.parse(String(init?.body));
      writes.push({ request: `${method} ${String(input)}`, body });
      Object.assign(stored, body.routing ?? {});
      for (const [kind, change] of Object.entries(
        (body.routingChanges ?? {}) as Record<
          string,
          { add?: string[]; remove?: string[] }
        >,
      )) {
        const route = stored[kind] ?? "all";
        const now = (route === "all" ? EVERY_TRANSPORT : route)
          .filter((way) => !change.remove?.includes(way))
          .concat((change.add ?? []).filter((way) => !route.includes(way)));
        stored[kind] = EVERY_TRANSPORT.every((way) => now.includes(way))
          ? "all"
          : now;
      }
      return Response.json({ routing: stored, appAccessRequestChannels: [] });
    }
    if (String(input).startsWith(TRANSPORTS_PATH))
      return notificationsResponse("GET", String(input), {
        available,
      }) as Response;
    return Response.json({ routing: stored, appAccessRequestChannels: [] });
  }) as unknown as typeof fetch;
}

/*
 * THE LOST UPDATE. A switch sent its kind's whole route as this screen last read it, so a way turned
 * on from another device in the meantime was turned off again by a switch that never touched it.
 * Now only the way switched goes, and the server turns it on in the route it holds.
 */
test("a way turned on from another device stays on when a switch here turns on another", async () => {
  const stored: Record<string, string[] | "all"> = { ...everyKind } as never;
  servingAsTheServer(stored);
  // The app's own client, which the switches' writes ask what the server takes.
  const client = queryClient;
  client.clear();
  client.setQueryData(authKeys.currentUser(), { role: "admin" });
  client.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    listEntryChanges: true,
  });
  const view = render(
    <QueryClientProvider client={client}>
      <UpdateRoutingSection />
    </QueryClientProvider>,
  );
  const sms = await view.findByRole("switch", { name: "Progress by SMS" });
  // On another device, Slack is turned on for progress; this screen hasn't read it again yet.
  stored.progress = ["push", "slack"];

  fireEvent.click(sms);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]?.body).toEqual({
    routingChanges: { progress: { add: ["sms"] } },
  });
  expect(stored.progress).toEqual(["push", "slack", "sms"]);
  client.clear();
});

test("someone running OpenBot on their own computer gets the way to set channels up too", async () => {
  available = {
    slack: false,
    teams: false,
    telegram: false,
    sms: false,
    push: false,
  };
  serving();
  const view = draw({ role: "member", localEvaluation: true });
  expect(
    await view.findByRole("link", { name: "How to set them up" }),
  ).toBeTruthy();
});

test("a member who can't set channels up is told their admin does, with no link", async () => {
  available = {
    slack: false,
    teams: false,
    telegram: false,
    sms: false,
    push: false,
  };
  serving();
  const view = draw({ role: "member", localEvaluation: false });
  expect(
    await view.findByText(
      "Push, Slack, Microsoft Teams, Telegram and text messages aren't available on this OpenBot yet.",
    ),
  ).toBeTruthy();
  expect(view.queryByRole("link", { name: "How to set them up" })).toBeNull();
});
