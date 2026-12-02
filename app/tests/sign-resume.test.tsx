import { afterAll, afterEach, beforeAll, expect, mock, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Navigate,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authKeys } from "@/lib/auth/queries";
import {
  resumeUrlFor,
  type ShellReturnSearch,
  shellHandoffPathFor,
  signInReturnUrlFor,
} from "@/lib/auth/resume";

/*
 * The Better Auth client is replaced at the module boundary: its fetch is captured when it is built,
 * so a test cannot intercept the request. What this pins is what the screen hands the starter.
 */
type SignInSpy = (
  provider: string,
  start: unknown,
  callbackURL?: string,
) => Promise<void>;
type DomainSignInSpy = (
  email: string,
  start: unknown,
  callbackURL?: string,
) => Promise<void>;
const realAuthClient = { ...(await import("@/lib/auth/client")) };
let signInSpy: SignInSpy = async () => {};
let domainSignInSpy: DomainSignInSpy = async () => {};
/*
 * BOTH LEGS ARE SPIED, AND NEITHER IS A NO-OP. Replacing the module is how the screen is tested at
 * all, but a replacement nobody asserts against tests nothing: `signInWithEmailDomain` stood here
 * as `async () => {}` while the SSO form's callbackURL went unpinned, so the screen could stop
 * passing the resume URL and this file stayed green. What the module boundary cannot see — the
 * real client dropping a callbackURL it was handed — is pinned in `auth-client.test.ts`, which
 * drives the real functions through their injectable starter. The two together cover the handoff.
 */
mock.module("@/lib/auth/client", () => ({
  providerName: () => "Google",
  signInWith: (...args: Parameters<SignInSpy>) => signInSpy(...args),
  signInWithEmailDomain: (...args: Parameters<DomainSignInSpy>) =>
    domainSignInSpy(...args),
}));
const { Route } = await import("@/routes/sign");

beforeAll(() => {
  GlobalRegistrator.register();
  // happy-dom starts at about:blank, whose origin is "null": nothing to build a callback URL on.
  (
    window as unknown as { happyDOM: { setURL(url: string): void } }
  ).happyDOM.setURL("http://localhost:3010/");
});
afterEach(() => {
  cleanup();
});
afterAll(() => {
  // Module mocks are process-wide in bun: hand the real client back to whatever runs next.
  mock.module("@/lib/auth/client", () => realAuthClient);
  GlobalRegistrator.unregister();
});

/*
 * THE HANDLE IS A VALUE, NEVER A DESTINATION: it is encoded into a path this code builds on this
 * origin, so what arrives in a URL cannot decide where the browser goes.
 */
test("resumeUrlFor puts an encoded handle on the verifier, and is the origin without one", () => {
  expect(resumeUrlFor("https://app.example", "a b&c/../d")).toBe(
    "https://app.example/api/plugins/arcade/verify?flow_id=a%20b%26c%2F..%2Fd",
  );
  expect(resumeUrlFor("https://app.example", undefined)).toBe(
    "https://app.example",
  );
  expect(resumeUrlFor("https://app.example", "")).toBe("https://app.example");
  // A hostile handle stays a value on this origin.
  const hostile = resumeUrlFor("https://app.example", "https://evil.test/");
  expect(new URL(hostile).origin).toBe("https://app.example");
  // Length-capped.
  expect(
    resumeUrlFor("https://app.example", "x".repeat(5000)).length,
  ).toBeLessThan(600);
});

