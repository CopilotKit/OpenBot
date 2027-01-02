import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RenewalNotices } from "@/components/auth/renewal-notices";
import { Toaster } from "@/components/ui/toast";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import {
  onRenewedInWindow,
  RENEWED_MARKER,
  renewalAddress,
  renewalDeps,
  sayRenewedInWindow,
  settleRenewal,
} from "@/lib/auth/renewal";
import { ClientError } from "@/lib/client";
import { queryClient as appQueries } from "@/query-client";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { inviteToOrganizationMutationOptions } from "@/lib/organizations/mutations";
import { settleReactWork } from "./settle-react-work";

/**
 * A hosted OpenBot's admin action whose proof from OpenBot by CopilotKit ran out: OpenBot refuses
 * it with 401 `HOSTED_SIGN_IN_RENEWAL_REQUIRED` and names where sign-in renews it
 * (`OpenBot-Sign-In`). None of it is ever taken for being signed out.
 *
 * The page never leaves by itself: it asks in place ("Confirm it's you"), the click opens
 * the sign-in in a window of its own, and once that window is back the invitation is sent again
 * where it was made, and its screen gets the answer, as Clerk's reverification retries the request.
 *
 * Driven through the app's own transport and mutations, with the server's answers as the API
 * writes them, and the browser's navigation, windows and storage stood in for.
 */

const PAGE = "http://openbot.test/settings/organization?tab=members";
const RENEWAL = {
  type: "https://open.bot/errors/hosted-sign-in-renewal-required",
  title: "Your sign-in needs renewing.",
  status: 401,
  detail: "Your sign-in needs renewing.",
  code: "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
  category: "auth",
  retryable: true,
  requestId: "req_example",
  traceId: "trace_example",
};

const originalFetch = globalThis.fetch;
const originalDeps = { ...renewalDeps };
let sentTo: string[];
let opened: string[];
let windowOpens: boolean;
let closedWindow: number;
let kept: Map<string, string>;
let originalOrganization: string | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: PAGE });
  originalOrganization = currentOrganizationId();
});
beforeEach(() => {
  sentTo = [];
  opened = [];
  windowOpens = true;
  closedWindow = 0;
  kept = new Map();
  renewalDeps.navigate = (address) => sentTo.push(address);
  renewalDeps.openWindow = (address) => {
    if (!windowOpens) return null;
    opened.push(address);
    return window;
  };
  renewalDeps.closeWindow = () => {
    closedWindow += 1;
  };
  renewalDeps.inWindow = () => false;
  renewalDeps.storage = () =>
    ({
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    }) as unknown as Storage;
  window.history.replaceState(null, "", PAGE);
  setCurrentOrganization("org_acme");
  globalThis.fetch = Object.assign(
    async () =>
      new Response(JSON.stringify(RENEWAL), {
        status: 401,
        headers: {
          "content-type": "application/problem+json",
          "OpenBot-Sign-In": "/api/auth/hosted/sign-in",
        },
      }),
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
});
afterEach(async () => {
  cleanup();
  // A renewal a test left on offer (its page "left" for the round trip) is not the next test's.
  settleRenewal(false);
  await settleReactWork();
  globalThis.fetch = originalFetch;
  Object.assign(renewalDeps, originalDeps);
});
afterAll(() => {
  setCurrentOrganization(originalOrganization);
  GlobalRegistrator.unregister();
});

const expected = (page: string, marker = "1") => {
  const back = new URL(page);
  back.searchParams.set(RENEWED_MARKER, marker);
  return `/api/auth/hosted/sign-in?returnTo=${encodeURIComponent(back.href)}`;
};

test("the renewal address is the sign-in OpenBot names, back to this page with the marker, and never another site", () => {
  expect(renewalAddress("/api/auth/hosted/sign-in", PAGE)).toBe(expected(PAGE));
  expect(renewalAddress("/api/auth/hosted/sign-in", PAGE, true)).toBe(
    expected(PAGE, "window"),
  );
  for (const named of [
    null,
    "https://elsewhere.test/sign-in",
    "//elsewhere.test",
  ])
    expect(renewalAddress(named, PAGE)).toBe(expected(PAGE));
});

test("a sign-in that needs renewing is never taken for being signed out", async () => {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const read = await queryClient.fetchQuery(currentUserQueryOptions()).then(
    (value) => ({ value }),
    (error: unknown) => ({ error }),
  );
  // Signed out reads as null; this is a failure the page goes on renewing from.
  expect(read).not.toEqual({ value: null });
  expect((read as { error: unknown }).error).toMatchObject({
    code: "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
  });
  expect(sentTo).toEqual([]);
});

/*
 * The OpenBot here keeps invitations as the API does: a write it has seen the key of is answered as
 * the same write again, never done twice.
 */
type Server = {
  proofValid: boolean;
  invitations: { id: string; email: string }[];
  /** The answer each Idempotency-Key was given, as the API keeps them. */
  answered: Map<string, unknown>;
  posts: { key: string | null }[];
};

const newServer = (): Server => ({
  proofValid: false,
  invitations: [],
  answered: new Map(),
  posts: [],
});

function hostedOpenBot(server: Server): typeof fetch {
  return Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), PAGE).pathname;
      const method = (init?.method ?? "GET").toUpperCase();
      if (
        path === "/api/v2/organizations/org_acme/invitations" &&
        method === "POST"
      ) {
        const key = new Headers(init?.headers).get("idempotency-key");
        server.posts.push({ key });
        if (!server.proofValid)
          return new Response(JSON.stringify(RENEWAL), {
            status: 401,
            headers: {
              "content-type": "application/problem+json",
              "OpenBot-Sign-In": "/api/auth/hosted/sign-in",
            },
          });
        const repeat = key ? server.answered.get(key) : undefined;
        if (repeat) return Response.json(repeat, { status: 201 });
        const { email } = JSON.parse(String(init?.body)) as { email: string };
        const invitation = {
          id: `inv_${server.invitations.length + 1}`,
          email,
          role: "member",
          status: "pending",
          invitedBy: { name: "Dana Fresh", email: "dana@example.com" },
          createdAt: "2026-11-20T09:00:00.000Z",
          expiresAt: "2026-11-27T09:00:00.000Z",
        };
        server.invitations.push({ id: invitation.id, email });
        const answer = { invitation, delivery: "emailed" };
        if (key) server.answered.set(key, answer);
        return Response.json(answer, { status: 201 });
      }
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
}

