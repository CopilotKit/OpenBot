import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClient,
  QueryClientProvider,
  useMutation,
} from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useId, useRef } from "react";
import { RenewalNotices } from "@/components/auth/renewal-notices";
import { Input } from "@/components/ui/input";
import { Toaster } from "@/components/ui/toast";
import { KEPT_TYPING } from "@/lib/auth/kept-typing";
import { RENEWED_MARKER, renewalDeps, settleRenewal } from "@/lib/auth/renewal";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { inviteToOrganizationMutationOptions } from "@/lib/organizations/mutations";
import { settleReactWork } from "./settle-react-work";

/**
 * A HOSTED SIGN-IN RENEWAL KEEPS WHAT THE PERSON TYPED. The page stays and renews in a window of
 * its own; where that window is blocked, the round trip leaves the page and opens it again from
 * nothing, so text typed into its fields and not saved was gone. Now it is kept for the
 * trip and put back into the same fields, as WCAG 2.2.5 (Re-authenticating) asks. Not kept: a
 * password, a field nobody typed into, and what the refused write itself carries, which is sent again
 * on its own and would otherwise come back typed after it was saved.
 *
 * Driven through the app's own transport and invite mutation, its `Input`, and its `RenewalNotices`;
 * the server's answers as the API writes them, and the browser's navigation and tab storage stood in
 * for. Fields are found again by what names them to a person: an aria-label, a label tied to React's
 * own generated id, a placeholder. That a page's React state hears what is put back is shown in a real
 * browser (renewal-keeps-typing-browser.test.tsx): React here never takes an input event for typing.
 * The texts are as long as the fields take, in Japanese, Arabic and with an emoji: never a toy.
 */

const PAGE = "http://openbot.test/settings/organization";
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

/** As long as each field takes, in scripts that encode long. */
const SEARCH = "山田太郎さんのチームの🚚配送担当者".repeat(20).slice(0, 200);
const NOTE = "مرحبا بالفريق، هذه ملاحظة طويلة عن الدعوة "
  .repeat(30)
  .slice(0, 1000);
const EMAIL = "kit.tanaka@acme-freight.example";
const PASSWORD = "correct horse battery staple";

const originalFetch = globalThis.fetch;
const originalDeps = { ...renewalDeps };
const queryClient = new QueryClient();
let kept: Map<string, string>;
let sentTo: string[];
let proofValid: boolean;
let invitations: string[];