test("validateSearch keeps the handle whatever shape the router parsed it into", () => {
  const validate = Route.options.validateSearch as (s: unknown) => object;
  expect(validate({ flow_id: "abc" })).toEqual({ flow_id: "abc" });
  /*
   * THE ROUTER JSON-PARSES SEARCH VALUES, so a handle the vendor happened to mint out of digits
   * arrives as a number and a JSON-shaped one as an object. Both are still the text the verifier
   * sent; dropping them is losing the correlation for whichever ids the generator happens to emit.
   */
  expect(validate({ flow_id: 12345 })).toEqual({ flow_id: "12345" });
  expect(validate({ flow_id: { a: 1 } })).toEqual({ flow_id: '{"a":1}' });
  expect(validate({ flow_id: ["a"] })).toEqual({ flow_id: '["a"]' });
  expect(validate({ flow_id: true })).toEqual({ flow_id: "true" });
  expect("flow_id" in validate({})).toBe(false);
});

/** The whole return leg: what the verifier put in the URL is what sign-in carries back to it. */
test("a numeric or JSON-shaped handle survives the round trip to the verifier", async () => {
  const validate = Route.options.validateSearch as (s: unknown) => {
    flow_id?: string;
  };
  const numeric = await redirectFrom(validate({ flow_id: 12345 }));
  expect(numeric.options.href).toBe("/api/plugins/arcade/verify?flow_id=12345");
  const shaped = await redirectFrom(validate({ flow_id: { a: 1 } }));
  expect(shaped.options.href).toBe(
    `/api/plugins/arcade/verify?flow_id=${encodeURIComponent('{"a":1}')}`,
  );
});

function signedInContext() {
  const queryClient = new QueryClient();
  queryClient.setQueryData(authKeys.currentUser(), { id: "u1" });
  return { queryClient };
}

async function redirectFrom(search: { flow_id?: string } & ShellReturnSearch) {
  const beforeLoad = Route.options.beforeLoad as (a: unknown) => Promise<void>;
  try {
    await beforeLoad({ context: signedInContext(), search });
  } catch (thrown) {
    return thrown as { options: { to?: string; href?: string } };
  }
  throw new Error("expected a redirect");
}

test("a signed-in arrival with a handle goes to the verifier, without one to /", async () => {
  const withHandle = await redirectFrom({ flow_id: "f 1" });
  expect(withHandle.options.href).toBe(
    "/api/plugins/arcade/verify?flow_id=f%201",
  );
  const without = await redirectFrom({});
  expect(without.options.to).toBe("/");
  expect(without.options.href).toBeUndefined();
});

/** The sign screen on `/sign?flow_id=h1`, with whichever ways in the deployment offers. */
function renderSignScreen(options: {
  providers: string[];
  sso: boolean;
  ssoRequired: boolean;
  /** Where the screen is opened: `/sign?flow_id=h1` unless said. */
  entry?: string;
}) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(authKeys.providers(), options);

  queryClient.setQueryData(authKeys.currentUser(), null);
  const root = createRootRoute();
  const sign = Route.update({
    id: "/sign",
    path: "/sign",
    getParentRoute: () => root,
  } as never);
  // The route tree is assembled by hand, so its types cannot describe it.
  const router = createRouter({
    routeTree: root.addChildren([sign]),
    context: { queryClient },
    history: createMemoryHistory({
      initialEntries: [options.entry ?? "/sign?flow_id=h1"],
    }),
  } as never) as never;
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return {
    view,
    user: userEvent.setup({ document: view.container.ownerDocument }),
  };
}

/** Where a press on this screen has to send the browser back to, with `?flow_id=h1` carried in. */
const RESUME_URL = "/api/plugins/arcade/verify?flow_id=h1";

test("the sign-in starter gets the resume URL as its callbackURL", async () => {
  const asked: string[] = [];
  signInSpy = async (_provider, _start, callbackURL) => {
    asked.push(callbackURL ?? "");
  };

  const { view, user } = renderSignScreen({
    providers: ["google"],
    sso: false,
    ssoRequired: false,
  });
  await user.click(await view.findByText(/Continue with Google/));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toBe(`${window.location.origin}${RESUME_URL}`);
});

/**
 * The company-account way in resumes too, and it was the leg nothing watched.
 *
 * A deployment whose people arrive through their own IdP has no provider buttons to press, so the
 * form below them IS the sign-in for everybody there. Leaving its callbackURL unpinned meant the
 * resume could be dropped for exactly those deployments and every test stayed green.
 */