/** The page as the app draws it: its toasts, and the renewal's notices. */
function thePage() {
  return render(
    <>
      <Toaster />
      <RenewalNotices />
    </>,
  );
}

/** Invite, through the app's own mutation: its answer, or its failure, once it settles. */
function invite(server: Server) {
  globalThis.fetch = hostedOpenBot(server);
  const send = inviteToOrganizationMutationOptions(
    new QueryClient(),
  ).mutationFn;
  let settled: { value?: unknown; error?: unknown } | undefined;
  const sent = send?.(
    { organizationId: "org_acme", email: "kit@example.com", role: "member" },
    undefined as never,
  ).then(
    (value) => {
      settled = { value };
    },
    (error: unknown) => {
      settled = { error };
    },
  );
  return { sent, settled: () => settled };
}

/** The in-place offer's Continue, reachable as a person and a screen reader reach it. */
const continueButton = (view: ReturnType<typeof thePage>) =>
  view.findByRole("button", { name: "Continue" });

// Asked in place, renewed in a window of its own, and sent again where it was made:
// renewal-stays-on-page.test.tsx.

test("Cancel puts the offer aside: the invitation fails with the refusal it had, and the page still stays", async () => {
  const server = newServer();
  const view = thePage();
  const attempt = invite(server);
  await continueButton(view);

  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Cancel" }));
  await act(async () => {
    await attempt.sent;
  });
  expect(attempt.settled()?.error).toBeInstanceOf(ClientError);
  expect(attempt.settled()?.error).toMatchObject({
    code: "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
  });
  expect(sentTo).toEqual([]);
  expect(opened).toEqual([]);
  expect(server.invitations).toEqual([]);
});

test("the renewal's window, back signed in, tells the page that opened it and closes, and sends nothing itself", async () => {
  const heard: number[] = [];
  const stop = onRenewedInWindow(() => heard.push(1));
  const server = newServer();
  server.proofValid = true;
  globalThis.fetch = hostedOpenBot(server);
  // A copy of the opener's kept write, which a browser may give a window it opens.
  kept.set(
    "openbot-renewal-pending",
    JSON.stringify({
      path: "/api/v2/organizations/org_acme/invitations",
      method: "POST",
      headers: { "idempotency-key": "0123456789abcdef0123456789abcdef" },
      body: JSON.stringify({ email: "kit@example.com", role: "member" }),
    }),
  );
  try {
    window.history.replaceState(null, "", `${PAGE}&${RENEWED_MARKER}=window`);
    thePage();
    await waitFor(() => expect(heard).toEqual([1]));
    expect(closedWindow).toBe(1);
    await waitFor(() => expect(window.location.href).toBe(PAGE));
    await act(settleReactWork);
    expect(server.posts).toEqual([]);
  } finally {
    stop();
  }
});

