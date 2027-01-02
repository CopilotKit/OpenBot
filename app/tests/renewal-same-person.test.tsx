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
import { pagePerson } from "@/lib/auth/person-change";
import { authKeys } from "@/lib/auth/queries";
import {
  ANOTHER_PERSON_SAID,
  RENEWED_MARKER,
  renewalDeps,
} from "@/lib/auth/renewal";
import { askAgainAfterRenewal } from "@/lib/auth/window-renewal";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { inviteToOrganizationMutationOptions } from "@/lib/organizations/mutations";
import {
  EMBED_UNCONFIRMED_MESSAGE,
  embedSessionDeps,
} from "@/lib/embed/session";
import { forgetThePage } from "@/lib/page-memory";
import { resetPagePersonForTests } from "@/lib/page-person";
import { queryClient as appQueries } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * A RENEWAL SENDS AGAIN ONLY AS THE PERSON IT WAS FOR.
 *
 * The renewal's sign-in can end signed in as another account: a shared computer, or the wrong
 * account picked at the sign-in. The session is then theirs. Before, the last person's refused write
 * (an invitation, with the words they typed) was sent again under the next person's session, and
 * what they had typed was put back on the page for the next person.
 *
 * Now OpenBot is asked who is signed in before anything is sent again, on every way back: the
 * renewal's own window, the round trip when pop-ups are blocked, and OpenBot Desktop's window asking
 * again. Another person: the write is never sent, the typing is dropped, and the page says plainly
 * that a different account is signed in.
 *
 * Through the app's transport, invite mutation, renewal notices and its check of who is signed in,
 * with the server's answers as the API writes them. The browser's navigation and windows are stood in.
 */

const PAGE = "http://openbot.test/settings/organization/invite";
const RENEWAL = {
  type: "https://open.bot/errors/hosted-sign-in-renewal-required",
  title: "Your sign-in needs renewing.",
  status: 401,
  detail: "Your sign-in needs renewing.",
  code: "HOSTED_SIGN_IN_RENEWAL_REQUIRED",
};
const PEOPLE = {
  dana: { id: "person-dana", name: "Dana Fresh", email: "dana@example.com" },
  ben: { id: "person-ben", name: "Ben Other", email: "ben@example.com" },
};

const originalFetch = globalThis.fetch;
const originalDeps = { ...renewalDeps };
let sentTo: string[];
let popUpsBlocked: boolean;
let proofValid: boolean;
let signedIn: keyof typeof PEOPLE;
let whoAnswers: boolean;
let posts: number;
let invitations: string[];
let kept: Map<string, string>;
let originalOrganization: string | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: PAGE });
  originalOrganization = currentOrganizationId();
});
beforeEach(async () => {
  sentTo = [];
  popUpsBlocked = false;
  proofValid = false;
  signedIn = "dana";
  whoAnswers = true;
  posts = 0;
  invitations = [];
  kept = new Map();
  embedSessionDeps.retryDelayMs = 0;
  forgetThePage();
  resetPagePersonForTests();
  Object.assign(renewalDeps, {
    navigate: (address: string) => sentTo.push(address),
    openWindow: () => (popUpsBlocked ? null : window),
    closeWindow: () => undefined,
    inWindow: () => false,
    openInBrowser: async () => true,
    storage: () =>
      ({
        getItem: (key: string) => kept.get(key) ?? null,
        setItem: (key: string, value: string) => kept.set(key, value),
        removeItem: (key: string) => kept.delete(key),
      }) as unknown as Storage,
  });
  window.history.replaceState(null, "", PAGE);
  setCurrentOrganization("org_acme");
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL, init?: RequestInit) => {
      const request = input instanceof Request ? input : null;
      const path = new URL(request?.url ?? String(input), PAGE).pathname;
      const method = (request?.method ?? init?.method ?? "GET").toUpperCase();
      if (path === "/api/v2/organizations/org_acme/people/me" && !whoAnswers)
        return Response.json(
          { status: 503, code: "UNAVAILABLE", detail: "Try again." },
          {
            status: 503,
            headers: { "content-type": "application/problem+json" },
          },
        );
      if (path === "/api/v2/organizations/org_acme/people/me")
        return Response.json({
          person: {
            ...PEOPLE[signedIn],
            needsName: false,
            image: null,
            role: "admin",
            onboarding: null,
          },
          openbotVersion: null,
        });
      if (
        path !== "/api/v2/organizations/org_acme/invitations" ||
        method !== "POST"
      )
        return Response.json({ error: "not served" }, { status: 404 });
      posts += 1;
      if (!proofValid)
        return new Response(JSON.stringify(RENEWAL), {
          status: 401,
          headers: {
            "content-type": "application/problem+json",
            "OpenBot-Sign-In": "/api/auth/hosted/sign-in",
          },
        });
      const { email } = JSON.parse(String(init?.body)) as { email: string };
      invitations.push(email);
      return Response.json(
        {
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
        },
        { status: 201 },
      );
    },
    { preconnect: originalFetch.preconnect },
  ) as typeof fetch;
  // Dana is signed in on this page, as the signed-in gate answered.
  appQueries.setQueryData(authKeys.currentUser(), PEOPLE.dana);
  await waitFor(() => expect(pagePerson()).toBe("person-dana"));
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  appQueries.clear();
  globalThis.fetch = originalFetch;
  Object.assign(renewalDeps, originalDeps);
});
afterAll(() => {
  setCurrentOrganization(originalOrganization);
  GlobalRegistrator.unregister();
});

