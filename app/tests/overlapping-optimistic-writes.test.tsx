import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import {
  AppRequestRoutingSection,
  UpdateRoutingSection,
} from "@/components/settings/update-routing";
import type { NotificationSettings } from "@/lib/api/generated/model";
import { authKeys } from "@/lib/auth/queries";
import { botLifecycleKeys } from "@/lib/bot-lifecycle/queries";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import {
  NOTIFICATION_SETTINGS_PATH,
  TRANSPORTS_PATH,
} from "./notifications-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Two switches pressed one after the other are two writes on one read: Settings, Notifications draws
 * where updates go and where an admin hears about connector requests from the same notification
 * settings. Each press is drawn at once (`lib/optimistic.ts`). The server refusing one of them must
 * take back that press alone: putting back the whole read as it was before it turned the other
 * switch, which the server had taken, back as it was, until the next read.
 *
 * The same helper draws about 25 settings screens' switches, so this pins it through the one screen
 * where two sections share a read.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
afterEach(() => {
  cleanup();
  global.fetch = originalFetch;
  queryClient.clear();
});

const EVERY_TRANSPORT = ["push", "slack", "teams", "sms"];
/** Every way the server knows to tell an admin of a request; `all` counts each. */
const EVERY_CHANNEL = ["push", "email", "slack", "teams", "sms"];
/** Requests by every way but email. */
const EMAIL_OFF = ["push", "slack", "teams", "sms"];
/** The ways set up here, which the server offers. */
const OFFERED = [
  { id: "push", title: "Push" },
  { id: "email", title: "Email" },
  { id: "slack", title: "Slack" },
];

/** One request the test holds until it says whether the server takes it. */
type Held = { body: unknown; answer: (taken: boolean) => void };

/**
 * The server as it stores a person's notification settings: a PATCH with `routingChanges` turns the
 * named ways on or off in the route as stored now, a route with every way on is `all` again, and the
 * answer is the settings as stored. Each write waits until the test takes or refuses it; a refusal
 * is the API's problem answer. Reads wait while `reads` is held.
 */
function servingAsTheServer() {
  const stored: Record<string, string[] | "all"> = {
    progress: ["push"],
    decision: "all",
    question: "all",
    attention: "all",
    appAccessRequest: "all",
  };
  const writes: Held[] = [];
  const server = { stored, writes, reads: null as Promise<void> | null };
  const settings = () =>
    Response.json({
      routing: stored,
      appAccessRequestChannels: OFFERED,
    });
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    if (method === "GET") {
      if (server.reads) await server.reads;
      if (url.startsWith(TRANSPORTS_PATH))
        return Response.json({
          notificationTransports: EVERY_TRANSPORT.map((id) => ({
            id,
            title: id,
          })),
          nextCursor: null,
        });
      if (url === NOTIFICATION_SETTINGS_PATH) return settings();
      return Response.json({}, { status: 404 });
    }
    const body = JSON.parse(String(init?.body));
    const taken = await new Promise<boolean>((answer) =>
      writes.push({ body, answer }),
    );
    if (!taken)
      return Response.json(
        {
          type: "about:blank",
          title: "Forbidden",
          status: 403,
          detail: "That change can't be saved right now.",
        },
        {
          status: 403,
          headers: { "content-type": "application/problem+json" },
        },
      );
    for (const [kind, change] of Object.entries(
      (body.routingChanges ?? {}) as Record<
        string,
        { add?: string[]; remove?: string[] }
      >,
    )) {
      const every =
        kind === "appAccessRequest" ? EVERY_CHANNEL : EVERY_TRANSPORT;
      const route = stored[kind] ?? "all";
      const now = (route === "all" ? every : route)
        .filter((way) => !change.remove?.includes(way))
        .concat((change.add ?? []).filter((way) => !route.includes(way)));
      stored[kind] = every.every((way) => now.includes(way)) ? "all" : now;
    }
    return settings();
  }) as unknown as typeof fetch;
  return server;
}

