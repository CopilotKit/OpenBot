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
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { ListOrganizationsResponse } from "@/lib/api/generated/organizations/organizations.zod";
import { configureEmbed, resetEmbedForTests } from "@/lib/embed/config";
import {
  EMBED_SESSION_PATH,
  EMBED_SIGNED_OUT,
  embedSessionDeps,
  markEmbeddedSignedOut,
  renewEmbedSession,
} from "@/lib/embed/session";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { Route as AuthedRoute, authedGuardDeps } from "@/routes/_authed";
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
/** The host's assertions asked for, and the sessions asked for with them. */
let assertions: number;
let sessionPosts: number;
/** How OpenBot answers a session asked for: accepted, or refused with this. */
let sessionAnswer: "accept" | { code: string; message: string };
const realRenew = authedGuardDeps.renew;
const realSessionDeps = { ...embedSessionDeps };
/** Run as OpenBot answers a session asked for, before the answer goes back. */
let duringSessionPost: (() => void) | undefined;
/** Sign-outs asked of OpenBot, which this server never serves: each is refused. */
let signOuts: number;
/** Every path asked of OpenBot, in order. */
let asked: string[];

async function answer(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  asked.push(path);
  if (path === "/api/auth/sign-out") signOuts++;
  if (path === EMBED_SESSION_PATH) {
    sessionPosts++;
    duringSessionPost?.();
    if (sessionAnswer === "accept") {
      signedIn = true;
      return NativeResponse.json({}, { status: 201 });
    }
    return NativeResponse.json(sessionAnswer, { status: 403 });
  }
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
  // Which design to draw: OpenBot answers the organization's deployment as it always does.
  if (path === "/api/v2/organizations/org_acme/deployment")
    return NativeResponse.json(
      GetDeploymentResponse.parse({
        ...getGetDeploymentResponseMock(),
        edition: "team",
        redesign: false,
      }),
    );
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
  duringSessionPost = undefined;
  signOuts = 0;
  asked = [];
  embedSessionDeps.retryDelayMs = 0;
  signedIn = false;
  renewals = 0;
  assertions = 0;
  sessionPosts = 0;
  sessionAnswer = {
    code: "EMBED_ASSERTION_EXPIRED",
    message: "That has expired.",
  };
  setCurrentOrganization(undefined);
  queryClient.clear();
  localStorage.clear();
  sessionStorage.clear();
  globalThis.fetch = pageFetch();
  configureEmbed({
    apiBaseUrl: `http://127.0.0.1:${openbot.port}`,
    getAssertion: async () => {
      assertions++;
      return "assertion";
    },
  });
});
afterEach(async () => {
  authedGuardDeps.renew = realRenew;
  Object.assign(embedSessionDeps, realSessionDeps);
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
async function runGuard(preload = false, href = "/"): Promise<unknown> {
  const { beforeLoad } = AuthedRoute.options as unknown as {
    beforeLoad: (args: unknown) => Promise<unknown>;
  };
  try {
    await beforeLoad({
      context: { queryClient },
      location: { pathname: new URL(href, "http://x").pathname, href },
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

test("a refusal goes to the refusal page with its code, never its message", async () => {
  authedGuardDeps.renew = async () => {
    renewals++;
    return { code: "EMBED_ASSERTION_EXPIRED", message: "That has expired." };
  };
  const options = redirectOf(await runGuard());
  expect(options.to).toBe("/embed-refused");
  expect(options.search).toEqual({
    code: "EMBED_ASSERTION_EXPIRED",
    next: "/",
  });
});

test("the refusal page is told where the person was headed", async () => {
  authedGuardDeps.renew = async () => ({ code: "EMBED_X", message: "No." });
  const options = redirectOf(await runGuard(false, "/channel/c1?tab=files"));
  expect(options.search).toMatchObject({ next: "/channel/c1?tab=files" });
});

test("a refusal asks the host once and OpenBot once, though the read before the renewal was refused too", async () => {
  const options = redirectOf(await runGuard());
  expect(options.to).toBe("/embed-refused");
  expect(options.search).toMatchObject({ code: "EMBED_ASSERTION_EXPIRED" });
  expect(assertions).toBe(1);
  expect(sessionPosts).toBe(1);
});

test("an accepted renewal asks the host once and lets the visit through", async () => {
  sessionAnswer = "accept";
  expect(await runGuard()).toBeUndefined();
  expect(assertions).toBe(1);
  expect(sessionPosts).toBe(1);
});

test("a preload neither asks the host nor OpenBot for a session", async () => {
  sessionAnswer = "accept";
  const options = redirectOf(await runGuard(true));
  expect(options.to).toBe("/embed-refused");
  expect(assertions).toBe(0);
  expect(sessionPosts).toBe(0);
});

test("after signing out here, a visit is shown it is signed out and asks the host for nothing", async () => {
  sessionAnswer = "accept";
  markEmbeddedSignedOut();
  const options = redirectOf(await runGuard());
  expect(options.to).toBe("/embed-refused");
  expect(options.search).toMatchObject({ code: EMBED_SIGNED_OUT });
  expect(assertions).toBe(0);
  expect(sessionPosts).toBe(0);
});

test("after signing out here, the host configuring the app again lets it renew", async () => {
  sessionAnswer = "accept";
  markEmbeddedSignedOut();
  configureEmbed({
    apiBaseUrl: `http://127.0.0.1:${openbot.port}`,
    getAssertion: async () => {
      assertions++;
      return "fresh";
    },
  });
  expect(await runGuard()).toBeUndefined();
  expect(assertions).toBe(1);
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

test("a person who signed out is refused before anybody is read, though a session is still there", async () => {
  signedIn = true;
  markEmbeddedSignedOut();
  const options = redirectOf(await runGuard(false, "/channel/c1"));
  expect(options.to).toBe("/embed-refused");
  expect(options.search).toMatchObject({ code: EMBED_SIGNED_OUT });
  expect(asked).toEqual([]);
});

test("a session started as the person signed out, that OpenBot would not end, never shows the app", async () => {
  sessionAnswer = "accept";
  // The person signs out while OpenBot is starting the session the renewal asked for.
  duringSessionPost = () => markEmbeddedSignedOut();
  /*
   * Better Auth's client keeps the page origin it loaded with, which another test file may have
   * set, so OpenBot's refusal to end the session is answered here rather than over the wire.
   */
  embedSessionDeps.signOut = async () => {
    signOuts++;
    return { error: { status: 500, message: "Server error" } };
  };
  expect(await renewEmbedSession()).toMatchObject({ code: EMBED_SIGNED_OUT });
  // Ending it again was refused every time it was tried, so the session is still there.
  expect(signOuts).toBe(3);
  expect(signedIn).toBe(true);
  const options = redirectOf(await runGuard());
  expect(options.to).toBe("/embed-refused");
  expect(options.search).toMatchObject({ code: EMBED_SIGNED_OUT });
});