function Page() {
  return (
    <>
      <Toaster />
      <RenewalNotices />
      <input aria-label="Note" name="note" />
    </>
  );
}

/** Dana types a note beside Invite, and invites Kit: refused for renewal, the offer in place. */
async function danaInvites() {
  const view = render(<Page />);
  const user = userEvent.setup({ document });
  await user.type(view.getByRole("textbox", { name: "Note" }), "Dana's note");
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
  const button = await view.findByRole("button", { name: "Continue" });
  await user.click(button);
  return { view, sent, settled: () => settled };
}

/** The renewal's own window is back signed in, and says so on the app's own channel. */
async function windowSaysRenewed(sent: Promise<void> | undefined) {
  proofValid = true;
  await act(async () => {
    const channel = new BroadcastChannel("openbot-renewal");
    channel.postMessage("renewed");
    channel.close();
    await sent;
  });
}

/** The page back from the round trip: loaded afresh, knowing nobody yet. */
async function backFromTheTrip() {
  cleanup();
  forgetThePage();
  resetPagePersonForTests();
  appQueries.clear();
  proofValid = true;
  window.history.replaceState(null, "", `${PAGE}?${RENEWED_MARKER}=1`);
  return render(<Page />);
}

test("the renewal's window signed in as someone else: the invitation is never sent as them, the page opens afresh and says a different account is signed in", async () => {
  const { sent, settled } = await danaInvites();
  signedIn = "ben";
  await windowSaysRenewed(sent);

  // Refused once, for renewal, and never sent again under Ben's session.
  expect(posts).toBe(1);
  expect(invitations).toEqual([]);
  expect((settled()?.error as Error | undefined)?.message).toBe(
    ANOTHER_PERSON_SAID,
  );
  // Dana's screen, with what she typed on it, goes: the page opens afresh at the start.
  expect(sentTo).toEqual(["/"]);
  expect(kept.has("openbot-renewal-pending")).toBe(false);

  // There it says why, once.
  cleanup();
  window.history.replaceState(null, "", "http://openbot.test/");
  const fresh = render(<Page />);
  expect(await fresh.findByText(ANOTHER_PERSON_SAID)).toBeTruthy();
});