/** An admin of a team organization, on a server that takes one way switched at a time. */
function openNotifications() {
  queryClient.setQueryData(authKeys.currentUser(), {
    id: "u_admin",
    email: "admin@example.test",
    role: "admin",
  });
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: false,
    edition: "team",
    listEntryChanges: true,
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <UpdateRoutingSection />
      <AppRequestRoutingSection />
    </QueryClientProvider>,
  );
}

/** Each kind's route as the read now holds it. */
const cached = (): Record<string, unknown> | undefined => ({
  ...queryClient.getQueryData<NotificationSettings>(botLifecycleKeys.routing)
    ?.routing,
});

const checked = (element: HTMLElement) => element.getAttribute("aria-checked");

/** A promise the test resolves itself, for holding the server's reads. */
function held() {
  let release = () => {};
  const until = new Promise<void>((resolve) => {
    release = resolve;
  });
  return { until, release };
}

test("a refused switch takes back only its own press: another the server took keeps its new value", async () => {
  const server = servingAsTheServer();
  const view = openNotifications();
  const sms = await view.findByRole("switch", { name: "Progress by SMS" });
  const email = await view.findByRole("switch", {
    name: "Someone requests a connector by Email",
  });
  expect(checked(email)).toBe("true");

  // Progress by SMS on, then requests by email off: two writes out on the one read.
  fireEvent.click(sms);
  await waitFor(() => expect(server.writes).toHaveLength(1));
  fireEvent.click(email);
  await waitFor(() => expect(server.writes).toHaveLength(2));
  expect(server.writes[1]?.body).toEqual({
    routingChanges: { appAccessRequest: { remove: ["email"] } },
  });

  // No read lands meanwhile: what the screen shows is what the writes drew.
  const reads = held();
  server.reads = reads.until;

  // The server takes the email switch. Its answer doesn't have the SMS press, still on its way,
  // and the SMS press stays drawn on it.
  server.writes[1]?.answer(true);
  // Only the SMS write is still out.
  await waitFor(() => expect(queryClient.isMutating()).toBe(1));
  expect(server.stored.appAccessRequest).toEqual(EMAIL_OFF);
  expect(cached()?.appAccessRequest).toEqual(EMAIL_OFF);
  expect(cached()?.progress).toEqual(["push", "sms"]);

  // The server refuses the SMS switch.
  server.writes[0]?.answer(false);
  expect(await view.findByRole("alert")).toBeTruthy();

  // Email stays off, on screen and in the read, and only SMS goes back.
  expect(
    checked(
      view.getByRole("switch", {
        name: "Someone requests a connector by Email",
      }),
    ),
  ).toBe("false");
  expect(cached()?.appAccessRequest).toEqual(EMAIL_OFF);
  expect(checked(view.getByRole("switch", { name: "Progress by SMS" }))).toBe(
    "false",
  );
  expect(cached()?.progress).toEqual(["push"]);
  reads.release();
});

test("a lone refused switch still goes back the moment the server refuses it", async () => {
  const server = servingAsTheServer();
  const view = openNotifications();
  const email = await view.findByRole("switch", {
    name: "Someone requests a connector by Email",
  });
  const reads = held();
  server.reads = reads.until;

  fireEvent.click(email);
  await waitFor(() => expect(server.writes).toHaveLength(1));
  expect(cached()?.appAccessRequest).toEqual(EMAIL_OFF);
  server.writes[0]?.answer(false);
  expect(await view.findByRole("alert")).toBeTruthy();

  // Back before any read: the read holds what it held before the press.
  expect(
    checked(
      view.getByRole("switch", {
        name: "Someone requests a connector by Email",
      }),
    ),
  ).toBe("true");
  expect(cached()?.appAccessRequest).toBe("all");
  expect(server.stored.appAccessRequest).toBe("all");
  reads.release();
});
