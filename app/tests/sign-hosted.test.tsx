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
  type AnyRoute,
  createMemoryHistory,
  createRootRouteWithContext,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { cloudSignInDeps } from "@/components/auth/cloud-sign-in";
import { getGetDeploymentResponseMock } from "@/lib/api/generated/organization-settings/organization-settings.msw";
import { GetDeploymentResponse } from "@/lib/api/generated/organization-settings/organization-settings.zod";
import { appConfig } from "@/lib/generated/application-config";
import { queryClient } from "@/query-client";
import type { RouterContext } from "@/router-context";
import { Route as AuthedRoute } from "@/routes/_authed";
import { Route as SignRoute } from "@/routes/sign";
import { nativeFetch, pageFetch } from "./page-fetch";
import { settleReactWork } from "./settle-react-work";

/**
 * The signed-out screen on OpenBot Cloud, and on every other OpenBot.
 *
 * OpenBot Cloud is the OpenBot whose people sign in through OpenBot Cloud's own sign-in
 * (`Deployment.hostedSignIn`, api/openapi/admin-settings.yaml). Its screen offers exactly three
 * choices: signing in to OpenBot Cloud, as a link to /api/auth/hosted/sign-in that brings the person
 * back where sign-in would have; Self-hosted, which opens the OpenBot for Business dialog as
 * Self-hosted OpenBot, with the install guide on open.bot beside its booking calendar; and the way
 * to the OpenBot a person's company already runs. Under them, set apart, OpenBot for Business's
 * Book a demo opens that dialog as OpenBot for Business. It never offers to install OpenBot on this
 * computer. Every other OpenBot keeps the sign-in screen it had.
 *
 * The OpenBot is a real HTTP server on this computer answering `deployment` with an answer checked
 * against the schema generated from the spec, and refusing everything else as nobody is signed in.
 * The app is the real sign-in gate and sign-in screen, on the app's query client and transport.
 */

let deployment: Record<string, unknown>;
const NativeResponse = globalThis.Response;
let openbot: ReturnType<typeof Bun.serve>;
const openDefault = cloudSignInDeps.open;