test("another tab hears the window come back: it reads everything again, who is signed in included, and says nothing", async () => {
  const probe = ["renewal-probe"];
  appQueries.setQueryData(probe, 1);
  const view = thePage();
  await act(settleReactWork);
  // The window another tab opened, back signed in.
  sayRenewedInWindow();
  await waitFor(() =>
    expect(appQueries.getQueryState(probe)?.isInvalidated).toBe(true),
  );
  await act(settleReactWork);
  expect(view.queryByText(/signed in again/)).toBeNull();
  appQueries.removeQueries({ queryKey: probe });
});

test("back from the round trip, the marker comes off the address and the person is told they're signed in again", async () => {
  window.history.replaceState(null, "", `${PAGE}&${RENEWED_MARKER}=1`);
  const view = thePage();
  await view.findByText("You're signed in again.");
  await waitFor(() => expect(window.location.href).toBe(PAGE));
});

/**
 * Pop-ups blocked: the click on Continue takes the page itself through the hosted sign-in and back,
 * with the invitation kept, exactly as it was sent.
 */
async function inviteWithWindowBlocked(server: Server) {
  windowOpens = false;
  const view = thePage();
  invite(server);
  await userEvent.setup({ document }).click(await continueButton(view));
  expect(opened).toEqual([]);
  expect(sentTo).toEqual([expected(PAGE)]);
  // Kept for the way back, exactly as it was sent.
  expect(JSON.parse(kept.get("openbot-renewal-pending") ?? "null")).toEqual({
    path: "/api/v2/organizations/org_acme/invitations",
    method: "POST",
    headers: expect.objectContaining({
      "idempotency-key": server.posts[0]?.key,
    }),
    body: JSON.stringify({ email: "kit@example.com", role: "member" }),
  });
  cleanup();
}

/** Back from the hosted sign-in: the page as it opens with the marker on its address. */
function backFromTheRoundTrip() {
  window.history.replaceState(null, "", `${PAGE}&${RENEWED_MARKER}=1`);
  return thePage();
}

test("with its window blocked, an invitation refused for renewal is sent again on the way back, with the same Idempotency-Key, and lands exactly once", async () => {
  const server = newServer();
  await inviteWithWindowBlocked(server);

  // Through the hosted sign-in: the proof is renewed, and the page opens again.
  server.proofValid = true;
  const view = backFromTheRoundTrip();
  await view.findByText("You're signed in again, and that's done.");
  expect(server.invitations).toEqual([
    { id: "inv_1", email: "kit@example.com" },
  ]);
  expect(server.posts).toHaveLength(2);
  expect(server.posts[1]?.key).toBe(server.posts[0]?.key as string);
  expect(server.posts[0]?.key).toMatch(/^[0-9a-f]{32}$/);

  // Sent once: opening the page again sends nothing more.
  cleanup();
  backFromTheRoundTrip();
  await act(settleReactWork);
  expect(server.posts).toHaveLength(2);
});

test("a write that landed before the renewal is answered as a repeat when sent again, and still lands once", async () => {
  const server = newServer();
  await inviteWithWindowBlocked(server);
  // It landed after all (the refusal came back on another hop): the server already has its key.
  const key = server.posts[0]?.key as string;
  server.invitations.push({ id: "inv_1", email: "kit@example.com" });
  server.answered.set(key, {
    invitation: {
      id: "inv_1",
      email: "kit@example.com",
      role: "member",
      status: "pending",
      invitedBy: { name: "Dana Fresh", email: "dana@example.com" },
      createdAt: "2026-11-20T09:00:00.000Z",
      expiresAt: "2026-11-27T09:00:00.000Z",
    },
    delivery: "emailed",
  });
  server.proofValid = true;
  const view = backFromTheRoundTrip();
  await view.findByText("You're signed in again, and that's done.");
  expect(server.invitations).toHaveLength(1);
});
