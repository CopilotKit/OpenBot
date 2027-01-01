import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PageShell } from "@/components/layout/page-shell";
import { DeleteAccountSection } from "@/components/settings/delete-account";
import { forgetBeingDeleted } from "@/lib/account-deletion/being-deleted";
import { signedInUser } from "@/lib/auth/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { OrganizationsServed } from "./organizations-served";
import { settleReactWork } from "./settle-react-work";

/**
 * REGRESSION: deleting an account deletes it at once (David, 30 Nov: "delete it immediately, do not
 * wait or archive or soft delete"). Settings offered a 14-day wait: its section said "You have 14
 * days to change your mind", and its dialog had two buttons, Delete now (which sent `immediate`) and
 * Delete in 14 days (which sent none). Now the section says it happens right away, and the dialog
 * has one button that deletes, Delete account, which sends the email address and the phrase the
 * person typed, always with `immediate` (the server refuses a request without it).
 *
 * Only what both the old and the new app have is used here (the section, the shell, the client), so
 * the same file runs against both: red on the old, green on the new.
 */

const EMAIL = "dana@example.com";
const DELETION = "/api/v2/people/me/account-deletion";
let sent: unknown[];
let requests: string[];
/** Dana's own organization, as the server lists it (organizations-served.ts). */
const ORGANIZATIONS = new OrganizationsServed(
  [
    {
      id: "org_dana",
      slug: "dana",
      name: "Dana's organization",
      personal: true,
      role: "owner",
    },
  ],
  { canCreate: true },
);

async function answer(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  const path = new URL(String(input), "http://openbot.invalid").pathname;
  const method = (init?.method ?? "GET").toUpperCase();
  requests.push(`${method} ${path}`);
  const listed = ORGANIZATIONS.answer(path, { method });
  if (listed) return Response.json(listed);
  if (path === DELETION && method === "GET")
    return Response.json({ status: "none", blockers: [] });
  if (path === DELETION && method === "POST") {
    sent.push(JSON.parse(String(init?.body)));
    // Stopped partway: the dialog says so, and stays to be pressed again.
    return new Response(
      JSON.stringify({
        type: "https://open.bot/errors/account-deletion-incomplete",
        title: "Your account isn't fully deleted yet.",
        status: 503,
        detail:
          "Your account is partly deleted. Try again to finish deleting it.",
        code: "ACCOUNT_DELETION_INCOMPLETE",
        category: "internal",
        retryable: true,
        requestId: "req_example",
        traceId: "trace_example",
      }),
      { status: 503, headers: { "content-type": "application/problem+json" } },
    );
  }
  if (path === "/api/v2/organizations/default/deployment")
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      edition: "team",
      authProviders: [],
      hostedSignIn: false,
      ssoConfigured: false,
      ssoRequired: false,
    });
  if (/^\/api\/v2\/organizations\/[^/]+\/people\/me$/.test(path))
    return Response.json({
      person: {
        id: "dana",
        email: EMAIL,
        name: "Dana",
        needsName: false,
        image: null,
        role: "owner",
        onboarding: null,
        providers: [],
        lastSignedInAt: null,
        revoked: false,
        configuredAdmin: false,
      },
      openbotVersion: null,
    });
  return Response.json({ error: "not served" }, { status: 404 });
}

const originalFetch = globalThis.fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
});
beforeEach(() => {
  sent = [];
  requests = [];
  setCurrentOrganization(undefined);
  queryClient.clear();
  globalThis.fetch = Object.assign(answer, {
    preconnect: originalFetch.preconnect,
  });
});
afterEach(() => {
  cleanup();
  // Deleted: the app would give way to the page that says so. The next test starts afresh.
  forgetBeingDeleted();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
  setCurrentOrganization("default");
});

test("Settings deletes the account at once: no 14 days, one Delete account, and it sends the email, the phrase and immediate", async () => {
  await signedInUser(queryClient);
  const rootRoute = createRootRoute({ component: () => <Outlet /> });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/settings"] }),
    routeTree: rootRoute.addChildren([
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/settings",
        component: () => (
          <PageShell title="General">
            <DeleteAccountSection />
          </PageShell>
        ),
      }),
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const person = userEvent.setup({ document });

  const open = await view.findByRole("button", { name: "Delete account" });
  // The section says it happens now, and nothing about days to change your mind.
  expect(document.body.textContent).toContain(
    "It's deleted right away, and you can't undo it.",
  );
  expect(document.body.textContent).not.toContain("days");

  // Pressing the section's Delete account only opens the dialog: nothing is sent.
  await person.click(open);
  const dialog = await view.findByRole("dialog", {
    name: "Delete your account?",
  });
  expect(sent).toEqual([]);
  expect(requests.filter((one) => one === `POST ${DELETION}`)).toEqual([]);
  expect(dialog.textContent).not.toContain("14 days");
  // One way to delete, and Cancel: no Delete now beside a Delete in 14 days.
  const buttons = within(dialog)
    .getAllByRole("button")
    .map((button) => button.textContent?.trim())
    .filter((name) => name && name !== "Close");
  expect(buttons).toEqual(["Cancel", "Delete account"]);

  const remove = within(dialog).getByRole("button", {
    name: "Delete account",
  });
  expect(remove.hasAttribute("disabled")).toBe(true);
  await person.type(
    within(dialog).getByLabelText("Type your email address"),
    EMAIL,
  );
  await person.type(
    within(dialog).getByLabelText("Type delete my account"),
    "delete my account",
  );
  await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
  await person.click(remove);

  await waitFor(() => expect(sent).toHaveLength(1));
  // What the person typed, and immediate: never a request the server reads as a wait.
  expect(sent[0]).toEqual({
    confirmEmail: EMAIL,
    confirmPhrase: "delete my account",
    immediate: true,
  });
});
