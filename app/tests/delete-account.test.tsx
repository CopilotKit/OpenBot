import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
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
  useParams,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import {
  accountDeletionDeps,
  BeingDeletedGate,
} from "@/components/auth/being-deleted-page";
import { PageShell } from "@/components/layout/page-shell";
import {
  DeleteAccountSection,
  ResumeAccountDeletion,
} from "@/components/settings/delete-account";
import { DeletionReceiptPage } from "@/components/settings/deletion-receipt";
import { Toaster } from "@/components/ui/toast";
import {
  forgetBeingDeleted,
  resumeDeletionAfterSignIn,
  showBeingDeleted,
} from "@/lib/account-deletion/being-deleted";
import { deletionUnfinished } from "@/lib/account-deletion/queries";
import { reauthenticationDeps } from "@/lib/account-deletion/reauthenticate";
import type { AccountDeletionBlocker } from "@/lib/api/generated/model";
import { getDeployment } from "@/lib/api/generated/organization-settings/organization-settings";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import {
  GetAccountDeletionReceiptResponse,
  GetAccountDeletionResponse,
  RequestAccountDeletionBody,
  RequestAccountDeletionHeader,
  RequestAccountDeletionResponse,
} from "@/lib/api/generated/people/people.zod";
import { adminGate } from "@/lib/auth/admin-gate";
import { signedInUser } from "@/lib/auth/queries";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { queryClock } from "./query-clock";
import { settleReactWork } from "./settle-react-work";

/**
 * Deleting your own account, from Settings, General (getAccountDeletion and requestAccountDeletion
 * in api/openapi/accounts.yaml). It is deleted at once: no wait, nothing to cancel. The
 * organizations that stop it are listed first, each with what to do there; with none left, Delete
 * account opens a dialog (and sends nothing) that asks for the person's email address and the
 * phrase, GitHub style, and its one Delete account waits for both. A session too old to delete is
 * sent through sign-in and back to the dialog. A deletion that stopped partway, or one another
 * request is making, says so and the same button sends it again. While a deletion is unfinished the
 * app is only the page that says the account is being deleted, with Finish deleting and Sign out.
 *
 * The server answers at the API's addresses, in the API's shapes, each request and answer checked
 * against the schemas generated from the spec. The screens are the real ones, on the app's one
 * query client.
 */

class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 0;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}

const EMAIL = "dana@example.com";
const PHRASE = "delete my account";
const DELETION = "/api/v2/people/me/account-deletion";
const ACME: AccountDeletionBlocker = {
  organizationId: "org_acme",
  organizationName: "Acme",
  reason: "only_owner",
};
const GLOBEX: AccountDeletionBlocker = {
  organizationId: "org_globex",
  organizationName: "Globex",
  reason: "owner_must_leave",
};
const WINDOWS: AccountDeletionBlocker = {
  organizationId: "org_acme",
  organizationName: "Acme",
  reason: "windows_computer",
};
const ORGANIZATIONS = [
  { id: "org_dana", slug: "dana", name: "Dana's organization", personal: true },
  { id: "org_acme", slug: "acme", name: "Acme", personal: false },
  { id: "org_globex", slug: "globex", name: "Globex", personal: false },
];

let server: {
  active: string;
  blockers: AccountDeletionBlocker[];
  /** A deletion stopped partway: the read says deleting, and every other request is refused. */
  deleting: boolean;
  /** The account is gone. */
  deleted: boolean;
  /** What the next deletion request is refused with, when it is. */
  refuse:
    | "reauthenticate"
    | "blocked"
    | "windowsComputer"
    | "windowsComputerOlderServer"
    | "incomplete"
    | "underWay"
    | null;
  /** How many deletion requests in a row are refused that way. */
  refuseTimes: number;
  /**
   * The server speaks receipts: a deletion answers with its receipt, the 503 and 409 carry its id,
   * getAccountDeletion names it while deleting, and the receipt is read at its address as nobody.
   * Off: an OpenBot from before receipts.
   */
  receipts: boolean;
  /** Under way: the other request finishes the deletion while this one is being refused. */
  otherRequestFinishes: boolean;
  /** Finishing: the server finishes the deletion by itself once the receipt has been read this often. */
  finishesAfterReads: number | null;
  /** The operation isn't served: an OpenBot older than it. */
  older: boolean;
  /** Dana's role in each organization, where it isn't owner. */
  roles: Record<string, "admin" | "member">;
  /** Which product the deployment says it is; the personal edition doesn't serve the operation. */
  edition: "team" | "personal";
  /** The sign-in providers the deployment offers, and the ones the person signed in through. */
  providers: string[];
  signedInWith: string[];
};
let requests: string[];
let deletions: { body: unknown; key: string | null }[];
let opened: string[];
/** Each read of the receipt, and whether it carried the page's cookies. */
let receiptReads: { credentials: RequestCredentials | undefined }[];

const RECEIPT_ID = "3q2-7wEXAMPLEreceipt0g";
const RECEIPT_PATH = `/api/v2/account-deletion-receipts/${RECEIPT_ID}`;

/** The receipt as the server has it now: still finishing, or done once the account is gone. */
function receiptNow() {
  const finished = server.deleted;
  return GetAccountDeletionReceiptResponse.parse({
    id: RECEIPT_ID,
    status: finished ? "deleted" : "deleting",
    startedAt: "2026-12-06T18:00:00Z",
    finishedAt: finished ? "2026-12-06T18:00:04Z" : null,
    expiresAt: finished ? "2027-01-05T18:00:04Z" : null,
    systems: [
      {
        system: "account",
        name: "Your OpenBot account",
        outcome: finished ? "deleted" : "pending",
        detail: finished
          ? "Your account, sign-ins and API keys are deleted."
          : "Your account is deleted once everything below is.",
      },
      {
        system: "conversations",
        name: "Conversations",
        outcome: "anonymized",
        detail:
          "Conversations only you were in are deleted. In 2 conversations others are in, what you said stays for them, shown as from Deleted user.",
      },
      {
        system: "memory",
        name: "Memory",
        outcome: finished ? "deleted" : "pending",
        detail: finished
          ? "Your memories, Learning and threads are erased."
          : "Erasing your memories, Learning and threads.",
      },
      {
        system: "stripe",
        name: "Stripe (payments)",
        outcome: "kept",
        detail:
          "Customer deleted. Invoices and payments are kept for as long as tax law requires.",
      },
      {
        system: "posthog",
        name: "PostHog (product analytics)",
        outcome: "skipped",
        detail: "Not done: this service hasn't been asked to delete your data.",
      },
      // An outcome a later OpenBot added, which this app doesn't know.
      {
        system: "archive_vault",
        name: "Archive vault",
        outcome: "sealed",
        detail: "Sealed for 7 days, then destroyed.",
      },
    ],
  });
}
/** Each sign-in started again at the provider, as Better Auth would be asked to start it. */
let started: Parameters<typeof reauthenticationDeps.start>[0][];