test("the company-account form gets the resume URL as its callbackURL", async () => {
  const asked: string[] = [];
  domainSignInSpy = async (_email, _start, callbackURL) => {
    asked.push(callbackURL ?? "");
  };

  const { view, user } = renderSignScreen({
    providers: [],
    sso: true,
    ssoRequired: false,
  });
  await user.type(
    await view.findByPlaceholderText("you@company.com"),
    "someone@company.com",
  );
  await user.click(await view.findByText(/Continue with your company account/));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toBe(`${window.location.origin}${RESUME_URL}`);
});

/*
 * THE RETURN LEG HAS TO ACTUALLY ARRIVE.
 *
 * The verifier is an API path, not a route in this app's tree. A redirect the router is left to
 * handle inside the app therefore matches nothing, and `__root.tsx`'s `notFoundComponent` sends an
 * unknown address home — so somebody who was asked to sign in half-way through connecting an app
 * signs in and lands on the home screen, with the authorization they started left behind and
 * nothing said about it. Only a document navigation reaches the verifier at all, which is why this
 * asserts on WHERE THE BROWSER ENDS UP rather than on the shape of the thrown redirect.
 */
test("a signed-in arrival with a handle lands on the verifier, not back on the home screen", async () => {
  const queryClient = new QueryClient();
  queryClient.setQueryData(authKeys.currentUser(), { id: "u1" });
  queryClient.setQueryData(authKeys.providers(), {
    providers: ["google"],
    sso: false,
    ssoRequired: false,
  });

  // Leaving the single-page app is an assignment to `window.location`; record it rather than ask
  // happy-dom to fetch a path no server is listening on in this test.
  const left: string[] = [];
  const realLocation = window.location;
  Object.defineProperty(window, "location", {
    configurable: true,
    value: {
      origin: realLocation.origin,
      get href() {
        return left.at(-1) ?? `${realLocation.origin}/sign?flow_id=h1`;
      },
      set href(url: string) {
        left.push(url);
      },
      replace: (url: string) => left.push(url),
      assign: (url: string) => left.push(url),
    },
  });

  const root = createRootRoute({
    component: () => <Outlet />,
    // Mirrors app/src/routes/__root.tsx: an address this build does not know goes home.
    notFoundComponent: () => <Navigate replace to="/" />,
  });
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <p>home</p>,
  });
  const sign = Route.update({
    id: "/sign",
    path: "/sign",
    getParentRoute: () => root,
  } as never);
  // The route tree is assembled by hand, so its types cannot describe it.
  const router = createRouter({
    routeTree: root.addChildren([home, sign]),
    context: { queryClient },
    history: createMemoryHistory({ initialEntries: ["/sign?flow_id=h1"] }),
  } as never) as never;

  try {
    render(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );
    // Where the browser is: the document it was sent to, or the in-app location when it was never
    // sent anywhere.
    const destination = () =>
      left.at(-1) ??
      (router as unknown as { state: { location: { href: string } } }).state
        .location.href;
    await waitFor(() => expect(destination()).not.toContain("/sign"));
    expect(destination()).toBe("/api/plugins/arcade/verify?flow_id=h1");
    // And it got there by leaving the app, which is the only way the verifier is ever requested.
    expect(left).toEqual(["/api/plugins/arcade/verify?flow_id=h1"]);
  } finally {
    Object.defineProperty(window, "location", {
      configurable: true,
      value: realLocation,
    });
  }
});

/*
 * A PHONE APP'S SIGN-IN SHEET, LANDING ON /sign (the server's docs/shell-sign-in.md, "Returning
 * through /sign"). The server hands it `shell_challenge`, `shell_platform` and `shell_callback`; once
 * signed in, the sheet goes on to the hand-off on this origin, built from those values once they
 * check out, rather than into the web app inside the sheet.
 */