function answer(request: Request): Response {
  const path = new URL(request.url).pathname;
  if (/^\/api\/v2\/organizations\/[^/]+\/deployment$/.test(path))
    return NativeResponse.json(GetDeploymentResponse.parse(deployment));
  // Nobody is signed in.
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

beforeAll(() => {
  openbot = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: answer });
  // The Business dialog's booking calendar keeps its address but never fetches it.
  GlobalRegistrator.register({
    url: `http://127.0.0.1:${openbot.port}/`,
    settings: { navigation: { disableChildFrameNavigation: true } },
  });
});
beforeEach(() => {
  deployment = {
    ...getGetDeploymentResponseMock(),
    // A Cloud whose configuration also names a social sign-in: still not offered on its screen.
    authProviders: ["google"],
    hostedSignIn: true,
    ssoConfigured: false,
    ssoRequired: false,
  };
  queryClient.clear();
  globalThis.fetch = pageFetch();
});
afterEach(async () => {
  cleanup();
  cloudSignInDeps.open = openDefault;
  await settleReactWork();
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
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

const origin = () => `http://127.0.0.1:${openbot.port}`;

const SIGN_IN = "Sign in or start a free trial";

/** Anything that offers OpenBot on this computer, which OpenBot Cloud's screen never does. */
const SELF_CONTAINED = /self-contained|install|this computer/i;

test("OpenBot Cloud's signed-out screen offers three choices: sign in, Self-hosted, and the company's own OpenBot, then OpenBot for Business, and nothing to install", async () => {
  const view = openApp("/");

  await view.findByRole("heading", { name: "Sign in to OpenBot" });
  const signIn = view.getByRole("link", { name: SIGN_IN });
  expect(signIn.getAttribute("href")).toBe(
    `/api/auth/hosted/sign-in?returnTo=${encodeURIComponent(origin())}`,
  );
  const selfHosted = view.getByRole("button", { name: /^Self-hosted/ });
  const goToIt = view.getByRole("button", { name: "Go to it" });
  // Signing in comes first, Self-hosted after it, and the company's own OpenBot last.
  const after = (first: Element, second: Element) =>
    first.compareDocumentPosition(second) & Node.DOCUMENT_POSITION_FOLLOWING;
  expect(after(signIn, selfHosted)).toBeTruthy();
  expect(after(selfHosted, goToIt)).toBeTruthy();
  // Under them, set apart, OpenBot for Business, where it runs, and its one action.
  const business = view.getByRole("region", { name: "OpenBot for Business" });
  expect(after(goToIt, business)).toBeTruthy();
  expect(business.textContent).toContain("On our cloud or self-hosted.");
  expect(
    within(business)
      .getAllByRole("button")
      .map((button) => button.textContent),
  ).toEqual(["Book a demo"]);

  // Exactly those, and Self-hosted is only its name and its marks: no social sign-in, no company
  // account, and setting it up and booking a session are in its dialog, not on the screen.
  expect(view.getAllByRole("link").map((link) => link.textContent)).toEqual([
    SIGN_IN,
  ]);
  expect(
    view.getAllByRole("button").map((button) => button.textContent),
  ).toEqual(["Self-hosted", "Go to it", "Book a demo"]);
  // Self-hosted says where it runs by the four marks, each named.
  expect(
    within(selfHosted)
      .getAllByRole("img")
      .map((mark) => mark.getAttribute("aria-label")),
  ).toEqual(["AWS", "Azure", "Google Cloud", "Kubernetes"]);
  // OpenBot Cloud is for business too, so Self-hosted is never labelled as Business.
  expect(selfHosted.textContent).not.toContain("Business");
  // The screen never names OpenBot Cloud: Self-hosted under the button says the difference. The trial
  // is in the button's own words, never a line of its own.
  expect(document.body.textContent).not.toContain("OpenBot Cloud");
  expect(document.body.textContent?.match(/trial/gi)).toEqual(["trial"]);
  expect(view.queryByText(/Sign-in isn't set up yet/)).toBeNull();
  expect(document.body.textContent).not.toMatch(SELF_CONTAINED);
  // Every OpenBot on the screen carries the trademark sign, the business row's too, except the
  // plain question under Self-hosted.
  expect(
    document.body.textContent?.replace("Already have OpenBot at work?", ""),
  ).not.toMatch(/OpenBot(?!™)/);
  expect(document.body.textContent).toContain("Already have OpenBot at work?");
  expect(business.textContent).toContain("OpenBot™ for Business");

  // Self-hosted opens the dialog as Self-hosted OpenBot: where it runs, the guide to
  // set it up yourself in a new tab, and beside them the calendar, for a demo or an onboarding
  // session.
  fireEvent.click(selfHosted);
  const dialog = await view.findByRole("dialog", {
    name: "Self-hosted OpenBot",
  });
  expect(dialog.textContent).toContain(
    "Run it in your own cloud or on-prem, on AWS, Azure, Google Cloud or Kubernetes.",
  );
  const setUp = within(dialog).getByRole("link", {
    name: "Set it up yourself",
  });
  expect(setUp.getAttribute("href")).toBe(
    "https://open.bot/resources/enterprise-agent-guide",
  );
  expect(setUp.getAttribute("target")).toBe("_blank");
  expect(setUp.getAttribute("rel")).toBe("noopener noreferrer");
  expect(
    within(dialog).getByRole("heading", {
      name: "Book a demo or an onboarding session",
    }),
  ).toBeTruthy();
  expect(dialog.querySelector('iframe[title="Booking calendar"]')).toBeTruthy();
  // Nothing in it names OpenBot Cloud, the screen's other choice, and every OpenBot in it carries
  // the sign.
  expect(dialog.textContent).not.toMatch(/OpenBot™? Cloud/);
  expect(dialog.textContent).not.toMatch(/OpenBot(?!™)/);
  expect(document.body.textContent).not.toMatch(SELF_CONTAINED);
});

test("OpenBot for Business's Book a demo opens the OpenBot for Business dialog beside its calendar, booked from the sign-in screen", async () => {
  const view = openApp("/");
  const business = await view.findByRole("region", {
    name: "OpenBot for Business",
  });
  fireEvent.click(
    within(business).getByRole("button", { name: "Book a demo" }),
  );
  const dialog = await view.findByRole("dialog", {
    name: "OpenBot for Business",
  });
  expect(
    within(dialog).getByRole("heading", { name: "Book a demo" }),
  ).toBeTruthy();
  const calendar = dialog.querySelector('iframe[title="Booking calendar"]');
  expect(
    new URL(calendar?.getAttribute("src") as string).searchParams.get(
      "utm_content",
    ),
  ).toBe("sign_in");
  // Not Self-hosted OpenBot's page: no guide to set it up from here.
  expect(
    within(dialog).queryByRole("link", { name: "Set it up yourself" }),
  ).toBeNull();
  // Every OpenBot in it carries the sign, after OpenBot as on the screen.
  expect(dialog.textContent).toContain("OpenBot™ for Business");
  expect(dialog.textContent).not.toMatch(/OpenBot(?!™)/);
});

test("sent to sign in while finishing an app's account, OpenBot Cloud's sign-in brings the person back to finish it", async () => {
  const view = openApp("/sign?flow_id=f%201");
  const signIn = await view.findByRole("link", { name: SIGN_IN });
  const returnTo = new URL(
    signIn.getAttribute("href") as string,
    origin(),
  ).searchParams.get("returnTo");
  expect(returnTo).toBe(`${origin()}/api/plugins/arcade/verify?flow_id=f%201`);
});

test("somebody with OpenBot at work types its address and the browser goes there", async () => {
  const opened: string[] = [];
  cloudSignInDeps.open = (address) => opened.push(address);
  const view = openApp("/");
  const user = userEvent.setup({ document: view.container.ownerDocument });
  await user.click(await view.findByRole("button", { name: "Go to it" }));

  // The field it asked for, focused.
  const field = view.getByRole("textbox", {
    name: "Your company's OpenBot address",
  });
  expect(document.activeElement).toBe(field);
  // Said in words anybody can follow, with who to ask.
  const help = document.getElementById(
    field.getAttribute("aria-describedby") as string,
  );
  expect(help?.textContent).toBe(
    "Ask your IT team or whoever set up OpenBot™ at your company for this address.",
  );
  expect(document.body.textContent).not.toMatch(/\b(instance|URL|backend)\b/i);
  const go = () =>
    user.click(
      view.getByRole("button", { name: "Go to your company's OpenBot" }),
    );

  // Not an address: said, and nowhere to go.
  await user.type(field, "not an address");
  await go();
  expect(view.getByRole("alert").textContent).toBe(
    "Enter your company's OpenBot™ address, such as openbot.example.com.",
  );
  // OpenBot Cloud's own address: they are already here.
  await user.clear(field);
  await user.type(field, origin());
  await go();
  expect(view.getByRole("alert").textContent).toBe(
    "That's OpenBot™ Cloud. Sign in above.",
  );
  expect(opened).toEqual([]);

  // No scheme is https, as OpenBot Desktop reads it.
  await user.clear(field);
  await user.type(field, " openbot.acme.example ");
  await go();
  expect(opened).toEqual(["https://openbot.acme.example/"]);
});

test("an OpenBot that isn't OpenBot Cloud keeps its own sign-in screen", async () => {
  for (const hostedSignIn of [false, undefined]) {
    deployment = { ...deployment, hostedSignIn };
    if (hostedSignIn === undefined) delete deployment.hostedSignIn;
    queryClient.clear();
    const view = openApp("/");
    await view.findByRole("heading", {
      name: `Sign in to ${appConfig.brand.productName}`,
    });
    // Its configured ways in, and nothing of OpenBot Cloud's.
    expect(
      view.getAllByRole("button").map((button) => button.textContent),
    ).toEqual(["Continue with Google"]);
    expect(view.queryAllByRole("link")).toEqual([]);
    expect(
      view.queryByText(/OpenBot Cloud|OpenBot for Business|Self-hosted/),
    ).toBeNull();
    expect(view.queryByText(/Already have OpenBot at work/)).toBeNull();
    cleanup();
  }
});

test("every sign-in the server offers is drawn with its name, in the server's order, never without one", async () => {
  deployment = {
    ...deployment,
    hostedSignIn: false,
    authProviders: ["google", "apple", "microsoft", "okta"],
  };
  const view = openApp("/");
  await view.findByRole("heading", {
    name: `Sign in to ${appConfig.brand.productName}`,
  });
  expect(
    view.getAllByRole("button").map((button) => button.textContent),
  ).toEqual([
    "Continue with Google",
    "Continue with Apple",
    "Continue with Microsoft",
    "Continue with Okta",
  ]);
  expect(view.queryByText(/undefined/)).toBeNull();
});

test("OpenBot Cloud never says its sign-in isn't set up, whatever else is configured", async () => {
  deployment = { ...deployment, authProviders: [] };
  const view = openApp("/");
  await view.findByRole("link", { name: SIGN_IN });
  await waitFor(() =>
    expect(view.queryByText(/Sign-in isn't set up yet/)).toBeNull(),
  );
});