function problem(
  status: number,
  code: string,
  detail: string,
  more = {},
  headers: Record<string, string> = {},
) {
  return new Response(
    JSON.stringify({
      type: `https://open.bot/errors/${code.toLowerCase().replaceAll("_", "-")}`,
      title: detail,
      status,
      detail,
      code,
      category: "permission",
      retryable: false,
      requestId: "req_example",
      traceId: "trace_example",
      ...more,
    }),
    {
      status,
      headers: { "content-type": "application/problem+json", ...headers },
    },
  );
}

function checked(schema: { parse(value: unknown): unknown }, body: unknown) {
  return Response.json(schema.parse(body));
}

async function answer(
  input: Parameters<typeof fetch>[0],
  init?: RequestInit,
): Promise<Response> {
  const url = new URL(String(input), "http://openbot.invalid");
  const method = (init?.method ?? "GET").toUpperCase();
  const path = url.pathname;
  requests.push(`${method} ${path}`);
  const headers = new Headers(init?.headers);
  const body = init?.body ? (JSON.parse(String(init.body)) as unknown) : null;

  if (path === "/api/auth/sign-out" && method === "POST")
    return Response.json({ success: true });
  // Nobody signs in to read a receipt: answered to anybody, the account gone or not.
  if (
    path.startsWith("/api/v2/account-deletion-receipts/") &&
    method === "GET"
  ) {
    if (!server.receipts)
      return Response.json({ error: "not served" }, { status: 404 });
    receiptReads.push({ credentials: init?.credentials });
    if (path !== RECEIPT_PATH)
      return problem(
        404,
        "NOT_FOUND",
        "This receipt isn't here. Receipts are kept for 30 days.",
      );
    const receipt = receiptNow();
    if (
      server.finishesAfterReads !== null &&
      receiptReads.length >= server.finishesAfterReads
    ) {
      server.deleting = false;
      server.deleted = true;
    }
    return Response.json(receipt);
  }
  if (path.startsWith(DELETION) && (server.older || server.edition !== "team"))
    return Response.json({ error: "not served" }, { status: 404 });
  if (server.deleted && init?.credentials !== "omit")
    return problem(401, "UNAUTHENTICATED", "Sign in to OpenBot.");
  if (path === DELETION && method === "GET")
    return checked(GetAccountDeletionResponse, {
      status: server.deleting ? "deleting" : "none",
      blockers: server.deleting ? [] : server.blockers,
      ...(server.deleting && server.receipts ? { receiptId: RECEIPT_ID } : {}),
    });
  if (path === `${DELETION}/cancel` && method === "POST")
    return problem(
      409,
      "ACCOUNT_DELETION_UNDER_WAY",
      "Your account is already being deleted, so it can't be cancelled.",
    );
  if (path === DELETION && method === "POST") {
    const key = headers.get("idempotency-key");
    RequestAccountDeletionHeader.parse({ "Idempotency-Key": key });
    // The spec's fields and nothing else.
    const sent = RequestAccountDeletionBody.strict().parse(body);
    deletions.push({ body, key });
    // As the server answers an app from before deleting was immediate (its Delete in 14 days sent
    // no `immediate`): refused, and nothing deleted.
    if ((sent as { immediate?: boolean }).immediate !== true)
      return problem(
        422,
        "ACCOUNT_DELETION_NOT_CONFIRMED",
        "Update OpenBot to delete your account. Deleting is now immediate.",
      );
    const refusal = server.refuse;
    server.refuseTimes -= 1;
    if (server.refuseTimes <= 0) server.refuse = null;
    const receiptId = server.receipts ? { receiptId: RECEIPT_ID } : {};
    if (refusal === "reauthenticate")
      return problem(
        403,
        "REAUTHENTICATE",
        "To delete your account, sign in again first.",
      );
    if (refusal === "blocked") {
      server.blockers = [ACME];
      return problem(
        409,
        "ACCOUNT_DELETION_BLOCKED",
        "You're the only owner of Acme. Make someone else an owner, or delete the organization, then try again.",
        { blockers: [ACME] },
      );
    }
    if (refusal === "windowsComputer") {
      server.blockers = [WINDOWS];
      return problem(
        409,
        "WINDOWS_COMPUTER_STILL_THERE",
        "Your Windows computer in Acme is still there. An admin has to remove or forget it before your account can be deleted.",
        { blockers: [WINDOWS] },
      );
    }
    // A server from before the blockers listed a Windows computer: the sentence alone.
    if (refusal === "windowsComputerOlderServer")
      return problem(
        409,
        "WINDOWS_COMPUTER_STILL_THERE",
        "Your Windows computer in Acme is still there. An admin has to remove or forget it before your account can be deleted.",
      );
    if (refusal === "underWay") {
      // The other request finishes it: from now on this sign-in is gone with the account.
      if (server.otherRequestFinishes) {
        server.deleted = true;
        server.deleting = false;
      }
      return problem(
        409,
        "ACCOUNT_DELETION_UNDER_WAY",
        "Your account is already being deleted. Try again in a moment.",
        { retryable: true, ...receiptId },
        { "retry-after": "0" },
      );
    }
    if (server.blockers.length > 0)
      return problem(409, "ACCOUNT_DELETION_BLOCKED", "Blocked.", {
        blockers: server.blockers,
      });
    if (
      sent.confirmEmail.trim().toLowerCase() !== EMAIL ||
      sent.confirmPhrase.trim().toLowerCase() !== PHRASE
    )
      return problem(
        422,
        "ACCOUNT_DELETION_NOT_CONFIRMED",
        "That isn't the email address you sign in with.",
      );
    if (refusal === "incomplete") {
      // Stopped partway: what was deleted stays deleted, and every other request is refused now.
      server.deleting = true;
      return problem(
        503,
        "ACCOUNT_DELETION_INCOMPLETE",
        "Your account is partly deleted. Try again to finish deleting it.",
        { retryable: true, category: "internal", ...receiptId },
        // At once, so sending it again by itself doesn't hold the test up.
        { "retry-after": "0" },
      );
    }
    server.deleted = true;
    server.deleting = false;
    return checked(RequestAccountDeletionResponse, {
      status: "deleted",
      ...(server.receipts ? { receipt: receiptNow() } : {}),
    });
  }
  // While it is being deleted, who the person is still answers (their organizations, their own
  // record), as the server answers it; everything else is refused.
  if (
    server.deleting &&
    // Asked as nobody (no cookies), a request is nobody's to refuse.
    init?.credentials !== "omit" &&
    path !== "/api/v2/people/me/organizations" &&
    !/^\/api\/v2\/organizations\/[^/]+\/people\/me$/.test(path)
  )
    return problem(
      403,
      "ACCOUNT_PENDING_DELETION",
      "Your account is being deleted.",
    );
  if (path === "/api/v2/organizations/default/deployment")
    return Response.json({
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: server.edition === "personal",
      edition: server.edition,
      authProviders: server.providers,
      hostedSignIn: false,
      ssoConfigured: false,
      ssoRequired: false,
    });
  if (path === "/api/v2/people/me/organizations" && method === "GET")
    return checked(ListOrganizationsResponse, {
      organizations: ORGANIZATIONS.map((one) => ({
        ...one,
        role: server.roles[one.id] ?? "owner",
        active: one.id === server.active,
      })),
      canCreate: true,
      nextCursor: null,
    });
  if (path === "/api/auth/organization/set-active" && method === "POST") {
    server.active = (body as { organizationId: string }).organizationId;
    return Response.json({ id: server.active });
  }
  const addressed = /^\/api\/v2\/organizations\/([^/]+)\/(.+)$/.exec(path);
  if (addressed) {
    const [, organization, rest] = addressed;
    if (rest === "members/me" && method === "DELETE") {
      server.blockers = server.blockers.filter(
        (one) => one.organizationId !== organization,
      );
      return new Response(null, { status: 204 });
    }
    if (rest === "people/me")
      return Response.json({
        person: {
          id: "dana",
          email: EMAIL,
          name: "Dana Fresh",
          needsName: false,
          image: null,
          // As the server answers it: the role they have in the organization asked about.
          role: server.roles[organization] ?? "owner",
          onboarding: null,
          providers: server.signedInWith,
          lastSignedInAt: null,
          revoked: false,
          configuredAdmin: false,
        },
        openbotVersion: null,
      });
  }
  return Response.json({ error: "not served" }, { status: 404 });
}