const CHALLENGE = "E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM";
const HANDOFF = `/api/auth/shell/handoff?challenge=${CHALLENGE}&platform=ios&callback=https`;

test("well-formed sheet values build the hand-off's path, in the doc's order, the optional ones only when given", () => {
  expect(
    shellHandoffPathFor({
      shell_challenge: CHALLENGE,
      shell_platform: "ios",
      shell_callback: "https",
    }),
  ).toBe(HANDOFF);
  expect(shellHandoffPathFor({ shell_challenge: CHALLENGE })).toBe(
    `/api/auth/shell/handoff?challenge=${CHALLENGE}`,
  );
  expect(
    shellHandoffPathFor({
      shell_challenge: CHALLENGE,
      shell_platform: "android",
    }),
  ).toBe(`/api/auth/shell/handoff?challenge=${CHALLENGE}&platform=android`);
});

test("malformed sheet values are ignored, all 3 together", () => {
  for (const search of [
    { shell_challenge: CHALLENGE.slice(1) },
    { shell_challenge: `${CHALLENGE}x` },
    { shell_challenge: `${CHALLENGE.slice(1)}=` },
    { shell_challenge: `${CHALLENGE.slice(1)}/` },
    { shell_challenge: CHALLENGE, shell_platform: "web" },
    { shell_challenge: CHALLENGE, shell_callback: "scheme" },
    { shell_challenge: CHALLENGE, shell_callback: "https://elsewhere.example" },
    { shell_platform: "ios", shell_callback: "https" },
  ])
    expect(shellHandoffPathFor(search)).toBeNull();
});

test("the sheet's hand-off wins over a flow handle; without sheet values, the resume is as before", () => {
  const origin = "https://openbot.example";
  expect(
    signInReturnUrlFor(origin, {
      flow_id: "h1",
      shell_challenge: CHALLENGE,
      shell_platform: "ios",
      shell_callback: "https",
    }),
  ).toBe(`${origin}${HANDOFF}`);
  expect(signInReturnUrlFor(origin, { flow_id: "h1" })).toBe(
    resumeUrlFor(origin, "h1"),
  );
  expect(signInReturnUrlFor(origin, {})).toBe(origin);
  expect(
    signInReturnUrlFor(origin, { shell_challenge: "short", flow_id: "h1" }),
  ).toBe(resumeUrlFor(origin, "h1"));
});

test("the sheet's hand-off wins over the page somebody was on; without sheet values, sign-in returns there", () => {
  const origin = "https://openbot.example";
  expect(
    signInReturnUrlFor(origin, {
      next: "/bots?tab=mine",
      shell_challenge: CHALLENGE,
      shell_platform: "ios",
      shell_callback: "https",
    }),
  ).toBe(`${origin}${HANDOFF}`);
  expect(signInReturnUrlFor(origin, { next: "/bots?tab=mine" })).toBe(
    `${origin}/bots?tab=mine`,
  );
  // Malformed sheet values are ignored, and the page is still returned to.
  expect(
    signInReturnUrlFor(origin, { shell_challenge: "short", next: "/bots" }),
  ).toBe(`${origin}/bots`);
  // An address on another origin is no return address, with or without sheet values.
  expect(signInReturnUrlFor(origin, { next: "//evil.example/x" })).toBe(origin);
});

test("a sign-in press with well-formed sheet values comes back to the hand-off", async () => {
  const asked: string[] = [];
  signInSpy = async (_provider, _start, callbackURL) => {
    asked.push(callbackURL ?? "");
  };
  const { view, user } = renderSignScreen({
    providers: ["google"],
    sso: false,
    ssoRequired: false,
    entry: `/sign?shell_challenge=${CHALLENGE}&shell_platform=ios&shell_callback=https`,
  });
  await user.click(await view.findByText(/Continue with Google/));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toBe(`${window.location.origin}${HANDOFF}`);
});