test("the renewal's window signed in as the same person: the invitation is sent again once, and the page stays", async () => {
  const { sent, settled } = await danaInvites();
  await windowSaysRenewed(sent);

  expect(settled()?.value).toMatchObject({
    invitation: { email: "kit@example.com" },
  });
  expect(posts).toBe(2);
  expect(invitations).toEqual(["kit@example.com"]);
  expect(sentTo).toEqual([]);
});

test("back from the round trip (pop-ups blocked) as someone else: the invitation is never sent, the typing is not put back, and the page says a different account is signed in", async () => {
  popUpsBlocked = true;
  await danaInvites();
  expect(sentTo).toHaveLength(1);
  expect(kept.has("openbot-renewal-pending")).toBe(true);
  expect(kept.has("openbot-renewal-typing")).toBe(true);

  signedIn = "ben";
  const back = await backFromTheTrip();
  expect(await back.findByText(ANOTHER_PERSON_SAID)).toBeTruthy();
  expect(posts).toBe(1);
  expect(invitations).toEqual([]);
  expect(
    (back.getByRole("textbox", { name: "Note" }) as HTMLInputElement).value,
  ).toBe("");
  expect(kept.has("openbot-renewal-pending")).toBe(false);
  expect(kept.has("openbot-renewal-typing")).toBe(false);
});

test("back from the round trip (pop-ups blocked) as the same person: the invitation is sent once and the typing is put back", async () => {
  popUpsBlocked = true;
  await danaInvites();

  const back = await backFromTheTrip();
  expect(
    await back.findByText("You're signed in again, and that's done."),
  ).toBeTruthy();
  expect(posts).toBe(2);
  expect(invitations).toEqual(["kit@example.com"]);
  await waitFor(() =>
    expect(
      (back.getByRole("textbox", { name: "Note" }) as HTMLInputElement).value,
    ).toBe("Dana's note"),
  );
});

test("the renewal's window back when OpenBot can't say who is signed in: nothing is sent, and the page never says it's signed in again", async () => {
  const { view, sent, settled } = await danaInvites();
  whoAnswers = false;
  await windowSaysRenewed(sent);

  expect(posts).toBe(1);
  expect(invitations).toEqual([]);
  expect((settled()?.error as Error | undefined)?.name).toBe("NotSentError");
  expect(await view.findByText(EMBED_UNCONFIRMED_MESSAGE)).toBeTruthy();
  expect(view.queryByText(/signed in again/)).toBeNull();
  // The page stays where it was: it may well be Dana's still.
  expect(sentTo).toEqual([]);
});

test("back from the round trip when OpenBot can't say who is signed in: nothing is sent and nothing is put back, and the write is kept for a later try", async () => {
  popUpsBlocked = true;
  await danaInvites();

  whoAnswers = false;
  const back = await backFromTheTrip();
  expect(await back.findByText(EMBED_UNCONFIRMED_MESSAGE)).toBeTruthy();
  expect(posts).toBe(1);
  expect(invitations).toEqual([]);
  expect(
    (back.getByRole("textbox", { name: "Note" }) as HTMLInputElement).value,
  ).toBe("");
  // Not dropped on a guess: it may well be Dana's still.
  expect(kept.has("openbot-renewal-pending")).toBe(true);
});

test("OpenBot Desktop's window asking again after the browser signed in someone else: the invitation is never sent, and the window opens afresh", async () => {
  Object.assign(renewalDeps, { inWindow: () => true });
  const send = inviteToOrganizationMutationOptions(
    new QueryClient(),
  ).mutationFn;
  await send?.(
    { organizationId: "org_acme", email: "kit@example.com", role: "member" },
    undefined as never,
  ).catch(() => undefined);
  await waitFor(() => expect(kept.has("openbot-renewal-person")).toBe(true));

  proofValid = true;
  signedIn = "ben";
  expect(await askAgainAfterRenewal(appQueries)).toEqual({
    renewed: true,
    another: true,
  });
  expect(posts).toBe(1);
  expect(invitations).toEqual([]);
  expect(sentTo).toEqual(["/"]);
});