const originalFetch = globalThis.fetch;
const originalWebSocket = globalThis.WebSocket;
const originalDeps = { ...accountDeletionDeps };
const originalReauthentication = { ...reauthenticationDeps };

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;
});
beforeEach(() => {
  server = {
    active: "org_dana",
    blockers: [],
    deleting: false,
    deleted: false,
    refuse: null,
    refuseTimes: 1,
    receipts: false,
    otherRequestFinishes: false,
    finishesAfterReads: null,
    older: false,
    roles: {},
    edition: "team",
    providers: [],
    signedInWith: [],
  };
  started = [];
  reauthenticationDeps.start = async (input) => {
    started.push(input);
    return {};
  };
  reauthenticationDeps.origin = () => "http://openbot.invalid";
  requests = [];
  deletions = [];
  opened = [];
  receiptReads = [];
  accountDeletionDeps.openSignIn = () => opened.push("/sign");
  window.sessionStorage.clear();
  forgetBeingDeleted();
  setCurrentOrganization(undefined);
  queryClient.clear();
  globalThis.fetch = Object.assign(answer, {
    preconnect: originalFetch.preconnect,
  });
});
afterEach(() => {
  // The deprecated cancelAccountDeletion is never called: there is nothing to cancel.
  expect(requests.filter((one) => one.endsWith(`${DELETION}/cancel`))).toEqual(
    [],
  );
  cleanup();
  forgetBeingDeleted();
  queryClient.clear();
  globalThis.fetch = originalFetch;
  Object.assign(accountDeletionDeps, originalDeps);
  Object.assign(reauthenticationDeps, originalReauthentication);
});
afterAll(async () => {
  await settleReactWork();
  globalThis.WebSocket = originalWebSocket;
  GlobalRegistrator.unregister();
  setCurrentOrganization("default");
});

/**
 * General settings' Delete account section, inside the gates the signed-in app has: the
 * being-deleted page in place of everything, the hand-on from sign-in, and the router's error page.
 */
async function open(start = "/settings") {
  await signedInUser(queryClient);
  const rootRoute = createRootRoute({
    component: () => (
      <>
        <Outlet />
        <Toaster />
      </>
    ),
  });
  // The signed-in app's gates, as routes/_authed.tsx has them.
  const authedRoute = createRoute({
    getParentRoute: () => rootRoute,
    id: "authed",
    component: () => (
      <BeingDeletedGate>
        <ResumeAccountDeletion />
        <main>
          <Outlet />
        </main>
      </BeingDeletedGate>
    ),
  });
  const at = (path: string, component: () => ReactNode) =>
    createRoute({ getParentRoute: () => authedRoute, path, component });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: [start] }),
    defaultErrorComponent: ReportedErrorComponent,
    routeTree: rootRoute.addChildren([
      authedRoute.addChildren([
        at("/", () => <p>Home</p>),
        at("/settings/organization", () => <p>Organization settings</p>),
        createRoute({
          getParentRoute: () => authedRoute,
          path: "/admin/computers",
          // Admin's own gate, which sends anybody who isn't an admin where they work home.
          beforeLoad: () => adminGate(queryClient),
          component: () => <p>Computers</p>,
        }),
        at("/settings", () => (
          <PageShell title="General">
            <DeleteAccountSection />
          </PageShell>
        )),
      ]),
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/sign",
        component: () => <p>Sign in</p>,
      }),
      // Outside the signed-in app, as routes/account-deletion-receipts.$receiptId.tsx is.
      createRoute({
        getParentRoute: () => rootRoute,
        path: "/account-deletion-receipts/$receiptId",
        component: ReceiptRoute,
      }),
    ]),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  const person = userEvent.setup({ document });
  return { view, router, person };
}

/** The receipt page at its address, as the app's route draws it. */
function ReceiptRoute() {
  const { receiptId } = useParams({ strict: false }) as { receiptId: string };
  return <DeletionReceiptPage receiptId={receiptId} />;
}

