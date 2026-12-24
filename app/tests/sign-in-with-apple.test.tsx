import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  type AnyRoute,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import type { RouterContext } from "@/router-context";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

/**
 * Sign in with Apple, on the sign-in screen of an OpenBot that offers it.
 *
 * The OpenBot is a real HTTP server on this computer. It answers `deployment` with an answer checked
 * against the schema generated from the spec, and Better Auth's start of a social sign-in
 * (POST /api/auth/sign-in/social) as Better Auth answers it: the provider's address to go to. The
 * app is the real sign-in gate, the real sign-in screen and the real Better Auth client, on the
 * app's query client and transport. Where the browser is sent is recorded rather than followed.
 *
 * The page's address is the server's before the app loads, so the Better Auth client is built on it
 * as it is in a browser.
 */

/** Apple's logo, as Apple's own Sign in with Apple button for the web draws it (appleid.auth.js, medium). */
const APPLE_LOGO =
  "M15.7099491,14.8846154 C16.5675461,14.8846154 17.642562,14.3048315 18.28274,13.5317864 C18.8625238,12.8312142 19.2852829,11.852829 19.2852829,10.8744437 C19.2852829,10.7415766 19.2732041,10.6087095 19.2490464,10.5 C18.2948188,10.5362365 17.1473299,11.140178 16.4588366,11.9494596 C15.9152893,12.56548 15.4200572,13.5317864 15.4200572,14.5222505 C15.4200572,14.6671964 15.4442149,14.8121424 15.4562937,14.8604577 C15.5166879,14.8725366 15.6133185,14.8846154 15.7099491,14.8846154 Z M12.6902416,29.5 C13.8618881,29.5 14.3812778,28.714876 15.8428163,28.714876 C17.3285124,28.714876 17.6546408,29.4758423 18.9591545,29.4758423 C20.2395105,29.4758423 21.0971074,28.292117 21.9063891,27.1325493 C22.8123013,25.8038779 23.1867451,24.4993643 23.2109027,24.4389701 C23.1263509,24.4148125 20.6743484,23.4122695 20.6743484,20.5979021 C20.6743484,18.1579784 22.6069612,17.0588048 22.7156707,16.974253 C21.4353147,15.1382708 19.490623,15.0899555 18.9591545,15.0899555 C17.5217737,15.0899555 16.3501271,15.9596313 15.6133185,15.9596313 C14.8161157,15.9596313 13.7652575,15.1382708 12.521138,15.1382708 C10.1536872,15.1382708 7.75,17.0950413 7.75,20.7911634 C7.75,23.0861411 8.64383344,25.513986 9.74300699,27.0842339 C10.6851558,28.4129053 11.5065162,29.5 12.6902416,29.5 Z";

/** Where Apple's sign-in starts, as the server hands it back. */
const AT_APPLE =
  "https://appleid.apple.com/auth/authorize?response_type=code&response_mode=form_post&client_id=bot.example.web&state=s1";

const NativeResponse = globalThis.Response;
let deployment: Record<string, unknown>;
/** Each start of a social sign-in the server was asked for, as it was sent. */
const started: unknown[] = [];

function refuseAsSignedOut(): Response {
  return new NativeResponse(
    JSON.stringify({
      status: 401,
      code: "UNAUTHENTICATED",
      detail: "Sign in to OpenBot.",
    }),
    {
      status: 401,
      headers: { "content-type": "application/problem+json" },
    },
  );
}

async function answer(request: Request): Promise<Response> {
  const path = new URL(request.url).pathname;
  if (/^\/api\/v2\/organizations\/[^/]+\/deployment$/.test(path))
    return NativeResponse.json(GetDeploymentResponse.parse(deployment));
  if (path === "/api/auth/sign-in/social" && request.method === "POST") {
    started.push(await request.json());
    return NativeResponse.json({ url: AT_APPLE, redirect: true });
  }
  return refuseAsSignedOut();
}

const openbot = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
const origin = `http://127.0.0.1:${openbot.port}`;
GlobalRegistrator.register({ url: `${origin}/` });
const { queryClient } = await import("@/query-client");
const { Route: AuthedRoute } = await import("@/routes/_authed");
const { Route: SignRoute } = await import("@/routes/sign");

/** Where the browser was sent away to, recorded instead of followed. */
const sentTo: string[] = [];
const realLocation = window.location;