beforeAll(() => {
  GlobalRegistrator.register({ url: PAGE });
});
beforeEach(() => {
  kept = new Map();
  sentTo = [];
  proofValid = false;
  invitations = [];
  renewalDeps.navigate = (address) => sentTo.push(address);
  // A browser tab whose pop-ups are blocked: the renewal's own window doesn't open.
  renewalDeps.openWindow = () => null;
  renewalDeps.inWindow = () => false;
  renewalDeps.now = () => 1_800_000_000_000;
  renewalDeps.storage = () =>
    ({
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => kept.set(key, value),
      removeItem: (key: string) => kept.delete(key),
    }) as unknown as Storage;
  window.history.replaceState(null, "", PAGE);
  setCurrentOrganization("org_acme");
  globalThis.fetch = Object.assign(
    async (_input: RequestInfo | URL, init?: RequestInit) => {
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
});
afterEach(async () => {
  cleanup();
  // The invitation left waiting when the page "left" for the round trip is not the next test's.
  settleRenewal(false);
  await settleReactWork();
  globalThis.fetch = originalFetch;
  Object.assign(renewalDeps, originalDeps);
});
afterAll(() => {
  GlobalRegistrator.unregister();
});

/**
 * A page as the app builds one: a search named by its aria-label, a note whose label points at
 * React's own generated id, an address named by its placeholder, a password, and Invite, sent with
 * the app's own mutation.
 */
function Page() {
  const id = useId();
  const email = useRef<HTMLInputElement>(null);
  const invite = useMutation(inviteToOrganizationMutationOptions(queryClient));
  return (
    <main>
      <Input aria-label="Search members" maxLength={200} />
      <label htmlFor={`${id}-note`}>Note for the team</label>
      <textarea id={`${id}-note`} maxLength={1000} />
      <Input placeholder="name@example.com" ref={email} type="email" />
      <Input
        aria-label="Password"
        autoComplete="current-password"
        type="password"
      />
      <button
        onClick={() =>
          invite.mutate({
            organizationId: "org_acme",
            email: email.current?.value ?? "",
            role: "member",
          })
        }
        type="button"
      >
        Invite
      </button>
    </main>
  );
}

const screen = () =>
  render(
    <QueryClientProvider client={queryClient}>
      <Toaster />
      <RenewalNotices />
      <Page />
    </QueryClientProvider>,
  );

const textIn = (element: HTMLElement) => (element as HTMLInputElement).value;

/**
 * The page stays and asks in place; with its window blocked, Continue takes the page itself through
 * the sign-in and back (lib/auth/renewal.ts), which is the trip typing is kept for.
 */
async function leaveForTheRoundTrip(view: ReturnType<typeof screen>) {
  expect(sentTo).toEqual([]);
  const button = await view.findByRole("button", {
    name: "Continue",
    hidden: true,
  });
  await userEvent.setup({ document, delay: null }).click(button);
  await waitFor(() => expect(sentTo).toHaveLength(1));
}

test("what was typed and not saved is back in its fields after the round trip, and nothing else is", async () => {
  const before = screen();
  const user = userEvent.setup({ document, delay: null });
  await user.type(before.getByLabelText("Search members"), SEARCH);
  await user.type(before.getByLabelText("Note for the team"), NOTE);
  await user.type(before.getByPlaceholderText("name@example.com"), EMAIL);
  await user.type(before.getByLabelText("Password"), PASSWORD);
  await act(async () => {
    await user.click(before.getByRole("button", { name: "Invite" }));
  });
  await leaveForTheRoundTrip(before);
  // A password is never written anywhere, not even for the trip.
  expect([...kept.values()].join("")).not.toContain(PASSWORD);

  // The page leaves, and opens again from nothing at the address it went back to.
  cleanup();
  await settleReactWork();
  proofValid = true;
  window.history.replaceState(null, "", `${PAGE}?${RENEWED_MARKER}=1`);
  const after = screen();

  await after.findByText("You're signed in again, and that's done.");
  expect(invitations).toEqual([EMAIL]);
  await waitFor(() =>
    expect(textIn(after.getByLabelText("Search members"))).toBe(SEARCH),
  );
  expect(textIn(after.getByLabelText("Note for the team"))).toBe(NOTE);
  // The invitation's own address went with it, so it isn't typed again; a password never is kept.
  expect(textIn(after.getByPlaceholderText("name@example.com"))).toBe("");
  expect(textIn(after.getByLabelText("Password"))).toBe("");
  // Kept only for the trip.
  expect(kept.has(KEPT_TYPING)).toBe(false);

  // Opened again later: nothing is put back a second time.
  cleanup();
  await settleReactWork();
  const later = screen();
  await act(settleReactWork);
  expect(textIn(later.getByLabelText("Search members"))).toBe("");
});

test("typing kept for one page is never put into another", async () => {
  const before = screen();
  const user = userEvent.setup({ document, delay: null });
  await user.type(before.getByLabelText("Search members"), SEARCH);
  await act(async () => {
    await user.click(before.getByRole("button", { name: "Invite" }));
  });
  await leaveForTheRoundTrip(before);
  expect(kept.has(KEPT_TYPING)).toBe(true);
  cleanup();
  await settleReactWork();
  proofValid = true;
  window.history.replaceState(
    null,
    "",
    `http://openbot.test/admin/people?${RENEWED_MARKER}=1`,
  );
  const elsewhere = screen();
  await act(settleReactWork);
  expect(textIn(elsewhere.getByLabelText("Search members"))).toBe("");
  expect(kept.has(KEPT_TYPING)).toBe(false);
});

/*
 * OpenBot Desktop's window on the OpenBot's own address renews in the person's browser and stays
 * where it is, so there is nothing to carry: nothing is kept. When the desktop app can't open the
 * browser, the window leaves for the hosted sign-in itself after all, and what was typed goes with it.
 */
test("in Desktop's window nothing is kept while the page stays, and typing goes with it when the window itself leaves", async () => {
  for (const opened of [true, false]) {
    kept = new Map();
    sentTo = [];
    renewalDeps.inWindow = () => true;
    let asked: () => void = () => undefined;
    const browserAsked = new Promise<void>((resolve) => {
      asked = resolve;
    });
    renewalDeps.openInBrowser = async () => {
      asked();
      return opened;
    };
    const page = screen();
    const user = userEvent.setup({ document, delay: null });
    await user.type(page.getByLabelText("Search members"), SEARCH);
    await act(async () => {
      await user.click(page.getByRole("button", { name: "Invite" }));
    });
    await browserAsked;
    await act(settleReactWork);
    if (opened) {
      expect(sentTo).toEqual([]);
      expect(kept.has(KEPT_TYPING)).toBe(false);
    } else {
      expect(sentTo).toHaveLength(1);
      expect(JSON.parse(kept.get(KEPT_TYPING) ?? "null")?.fields).toEqual([
        { key: "input|label:Search members|0", value: SEARCH },
      ]);
    }
    cleanup();
    await settleReactWork();
  }
});