type App = Awaited<ReturnType<typeof open>>;

/** Presses Settings' Delete account, which only opens the dialog. */
async function openDialog(app: App) {
  const section = (
    await app.view.findByRole("heading", { name: "Delete account" })
  ).closest("section") as HTMLElement;
  await app.person.click(
    within(section).getByRole("button", { name: "Delete account" }),
  );
  const dialog = await app.view.findByRole("dialog", {
    name: "Delete your account?",
  });
  return {
    dialog,
    remove: within(dialog).getByRole("button", { name: "Delete account" }),
    email: within(dialog).getByLabelText("Type your email address"),
    phrase: within(dialog).getByLabelText("Type delete my account"),
  };
}

/** Opens the dialog and types the email address and the phrase. */
async function confirmIn(app: App, email = EMAIL, phrase = PHRASE) {
  const opened = await openDialog(app);
  await app.person.type(opened.email, email);
  await app.person.type(opened.phrase, phrase);
  await waitFor(() =>
    expect(opened.remove.hasAttribute("disabled")).toBe(false),
  );
  return opened;
}

describe("deleting your account", () => {
  test("the organizations that stop it are listed with what to do, and leaving one clears it", async () => {
    server.blockers = [ACME, GLOBEX];
    const app = await open();
    const acme = (await app.view.findByText("Acme")).closest(
      "[data-slot=item]",
    ) as HTMLElement;
    expect(acme.textContent).toContain(
      "You're its only owner: make someone else an owner, or delete the organization.",
    );
    expect(
      within(acme).getByRole("button", { name: "Open its settings" }),
    ).toBeTruthy();
    const globex = app.view
      .getByText("Globex")
      .closest("[data-slot=item]") as HTMLElement;
    expect(globex.textContent).toContain("Leave this organization first.");
    // Nothing to delete while they stand.
    expect(
      app.view
        .getByRole("button", { name: "Delete account" })
        .hasAttribute("disabled"),
    ).toBe(true);

    await app.person.click(
      within(globex).getByRole("button", { name: "Leave organization" }),
    );
    const leave = await app.view.findByRole("dialog", {
      name: "Leave Globex?",
    });
    await app.person.click(
      within(leave).getByRole("button", { name: "Leave" }),
    );
    await waitFor(() => expect(app.view.queryByText("Globex")).toBeNull());
    expect(requests).toContain(
      "DELETE /api/v2/organizations/org_globex/members/me",
    );
    // The one left is an organization of their own to sort out: its settings open, in it.
    await app.person.click(
      app.view.getByRole("button", { name: "Open its settings" }),
    );
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe("/settings/organization"),
    );
    expect(server.active).toBe("org_acme");
    expect(currentOrganizationId()).toBe("org_acme");
  });

  test("the only admin of an organization with no owner is sent to its settings to make someone else an admin", async () => {
    // A self-hosted OpenBot's one organization is run by its admins, and has no owner.
    server.blockers = [{ ...ACME, reason: "only_admin" }];
    const app = await open();
    const acme = (await app.view.findByText("Acme")).closest(
      "[data-slot=item]",
    ) as HTMLElement;
    expect(acme.textContent).toContain(
      "You're its only admin: make someone else an admin.",
    );
    expect(
      within(acme).queryByRole("button", { name: "Leave organization" }),
    ).toBeNull();
    expect(
      app.view
        .getByRole("button", { name: "Delete account" })
        .hasAttribute("disabled"),
    ).toBe(true);
    await app.person.click(
      within(acme).getByRole("button", { name: "Open its settings" }),
    );
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe("/settings/organization"),
    );
  });

  test("a Windows computer OpenBot made is listed with who settles it, offers no Leave, which wouldn't, and opens Computers for an admin there", async () => {
    server.blockers = [WINDOWS];
    const app = await open();
    const acme = (await app.view.findByText("Acme")).closest(
      "[data-slot=item]",
    ) as HTMLElement;
    expect(acme.textContent).toContain(
      "OpenBot made a Windows computer here. An admin removes or forgets it under Computers first.",
    );
    expect(
      within(acme).queryByRole("button", { name: "Leave organization" }),
    ).toBeNull();
    expect(
      within(acme).queryByRole("button", { name: "Open its settings" }),
    ).toBeNull();
    expect(
      app.view
        .getByRole("button", { name: "Delete account" })
        .hasAttribute("disabled"),
    ).toBe(true);
    // Computers is the organization's own: it is switched to first.
    await app.person.click(
      await within(acme).findByRole("button", { name: "Open Computers" }),
    );
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe("/admin/computers"),
    );
    expect(server.active).toBe("org_acme");
    expect(currentOrganizationId()).toBe("org_acme");
  });

  test("Open Computers takes an admin of the computer's organization who is only a member where she works there, not home", async () => {
    server.blockers = [WINDOWS];
    server.roles = { org_dana: "member", org_acme: "admin" };
    const app = await open();
    const acme = (await app.view.findByText("Acme")).closest(
      "[data-slot=item]",
    ) as HTMLElement;
    await app.person.click(
      await within(acme).findByRole("button", { name: "Open Computers" }),
    );
    // Admin's gate reads her as she is in Acme, after the switch, never as a member where she was.
    await waitFor(() => expect(currentOrganizationId()).toBe("org_acme"));
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe("/admin/computers"),
    );
    expect(await app.view.findByText("Computers")).toBeTruthy();
  });

  test("a Windows computer where the person isn't an admin offers nothing to open, which would send them home", async () => {
    // Beside it, one where she is an admin, so the list of her organizations has been read.
    server.blockers = [
      WINDOWS,
      { ...WINDOWS, organizationId: "org_globex", organizationName: "Globex" },
    ];
    server.roles = { org_acme: "member", org_globex: "admin" };
    const app = await open();
    const row = async (name: string) =>
      (await app.view.findByText(name)).closest(
        "[data-slot=item]",
      ) as HTMLElement;
    const acme = await row("Acme");
    await within(await row("Globex")).findByRole("button", {
      name: "Open Computers",
    });
    expect(acme.textContent).toContain(
      "An admin removes or forgets it under Computers first.",
    );
    expect(within(acme).queryByRole("button")).toBeNull();
    // No empty actions area: on a phone it would wrap onto a line of its own under the words.
    expect(acme.querySelector("[data-slot=item-actions]")).toBeNull();
  });

  test("the dialog's Delete account waits for both the email address and the phrase, GitHub style", async () => {
    const app = await open();
    /** Whether Delete account can be pressed with this typed, in a dialog opened afresh. */
    const enabledWith = async (email: string, phrase: string) => {
      const opened = await openDialog(app);
      // One way to delete, beside Cancel.
      expect(
        within(opened.dialog)
          .getAllByRole("button")
          .map((button) => button.textContent?.trim())
          .filter((name) => name !== "Close"),
      ).toEqual(["Cancel", "Delete account"]);
      if (email) await app.person.type(opened.email, email);
      if (phrase) await app.person.type(opened.phrase, phrase);
      // What was typed is drawn, so the button is as it stands now, not as it was. (An email field
      // drops the spaces around what is typed.)
      await waitFor(() => {
        expect((opened.email as HTMLInputElement).value).toBe(email.trim());
        expect((opened.phrase as HTMLInputElement).value).toBe(phrase);
      });
      const enabled = !opened.remove.hasAttribute("disabled");
      await app.person.click(
        within(opened.dialog).getByRole("button", { name: "Cancel" }),
      );
      await waitFor(() => expect(app.view.queryByRole("dialog")).toBeNull());
      return enabled;
    };

    // Nothing typed.
    expect(await enabledWith("", "")).toBe(false);
    // Only the email address right.
    expect(await enabledWith(EMAIL, "")).toBe(false);
    // Only the phrase right.
    expect(await enabledWith("", PHRASE)).toBe(false);
    // A wrong email address with the right phrase.
    expect(await enabledWith("dana@example.org", PHRASE)).toBe(false);
    // The right email address with a wrong phrase.
    expect(await enabledWith(EMAIL, "delete my acount")).toBe(false);
    // Both right: the one case it is enabled, typed as a person might (other case, spaces around).
    expect(await enabledWith(EMAIL, PHRASE)).toBe(true);
    expect(await enabledWith(" Dana@Example.com ", "Delete my account")).toBe(
      true,
    );
    // Opening, typing and cancelling sent nothing.
    expect(deletions).toEqual([]);
  });

  test("Settings' Delete account opens the dialog and sends nothing; confirming deletes at once with the email, the phrase and immediate, then signs out to sign-in", async () => {
    const app = await open();
    const { dialog, remove, email, phrase } = await openDialog(app);
    expect(deletions).toEqual([]);
    expect(requests).not.toContain(`POST ${DELETION}`);
    expect(dialog.textContent).toContain(
      "Your account is deleted right away. You can't undo this.",
    );
    expect(dialog.textContent).not.toContain("14 days");

    await app.person.type(email, " Dana@Example.com ");
    await app.person.type(phrase, "Delete my account");
    await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
    await app.person.click(remove);

    await waitFor(() => expect(opened).toEqual(["/sign"]));
    expect(deletions).toHaveLength(1);
    expect(deletions[0]?.body).toEqual({
      confirmEmail: "Dana@Example.com",
      confirmPhrase: "Delete my account",
      immediate: true,
    });
    expect(deletions[0]?.key).toMatch(/^[0-9a-f]{32}$/);
    expect(requests).toContain("POST /api/auth/sign-out");
    // No page about a deletion: the account is gone, and sign-in is next.
    expect(app.view.queryByText("Your account is being deleted.")).toBeNull();
  });

  test("a deletion that stops partway is sent again by itself, each time its own request, and finishes", async () => {
    server.refuse = "incomplete";
    const app = await open();
    const { remove } = await confirmIn(app);
    await app.person.click(remove);
    // One press: the app sends it again by itself, as the API says to, and nothing asks the person.
    await waitFor(() => expect(opened).toEqual(["/sign"]));
    expect(deletions).toHaveLength(2);
    expect(deletions[1]?.key).not.toBe(deletions[0]?.key);
    expect(deletions[1]?.body).toEqual(deletions[0]?.body);
  });

  test("a deletion that still stops partway after being sent again 3 times says so, and the same Delete account finishes it", async () => {
    server.refuse = "incomplete";
    server.refuseTimes = 4;
    const app = await open();
    const { dialog, remove } = await confirmIn(app);
    await app.person.click(remove);
    expect(
      (await within(dialog).findByRole("alert", {}, { timeout: 4000 }))
        .textContent,
    ).toBe(
      "Your account isn't fully deleted yet. Press Delete account again to finish.",
    );
    // The press, and the 3 times it was sent again by itself.
    expect(deletions).toHaveLength(4);
    // Still the dialog, as typed, though every other request is refused now: the being-deleted
    // page waits for it.
    await waitFor(() => expect(requests).toContain(`GET ${DELETION}`));
    await settleReactWork();
    expect(app.view.getByRole("dialog")).toBe(dialog);
    expect(app.view.queryByText("Your account is being deleted.")).toBeNull();
    expect(remove.hasAttribute("disabled")).toBe(false);

    await app.person.click(remove);
    await waitFor(() => expect(opened).toEqual(["/sign"]));
    expect(deletions).toHaveLength(5);
    // Each request is its own.
    expect(new Set(deletions.map((one) => one.key)).size).toBe(5);
    expect(deletions[4]?.body).toEqual({
      confirmEmail: EMAIL,
      confirmPhrase: PHRASE,
      immediate: true,
    });
  });

  test("stopped partway and then cancelled, the app gives way to the being-deleted page", async () => {
    server.refuse = "incomplete";
    server.refuseTimes = 4;
    const app = await open();
    const { dialog, remove } = await confirmIn(app);
    await app.person.click(remove);
    await within(dialog).findByRole("alert", {}, { timeout: 4000 });
    await app.person.click(
      within(dialog).getByRole("button", { name: "Cancel" }),
    );
    expect(
      await app.view.findByRole("heading", {
        level: 1,
        name: "Your account is being deleted.",
      }),
    ).toBeTruthy();
    expect(app.view.queryByRole("main")).toBeNull();
  });

  test("while another request is deleting it, it is sent again by itself until it goes through", async () => {
    server.refuse = "underWay";
    const app = await open();
    const { remove } = await confirmIn(app);
    await app.person.click(remove);
    await waitFor(() => expect(opened).toEqual(["/sign"]));
    expect(deletions).toHaveLength(2);
  });

  test("while another request keeps deleting it, after 3 tries the dialog says so and Delete account tries again", async () => {
    server.refuse = "underWay";
    server.refuseTimes = 4;
    const app = await open();
    const { dialog, remove } = await confirmIn(app);
    await app.person.click(remove);
    expect(
      (await within(dialog).findByRole("alert", {}, { timeout: 4000 }))
        .textContent,
    ).toBe("Your account is already being deleted. Try again in a moment.");
    await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
    await app.person.click(remove);
    await waitFor(() => expect(opened).toEqual(["/sign"]));
    expect(deletions).toHaveLength(5);
  });

  test("deleting shows its receipt in this window: each line under what became of it, in the server's words, an outcome it doesn't know never as deleted, and the address to keep; Done signs out to sign-in", async () => {
    server.receipts = true;
    const app = await open();
    const { remove } = await confirmIn(app);
    await app.person.click(remove);

    const heading = await app.view.findByRole("heading", {
      level: 1,
      name: "Your account is deleted",
    });
    expect(heading).toBeTruthy();
    expect(app.router.state.location.pathname).toBe(
      `/account-deletion-receipts/${RECEIPT_ID}`,
    );
    // Not signed out yet: a sign-out that leaves the page (OpenBot Desktop, a hosted OpenBot) would
    // take the receipt with it. Shown from the answer; read again only as nobody.
    expect(requests).not.toContain("POST /api/auth/sign-out");
    expect(opened).toEqual([]);
    expect(receiptReads.every((read) => read.credentials === "omit")).toBe(
      true,
    );

    // A section by its title, which its count follows.
    const section = (title: string) =>
      (
        app.view
          .getByRole("heading", {
            level: 2,
            name: new RegExp(`^${title}\\s*\\d*$`),
          })
          .closest("section") as HTMLElement
      ).textContent ?? "";
    expect(section("Deleted")).toContain("Your OpenBot account");
    expect(section("Deleted")).toContain(
      "Your memories, Learning and threads are erased.",
    );
    expect(section("Kept without your name")).toContain(
      "In 2 conversations others are in, what you said stays for them, shown as from Deleted user.",
    );
    // Kept, with why and for how long, as the server says it.
    expect(section("Kept")).toContain(
      "Invoices and payments are kept for as long as tax law requires.",
    );
    expect(section("Not deleted")).toContain(
      "Not done: this service hasn't been asked to delete your data.",
    );
    // An outcome this app doesn't know: shown with its detail, never under Deleted.
    expect(section("Other")).toContain("Sealed for 7 days, then destroyed.");
    expect(section("Deleted")).not.toContain("Archive vault");
    // Nothing is still being deleted, so there is no such group.
    expect(
      app.view.queryByRole("heading", {
        level: 2,
        name: /^Still being deleted/,
      }),
    ).toBeNull();
    // The address to keep, and until when.
    expect(section("Keep this receipt")).toContain(
      `http://openbot.invalid/account-deletion-receipts/${RECEIPT_ID}`,
    );
    expect(section("Keep this receipt")).toContain("without signing in");

    await app.person.click(app.view.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(opened).toEqual(["/sign"]));
    expect(requests).toContain("POST /api/auth/sign-out");
  });

  test("a receipt's address opens with no sign-in, asked as nobody, with no Done; one that isn't there says so", async () => {
    server.receipts = true;
    server.deleted = true;
    const app = await open(`/account-deletion-receipts/${RECEIPT_ID}`);
    expect(
      await app.view.findByRole("heading", {
        level: 1,
        name: "Your account is deleted",
      }),
    ).toBeTruthy();
    // Asked without the page's cookies: a dead session's cookie is not what reading it turns on.
    expect(receiptReads).toEqual([{ credentials: "omit" }]);
    // Opened from its address, it signs nobody out.
    expect(app.view.queryByRole("button", { name: "Done" })).toBeNull();
    cleanup();

    queryClient.clear();
    const missing = await open("/account-deletion-receipts/not-a-receipt");
    expect(await missing.view.findByText("Receipt not found")).toBeTruthy();
    expect(
      missing.view.getByText(
        "This receipt isn't here. Receipts are kept for 30 days.",
      ),
    ).toBeTruthy();
    // A receipt that isn't there stays not there: asked once, never again.
    expect(receiptReads.filter((_, index) => index > 0)).toHaveLength(1);
  });

  test("a deletion still finishing after being sent again: the page shows what is done and what is still being deleted, reads it again by itself, and says the account is deleted once it is", async () => {
    server.receipts = true;
    server.refuse = "incomplete";
    server.refuseTimes = 4;
    // The server finishes it by itself between the first and the second read.
    server.finishesAfterReads = 1;
    const app = await open();
    const { remove } = await confirmIn(app);
    // TanStack's own timers on a clock moved by hand: sending it again, and reading it again.
    const clock = queryClock();
    try {
      await app.person.click(remove);
      // No dialog to press again: the being-deleted page is the receipt, still finishing.
      for (
        let turn = 0;
        turn < 50 &&
        !app.view.queryByRole("heading", {
          level: 1,
          name: "Your account is being deleted",
        });
        turn += 1
      )
        await clock.pass(100);
      await receiptStillFinishing(app, clock);
    } finally {
      clock.stop();
    }
    await app.person.click(app.view.getByRole("button", { name: "Done" }));
    await waitFor(() => expect(opened).toEqual(["/sign"]));
  }, 20_000);

  /** The being-deleted page as the receipt of a deletion still finishing, until it finishes. */
  async function receiptStillFinishing(
    app: App,
    clock: ReturnType<typeof queryClock>,
  ) {
    expect(
      app.view.getByRole("heading", {
        level: 1,
        name: "Your account is being deleted",
      }),
    ).toBeTruthy();
    expect(app.view.queryByRole("dialog")).toBeNull();
    expect(deletions).toHaveLength(4);
    const pending = (
      app.view
        .getByRole("heading", { level: 2, name: /^Still being deleted/ })
        .closest("section") as HTMLElement
    ).textContent;
    expect(pending).toContain("Erasing your memories, Learning and threads.");
    expect(pending).toContain(
      "Your account is deleted once everything below is.",
    );
    // Done so far, under its own heading.
    expect(
      app.view.getByRole("heading", {
        level: 2,
        name: /^Kept without your name/,
      }),
    ).toBeTruthy();
    expect(
      app.view
        .getAllByRole("button")
        .map((button) => button.textContent?.trim())
        .filter((name) => name === "Finish deleting" || name === "Sign out"),
    ).toEqual(["Finish deleting", "Sign out"]);

    // Read again by itself, 3 seconds on: the server finished, and the page says so, with Done.
    const reads = receiptReads.length;
    await clock.pass(3_000);
    expect(receiptReads.length).toBe(reads + 1);
    expect(
      await app.view.findByRole("heading", {
        level: 1,
        name: "Your account is deleted",
      }),
    ).toBeTruthy();
    expect(
      app.view.queryByRole("heading", {
        level: 2,
        name: /^Still being deleted/,
      }),
    ).toBeNull();
    // Nothing is left to finish, so it is never read again.
    await clock.pass(10 * 60_000);
    expect(receiptReads.length).toBe(reads + 1);
  }

  test("another request finished deleting it, ending this sign-in: its receipt opens, not sign-in", async () => {
    server.receipts = true;
    server.refuse = "underWay";
    server.otherRequestFinishes = true;
    const app = await open();
    const { remove } = await confirmIn(app);
    await app.person.click(remove);
    expect(
      await app.view.findByRole(
        "heading",
        { level: 1, name: "Your account is deleted" },
        { timeout: 4000 },
      ),
    ).toBeTruthy();
    expect(app.router.state.location.pathname).toBe(
      `/account-deletion-receipts/${RECEIPT_ID}`,
    );
    expect(opened).toEqual([]);
    expect(receiptReads).toEqual([{ credentials: "omit" }]);
  });

  test("a sign-in that is too old signs in again at its provider, never signed out, and comes back to the dialog", async () => {
    server.refuse = "reauthenticate";
    server.providers = ["google", "okta"];
    server.signedInWith = ["okta"];
    const app = await open();
    const { dialog, remove } = await confirmIn(app);
    await app.person.click(remove);
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "To delete your account, sign in again first.",
    );
    await app.person.click(
      within(dialog).getByRole("button", { name: "Sign in again" }),
    );
    // A new sign-in at the provider they used, which it is asked to make them do again
    // (OpenID Connect prompt=login, max_age=0), as the same person, back to General settings.
    await waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]).toEqual({
      provider: "okta",
      callbackURL: "http://openbot.invalid/settings",
      loginHint: EMAIL,
      additionalParams: { prompt: "login", max_age: "0" },
    });
    // Not signed out: OpenBot's sign-out would sign them out of their company's sign-in too, whose
    // page doesn't send them back.
    expect(requests).not.toContain("POST /api/auth/sign-out");
    expect(
      window.sessionStorage.getItem("openbot-delete-account-resume"),
    ).toBeTruthy();
    cleanup();

    // Back from the provider, General settings opens the dialog again.
    queryClient.clear();
    setCurrentOrganization(undefined);
    const back = await open("/settings");
    expect(
      await back.view.findByRole("dialog", { name: "Delete your account?" }),
    ).toBeTruthy();
  });

  test("Google is asked to choose the account again, which it takes in place of prompt=login", async () => {
    server.refuse = "reauthenticate";
    server.providers = ["google"];
    server.signedInWith = ["google"];
    const app = await open();
    const { dialog, remove } = await confirmIn(app);
    await app.person.click(remove);
    await app.person.click(
      await within(dialog).findByRole("button", { name: "Sign in again" }),
    );
    await waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]?.additionalParams).toEqual({
      prompt: "select_account",
      max_age: "0",
    });
  });

  test("Apple is asked for nothing it doesn't document, so signing in again with Apple can't be refused for it", async () => {
    server.refuse = "reauthenticate";
    server.providers = ["apple"];
    server.signedInWith = ["apple"];
    const app = await open();
    const { dialog, remove } = await confirmIn(app);
    await app.person.click(remove);
    await app.person.click(
      await within(dialog).findByRole("button", { name: "Sign in again" }),
    );
    await waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]?.provider).toBe("apple");
    // No prompt=login or max_age=0: Apple's authorization request documents neither. Any finished
    // Apple sign-in makes a new session, which is what the ten-minute check counts.
    expect(started[0]?.additionalParams).toEqual({});
    expect(requests).not.toContain("POST /api/auth/sign-out");
  });

  test("a sign-in that is too old, with no provider to sign in again at, is signed out to sign in again, and back in the dialog", async () => {
    server.refuse = "reauthenticate";
    const app = await open();
    const { dialog, remove } = await confirmIn(app);
    await app.person.click(remove);
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "To delete your account, sign in again first.",
    );
    await app.person.click(
      within(dialog).getByRole("button", { name: "Sign in again" }),
    );
    await waitFor(() =>
      expect(app.router.state.location.pathname).toBe("/sign"),
    );
    expect(requests).toContain("POST /api/auth/sign-out");
    cleanup();

    // Signed in again, the app lands at home and takes them on to the dialog, once.
    queryClient.clear();
    setCurrentOrganization(undefined);
    const back = await open("/");
    expect(
      await back.view.findByRole("dialog", { name: "Delete your account?" }),
    ).toBeTruthy();
    expect(back.router.state.location.pathname).toBe("/settings");
    cleanup();
    queryClient.clear();
    setCurrentOrganization(undefined);
    const again = await open("/");
    await again.view.findByText("Home");
    expect(again.view.queryByRole("dialog")).toBeNull();
  });

  test("a sign-in from long ago doesn't open it", async () => {
    resumeDeletionAfterSignIn();
    const kept = Number(
      window.sessionStorage.getItem("openbot-delete-account-resume"),
    );
    window.sessionStorage.setItem(
      "openbot-delete-account-resume",
      String(kept - 31 * 60_000),
    );
    const app = await open("/");
    await app.view.findByText("Home");
    expect(app.router.state.location.pathname).toBe("/");
  });

  test("an organization that blocks it on the way closes the dialog, and the section lists it", async () => {
    server.refuse = "blocked";
    const app = await open();
    const { remove } = await confirmIn(app);
    await app.person.click(remove);
    await waitFor(() => expect(app.view.queryByRole("dialog")).toBeNull());
    expect(await app.view.findByText("Acme")).toBeTruthy();
    expect(server.deleted).toBe(false);
    expect(opened).toEqual([]);
  });

  test("a Windows computer that blocks it on the way closes the dialog, and the section lists it", async () => {
    server.refuse = "windowsComputer";
    const app = await open();
    const { remove } = await confirmIn(app);
    await app.person.click(remove);
    await waitFor(() => expect(app.view.queryByRole("dialog")).toBeNull());
    const acme = (await app.view.findByText("Acme")).closest(
      "[data-slot=item]",
    ) as HTMLElement;
    expect(acme.textContent).toContain(
      "An admin removes or forgets it under Computers first.",
    );
    expect(server.deleted).toBe(false);
  });

  test("a server that doesn't list the Windows computer keeps the dialog open on its sentence", async () => {
    server.refuse = "windowsComputerOlderServer";
    const app = await open();
    const { dialog, remove } = await confirmIn(app);
    await app.person.click(remove);
    expect(
      await within(dialog).findByText(
        "Your Windows computer in Acme is still there. An admin has to remove or forget it before your account can be deleted.",
      ),
    ).toBeTruthy();
    expect(app.view.queryByRole("dialog")).not.toBeNull();
    expect(server.deleted).toBe(false);
  });

  test("an account being deleted is refused everywhere: the router's page says so, with Finish deleting and Sign out, and nothing to cancel", async () => {
    server.deleting = true;
    const rootRoute = createRootRoute({
      // Who they are answers; the first screen's own read is refused.
      beforeLoad: async () => {
        await signedInUser(queryClient);
        await getDeployment("org_dana", { fallback: "Could not load." });
      },
      component: () => <p>The app</p>,
    });
    const router = createRouter({
      history: createMemoryHistory({ initialEntries: ["/"] }),
      defaultErrorComponent: ReportedErrorComponent,
      routeTree: rootRoute,
    });
    const view = render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router as never} />
      </QueryClientProvider>,
    );
    const heading = await view.findByRole("heading", { level: 1 });
    expect(heading.textContent).toBe("Your account is being deleted.");
    expect(view.queryByText("The app")).toBeNull();
    expect(
      view.getAllByRole("button").map((button) => button.textContent?.trim()),
    ).toEqual(["Finish deleting", "Sign out"]);
    expect(view.queryByRole("button", { name: /cancel/i })).toBeNull();
    // Refused for it is an answer: asked once, never again.
    expect(
      requests.filter(
        (one) => one === "GET /api/v2/organizations/org_dana/deployment",
      ),
    ).toHaveLength(1);
  });

  test("Settings finding a deletion still finishing gives way to the being-deleted page", async () => {
    server.deleting = true;
    const app = await open();
    expect(
      await app.view.findByRole("heading", {
        level: 1,
        name: "Your account is being deleted.",
      }),
    ).toBeTruthy();
    expect(app.view.queryByRole("main")).toBeNull();
  });

  test("Finish deleting on the being-deleted page: the same typed confirmation, deleted at once, then sent to sign-in", async () => {
    server.deleting = true;
    const app = await open("/");
    showBeingDeleted();
    await app.person.click(
      await app.view.findByRole("button", { name: "Finish deleting" }),
    );
    const dialog = await app.view.findByRole("dialog", {
      name: "Delete your account?",
    });
    expect(dialog.textContent).toContain(
      "Your account is deleted right away. You can't undo this.",
    );
    const remove = within(dialog).getByRole("button", {
      name: "Delete account",
    });
    expect(remove.hasAttribute("disabled")).toBe(true);
    await app.person.type(
      within(dialog).getByLabelText("Type your email address"),
      EMAIL,
    );
    expect(remove.hasAttribute("disabled")).toBe(true);
    await app.person.type(
      within(dialog).getByLabelText("Type delete my account"),
      PHRASE,
    );
    await waitFor(() => expect(remove.hasAttribute("disabled")).toBe(false));
    await app.person.click(remove);
    await waitFor(() => expect(opened).toEqual(["/sign"]));
    expect(deletions).toHaveLength(1);
    expect(deletions[0]?.body).toEqual({
      confirmEmail: EMAIL,
      confirmPhrase: PHRASE,
      immediate: true,
    });
    expect(requests).toContain("POST /api/auth/sign-out");
  });

  test("a sign-in too old to finish deleting from the being-deleted page signs in again at its provider, and comes back to it with the dialog open", async () => {
    server.deleting = true;
    server.refuse = "reauthenticate";
    server.providers = ["okta"];
    server.signedInWith = ["okta"];
    const app = await open("/");
    showBeingDeleted();
    await app.person.click(
      await app.view.findByRole("button", { name: "Finish deleting" }),
    );
    const dialog = await app.view.findByRole("dialog", {
      name: "Delete your account?",
    });
    await app.person.type(
      within(dialog).getByLabelText("Type your email address"),
      EMAIL,
    );
    await app.person.type(
      within(dialog).getByLabelText("Type delete my account"),
      PHRASE,
    );
    await app.person.click(
      within(dialog).getByRole("button", { name: "Delete account" }),
    );
    expect((await within(dialog).findByRole("alert")).textContent).toBe(
      "To delete your account, sign in again first.",
    );
    await app.person.click(
      within(dialog).getByRole("button", { name: "Sign in again" }),
    );
    await waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]).toMatchObject({
      provider: "okta",
      loginHint: EMAIL,
      additionalParams: { prompt: "login", max_age: "0" },
    });
    expect(requests).not.toContain("POST /api/auth/sign-out");
    cleanup();
    forgetBeingDeleted();

    // Back from the provider: still being deleted, so the page, with the dialog open again.
    queryClient.clear();
    setCurrentOrganization(undefined);
    // As the signed-in gate finds it, before anything of the app draws (routes/_authed.tsx).
    expect(await deletionUnfinished(queryClient)).toBe(true);
    showBeingDeleted();
    const back = await open("/settings");
    expect(
      await back.view.findByRole("dialog", { name: "Delete your account?" }),
    ).toBeTruthy();
    expect(back.view.getByText("Your account is being deleted.")).toBeTruthy();
  });

  test("an OpenBot older than deleting an account shows nothing for it", async () => {
    server.older = true;
    const app = await open();
    await waitFor(() => expect(requests).toContain(`GET ${DELETION}`));
    await settleReactWork();
    expect(app.view.queryByText("Delete account")).toBeNull();
  });

  test("the personal edition, with no account to delete, never asks: not on the way in, not in Settings", async () => {
    server.edition = "personal";
    // The signed-in gate (routes/_authed.tsx), as every page is opened.
    expect(await deletionUnfinished(queryClient)).toBe(false);
    const app = await open();
    await waitFor(() =>
      expect(requests).toContain(
        "GET /api/v2/organizations/default/deployment",
      ),
    );
    await settleReactWork();
    expect(app.view.queryByText("Delete account")).toBeNull();
    expect(requests.filter((one) => one.includes(DELETION))).toEqual([]);
  });
});
