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
import { act, cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { RenewalNotices } from "@/components/auth/renewal-notices";
import { Toaster } from "@/components/ui/toast";
import { RENEWED_MARKER, renewalDeps } from "@/lib/auth/renewal";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { inviteToOrganizationMutationOptions } from "@/lib/organizations/mutations";
import { settleReactWork } from "./settle-react-work";

/**
 * A SIGN-IN THAT NEEDS RENEWING NEVER SENDS THE PAGE AWAY.
 *
 * Seen on staging, 1 Jan 2027, in a real account: Invite sent the whole tab to the hosted sign-in
 * (the admin's hourly proof from OpenBot by CopilotKit had run out), which asked for a sign-in there,
 * and the person was left on a sign-in page with no invitation made. It read as being signed out.
 *
 * Now the page stays and asks in place, as Clerk's reverification does (a modal over the page, then
 * the request retried) and GitHub's sudo mode (the action goes on once confirmed): Continue opens the
 * hosted sign-in in a window of its own, and once that window is back signed in, the invitation is
 * sent again where it was made, with its own Idempotency-Key, and Invite gets the answer.
 *
 * Through the app's own transport, invite mutation and renewal notices, with the server's answers as
 * the API writes them. The browser's navigation and window are stood in for; the window's word back
 * is the app's own channel, as the renewal's window sends it.
 */

const PAGE = "http://openbot.test/settings/organization/invite";
const RENEWAL = {
  type: "https://open.bot/errors/hosted-sign-in-renewal-required",
  title: "Your sign-in needs renewing.",
  status: 401,
  detail: "Your sign-in needs renewing.",
  code: "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
};

const originalFetch = globalThis.fetch;
const originalDeps = { ...renewalDeps };
let sentTo: string[];
let opened: string[];
let proofValid: boolean;
let posts: (string | null)[];
let invitations: string[];
let kept: Map<string, string>;
let originalOrganization: string | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: PAGE });
  originalOrganization = currentOrganizationId();
});
beforeEach(() => {
  sentTo = [];
  opened = [];
  proofValid = false;
  posts = [];
  invitations = [];
  kept = new Map();
  Object.assign(renewalDeps, {
    navigate: (address: string) => sentTo.push(address),
    openWindow: (address: string) => {
      opened.push(address);
      return window;
    },
    closeWindow: () => undefined,
    inWindow: () => false,
    storage: () =>
      ({
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => kept.set(key, value),
        removeItem: (key: string) => kept.delete(key),
      }) as unknown as Storage,
  });
  window.history.replaceState(null, "", PAGE);
  setCurrentOrganization("org_acme");
  // The hosted OpenBot: an invitation is refused for renewal until the proof is renewed, and a
  // write whose Idempotency-Key it has seen is answered as the same write, never made twice.
  const answered = new Map<string, unknown>();
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = new URL(String(input), PAGE).pathname;
      if (
        path !== "/api/v2/organizations/org_acme/invitations" ||
        (init?.method ?? "GET").toUpperCase() !== "POST"
      )
        return Response.json({ error: "not served" }, { status: 404 });
      const key = new Headers(init?.headers).get("idempotency-key");
      posts.push(key);
      if (!proofValid)
        return new Response(JSON.stringify(RENEWAL), {
          status: 401,
          headers: {
            "content-type": "application/problem+json",
            "OpenBot-Sign-In": "/api/auth/hosted/sign-in",
          },
        });
      const repeat = key ? answered.get(key) : undefined;
      if (repeat) return Response.json(repeat, { status: 201 });
      const { email } = JSON.parse(String(init?.body)) as { email: string };
      invitations.push(email);
      const answer = {
        invitation: {
          id: `inv_${invitations.length}`,
          email,
          role: "member",
          status: "pending",
          invitedBy: { name: "Dana Fresh", email: "dana@example.com" },
          createdAt: "2026-11-20T09:00:00.000Z",
          expiresAt: "2026-11-27T09:00:00.000Z",
        },
        delivery: "emailed",
      };
      if (key) answered.set(key, answer);
      return Response.json(answer, { status: 201 });
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  globalThis.fetch = originalFetch;
  Object.assign(renewalDeps, originalDeps);
});
afterAll(() => {
  setCurrentOrganization(originalOrganization);
  GlobalRegistrator.unregister();
});

test("an invitation refused for renewal never sends the page away: it asks in place, the click opens the sign-in in a window, and the invitation is made where it was asked for, once", async () => {
  const view = render(
    <>
      <Toaster />
      <RenewalNotices />
    </>,
  );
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

  // Asked in place (the toast is still sliding in, so the tree has it hidden for now).
  const button = await view.findByRole("button", {
    name: "Continue",
    hidden: true,
  });
  // The page never left: leaving is what stranded the person on a sign-in page.
  expect(sentTo).toEqual([]);
  expect(window.location.href).toBe(PAGE);
  // Invite waits ("Inviting…") rather than failing.
  expect(settled).toBeUndefined();

  // Continue: the hosted sign-in in a window of its own, whose way back only says it's done.
  await userEvent.setup({ document }).click(button);
  expect(opened).toHaveLength(1);
  const back = new URL(
    new URL(opened[0] ?? "", PAGE).searchParams.get("returnTo") ?? "",
  );
  expect(back.pathname).toBe(new URL(PAGE).pathname);
  expect(back.searchParams.get(RENEWED_MARKER)).toBe("window");
  expect(sentTo).toEqual([]);

  // The window is back, signed in, and says so on the app's own channel.
  proofValid = true;
  await act(async () => {
    const channel = new BroadcastChannel("openbot-renewal");
    channel.postMessage("renewed");
    channel.close();
    await sent;
  });
  expect(settled?.value).toMatchObject({
    invitation: { email: "kit@example.com" },
    delivery: "emailed",
  });
  expect(invitations).toEqual(["kit@example.com"]);
  // Sent twice with one key: refused, then made.
  expect(posts).toHaveLength(2);
  expect(posts[1]).toBe(posts[0] as string);
  // Made where it was asked for: nothing is left kept for a round trip that never happened.
  expect(kept.has("openbot-renewal-pending")).toBe(false);
  expect(sentTo).toEqual([]);
});
