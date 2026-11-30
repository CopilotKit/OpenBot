import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { isRedirect } from "@tanstack/react-router";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { configureEmbed, resetEmbedForTests } from "@/lib/embed/config";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { authedGuardDeps, Route as AuthedRoute } from "@/routes/_authed";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

/**
 * Embedded, a page with no session is sent to the host's renewal and, if that is refused, to the
 * refusal page. It never reaches the web sign-in screen. The guard is run on its own against a real
 * HTTP server; only the renewal is stubbed, through the guard's deps rather than the module.
 */

const NativeResponse = globalThis.Response;
let openbot: ReturnType<typeof Bun.serve>;
let signedIn: boolean;
let renewals: number;
const realRenew = authedGuardDeps.renew;

async function answer(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (!signedIn)
    return NativeResponse.json(
      { status: 401, code: "UNAUTHENTICATED", detail: "Sign in to OpenBot." },
      { status: 401, headers: { "content-type": "application/problem+json" } },
    );
  if (path === "/api/v2/people/me/organizations")
    return NativeResponse.json(
      ListOrganizationsResponse.parse({
        organizations: [
          {
            id: "org_acme",
            slug: "acme",
            name: "Acme",
            role: "member",
            active: true,
            personal: false,
          },
        ],
        canCreate: false,
        nextCursor: null,
      }),
    );
  if (path === "/api/v2/organizations/org_acme/people/me")
    return NativeResponse.json({
      person: {
        id: "bea",
        email: "bea@example.com",
        name: "Bea Lund",
        needsName: false,
        image: null,
        role: "member",
        onboarding: null,
      },
      openbotVersion: null,
    });
  if (path === "/api/v2/organizations/org_acme/shortened-tool-names")
    return NativeResponse.json({ names: {} });
  if (path === "/api/v2/organizations/org_acme/people/me/terms")
    return NativeResponse.json({
      current: null,
      accepted: null,
      acceptanceNeeded: false,
    });
  if (path === "/api/v2/organizations/org_acme/people/me/ai-connection")
    return NativeResponse.json({
      connection: null,
      organization: { ready: false, provider: null },
      uses: "personal",
      required: true,
      available: true,
      signIns: [],
    });
  return NativeResponse.json(
    { status: 404, code: "NOT_FOUND", detail: "Not found." },
    { status: 404, headers: { "content-type": "application/problem+json" } },
  );
}

beforeAll(() => {
  openbot = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
  GlobalRegistrator.register({ url: `http://127.0.0.1:${openbot.port}/` });
});
beforeEach(() => {
  signedIn = false;
  renewals = 0;
  setCurrentOrganization(undefined);
  queryClient.clear();
  localStorage.clear();
  sessionStorage.clear();
  globalThis.fetch = pageFetch();
  configureEmbed({
    apiBaseUrl: `http://127.0.0.1:${openbot.port}`,
    getAssertion: async () => "assertion",
  });
});
afterEach(async () => {
  authedGuardDeps.renew = realRenew;
  resetEmbedForTests();
  await settleReactWork();
  queryClient.clear();
  localStorage.clear();
  globalThis.fetch = nativeFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
  openbot.stop(true);
  setCurrentOrganization("default");
});

/** Runs the guard and returns what it threw, or undefined when it let the visit through. */
async function runGuard(preload = false): Promise<unknown> {
  const { beforeLoad } = AuthedRoute.options as unknown as {
    beforeLoad: (args: unknown) => Promise<unknown>;
  };
  try {
    await beforeLoad({
      context: { queryClient },
      location: { pathname: "/", href: "/" },
      preload,
    });
  } catch (thrown) {
    return thrown;
  }
  return undefined;
}

function redirectOf(thrown: unknown) {
  expect(isRedirect(thrown)).toBe(true);
  return (thrown as { options: { to: string; search?: unknown } }).options;
}

test("a renewal that is accepted, with a person afterwards, lets the visit through", async () => {
  authedGuardDeps.renew = async () => {
    renewals++;
    signedIn = true;
    return "ok";
  };
  expect(await runGuard()).toBeUndefined();
  expect(renewals).toBe(1);
});

test("an accepted renewal leaves unrelated cached answers alone", async () => {
  // Seeded under the organization the renewal settles on, so the entry is the one an unfiltered reset would drop.
  setCurrentOrganization("org_acme");
  queryClient.setQueryData(["unrelated"], "kept");
  authedGuardDeps.renew = async () => {
    signedIn = true;
    return "ok";
  };
  expect(await runGuard()).toBeUndefined();
  expect(queryClient.getQueryData<string>(["unrelated"])).toBe("kept");
});

test("a refusal goes to the refusal page with its code and message", async () => {
  authedGuardDeps.renew = async () => {
    renewals++;
    return { code: "EMBED_ASSERTION_EXPIRED", message: "That has expired." };
  };
  const options = redirectOf(await runGuard());
  expect(options.to).toBe("/embed-refused");
  expect(options.search).toEqual({
    code: "EMBED_ASSERTION_EXPIRED",
    message: "That has expired.",
  });
});

test("an accepted renewal that still leaves nobody signed in goes to the refusal page", async () => {
  authedGuardDeps.renew = async () => "ok";
  const options = redirectOf(await runGuard());
  expect(options.to).toBe("/embed-refused");
});

test("a preload goes to the refusal page without renewing", async () => {
  authedGuardDeps.renew = async () => {
    renewals++;
    return "ok";
  };
  const options = redirectOf(await runGuard(true));
  expect(options.to).toBe("/embed-refused");
  expect(renewals).toBe(0);
});

test("not embedded, nobody signed in still goes to sign-in", async () => {
  resetEmbedForTests();
  authedGuardDeps.renew = async () => {
    renewals++;
    return "ok";
  };
  const options = redirectOf(await runGuard());
  expect(options.to).toBe("/sign");
  expect(renewals).toBe(0);
});