beforeEach(() => {
  deployment = {
    ...getGetDeploymentResponseMock(),
    authProviders: ["google", "apple"],
    hostedSignIn: false,
    ssoConfigured: false,
    ssoRequired: false,
  };
  started.length = 0;
  sentTo.length = 0;
  queryClient.clear();
  globalThis.fetch = pageFetch();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: new Proxy(realLocation, {
      get: (target, key) =>
        key === "href"
          ? (sentTo.at(-1) ?? target.href)
          : Reflect.get(target, key),
      set: (target, key, value) => {
        if (key === "href") sentTo.push(String(value));
        else Reflect.set(target, key, value);
        return true;
      },
    }),
  });
});
afterEach(async () => {
  cleanup();
  await settleReactWork();
  Object.defineProperty(window, "location", {
    configurable: true,
    value: realLocation,
  });
  queryClient.clear();
  globalThis.fetch = nativeFetch;
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
  openbot.stop(true);
});

/** The app opened at `start`: the real sign-in gate in front of a home, and the sign-in screen. */
function openApp(start: string) {
  const root = createRootRouteWithContext<RouterContext>()({
    component: Outlet,
  });
  const gate = AuthedRoute.options as unknown as Record<string, unknown>;
  const authed = createRoute({
    id: "_authed",
    getParentRoute: () => root,
    component: Outlet,
    ...{ beforeLoad: gate.beforeLoad },
  } as never) as unknown as AnyRoute;
  const home = createRoute({
    getParentRoute: () => authed,
    path: "/",
    component: () => <p>The app</p>,
  } as never) as unknown as AnyRoute;
  const sign = SignRoute.options as unknown as Record<string, unknown>;
  const signIn = createRoute({
    getParentRoute: () => root,
    path: "/sign",
    ...{
      validateSearch: sign.validateSearch,
      beforeLoad: sign.beforeLoad,
      component: sign.component,
    },
  } as never) as unknown as AnyRoute;
  const router = createRouter({
    routeTree: root.addChildren([authed.addChildren([home]), signIn]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { queryClient },
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return {
    view,
    user: userEvent.setup({ document: view.container.ownerDocument }),
  };
}

describe("Sign in with Apple", () => {
  test("offered by the server, it is a Continue with Apple button with Apple's logo that sends the browser to Apple", async () => {
    const { view, user } = openApp("/");

    const apple = await view.findByRole("button", {
      name: "Continue with Apple",
    });
    // Beside the others, in the server's order.
    expect(
      view.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Continue with Google", "Continue with Apple"]);
    // Apple's own logo, in the title's colour, hidden from a screen reader the title already tells.
    const mark = apple.querySelector('[data-provider-mark="apple"]');
    expect(mark?.getAttribute("aria-hidden")).toBe("true");
    const logo = mark?.querySelector("svg path");
    expect(logo?.getAttribute("d")).toBe(APPLE_LOGO);
    expect(logo?.getAttribute("fill")).toBe("currentColor");

    await user.click(apple);

    // Better Auth's social sign-in, for Apple, coming back to this page's address.
    await waitFor(() => expect(started).toHaveLength(1));
    expect(started[0]).toMatchObject({
      provider: "apple",
      callbackURL: origin,
    });
    // And the browser goes to Apple.
    await waitFor(() => expect(sentTo).toEqual([AT_APPLE]));
  });

  test("while Apple opens, its title stays Continue with Apple, the only titles Apple allows", async () => {
    // A server slow to answer, so the screen is seen while Apple opens.
    let release: () => void = () => {};
    const held = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fast = globalThis.fetch;
    globalThis.fetch = (async (
      input: RequestInfo | URL,
      init?: RequestInit,
    ) => {
      if (String(input).includes("/sign-in/social")) await held;
      return fast(input, init);
    }) as typeof fetch;

    const { view, user } = openApp("/");
    const apple = await view.findByRole("button", {
      name: "Continue with Apple",
    });
    await user.click(apple);
    await waitFor(() => expect(apple.getAttribute("aria-busy")).toBe("true"));
    expect(apple.textContent).toBe("Continue with Apple");
    // The other buttons wait.
    expect(
      view
        .getByRole("button", { name: "Continue with Google" })
        .hasAttribute("disabled"),
    ).toBe(true);
    release();
    await waitFor(() => expect(sentTo).toEqual([AT_APPLE]));
  });

  test("not offered by the server, there is no Apple button", async () => {
    deployment = { ...deployment, authProviders: ["google", "microsoft"] };
    const { view } = openApp("/");

    await view.findByRole("button", { name: "Continue with Google" });
    expect(
      view.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Continue with Google", "Continue with Microsoft"]);
    expect(view.queryByText(/Apple/)).toBeNull();
    expect(document.querySelector('[data-provider-mark="apple"]')).toBeNull();
  });
});