test("a sign-in press with malformed sheet values comes back as it would without them", async () => {
  const asked: string[] = [];
  signInSpy = async (_provider, _start, callbackURL) => {
    asked.push(callbackURL ?? "");
  };
  const { view, user } = renderSignScreen({
    providers: ["google"],
    sso: false,
    ssoRequired: false,
    entry: `/sign?shell_challenge=${CHALLENGE}&shell_callback=evil`,
  });
  await user.click(await view.findByText(/Continue with Google/));
  await waitFor(() => expect(asked).toHaveLength(1));
  expect(asked[0]).toBe(window.location.origin);
});

test("already signed in with sheet values: a document navigation to the hand-off", async () => {
  const validate = Route.options.validateSearch as (
    s: unknown,
  ) => ShellReturnSearch & { flow_id?: string };
  const onward = (await redirectFrom(
    validate({
      flow_id: "h1",
      shell_challenge: CHALLENGE,
      shell_platform: "ios",
      shell_callback: "https",
    }),
  )) as { options: { href?: string; reloadDocument?: boolean } };
  expect(onward.options.href).toBe(HANDOFF);
  expect(onward.options.reloadDocument).toBe(true);
  // Malformed: the flow handle's resume, as before.
  const asBefore = await redirectFrom(
    validate({ flow_id: "h1", shell_challenge: "nope" }),
  );
  expect(asBefore.options.href).toBe("/api/plugins/arcade/verify?flow_id=h1");
});

test("already signed in with sheet values and a page to return to: the hand-off, not the page", async () => {
  const validate = Route.options.validateSearch as (
    s: unknown,
  ) => ShellReturnSearch & { flow_id?: string; next?: string };
  const onward = (await redirectFrom(
    validate({
      next: "/bots",
      shell_challenge: CHALLENGE,
      shell_platform: "ios",
      shell_callback: "https",
    }),
  )) as { options: { href?: string; reloadDocument?: boolean } };
  expect(onward.options.href).toBe(HANDOFF);
  expect(onward.options.reloadDocument).toBe(true);
  // Malformed sheet values: on to the page, as without them.
  const toThePage = (await redirectFrom(
    validate({ next: "/bots", shell_challenge: "nope" }),
  )) as { options: { href?: string; reloadDocument?: boolean } };
  expect(toThePage.options.href).toBe("/bots");
  expect(toThePage.options.reloadDocument).toBeUndefined();
});

test("already signed in: the phone app's hand-off comes before OpenBot Desktop's sign-in in this browser", async () => {
  const validate = Route.options.validateSearch as (
    s: unknown,
  ) => ShellReturnSearch & { flow_id?: string; next?: string };
  const DESKTOP = "/api/auth/window/sign-in?code=abc";
  // Without sheet values, Desktop's sign-in is a document navigation, as on main.
  const desktop = (await redirectFrom(validate({ next: DESKTOP }))) as {
    options: { href?: string; reloadDocument?: boolean };
  };
  expect(desktop.options.href).toBe(DESKTOP);
  expect(desktop.options.reloadDocument).toBe(true);
  // With well-formed sheet values the sheet is the phone app's: on to its hand-off.
  const sheet = (await redirectFrom(
    validate({
      next: DESKTOP,
      shell_challenge: CHALLENGE,
      shell_platform: "android",
    }),
  )) as { options: { href?: string; reloadDocument?: boolean } };
  expect(sheet.options.href).toBe(
    `/api/auth/shell/handoff?challenge=${CHALLENGE}&platform=android`,
  );
  expect(sheet.options.reloadDocument).toBe(true);
  // Malformed sheet values move nothing: Desktop's sign-in goes ahead.
  const ignored = (await redirectFrom(
    validate({ next: DESKTOP, shell_challenge: "nope" }),
  )) as { options: { href?: string; reloadDocument?: boolean } };
  expect(ignored.options.href).toBe(DESKTOP);
  expect(ignored.options.reloadDocument).toBe(true);
});
