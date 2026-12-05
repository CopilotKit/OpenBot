import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { authKeys } from "@/lib/auth/queries";
import { organizationKeys } from "@/lib/organizations/queries";
import { queryClient } from "@/query-client";
import { EMBED_SIGNED_OUT } from "@/lib/embed/session";
import {
  Route as EmbedRefusedRoute,
  embedRefusedDeps,
  embedRefusedDestination,
} from "@/routes/embed-refused";
import { settleReactWork } from "./settle-react-work";

/** The page an embedded sign-in that was refused lands on, with a home to go back to. */

const renewDefault = embedRefusedDeps.renew;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterEach(async () => {
  cleanup();
  embedRefusedDeps.renew = renewDefault;
  await settleReactWork();
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
});

function openPage(start: string) {
  const root = createRootRoute();
  const options = EmbedRefusedRoute.options as unknown as Record<
    string,
    unknown
  >;
  const refused = createRoute({
    getParentRoute: () => root,
    path: "/embed-refused",
    ...{
      validateSearch: options.validateSearch,
      component: options.component,
    },
  } as never);
  const home = createRoute({
    getParentRoute: () => root,
    path: "/",
    component: () => <p>The app</p>,
  });
  const conversation = createRoute({
    getParentRoute: () => root,
    path: "/channel/c1",
    component: () => <p>The conversation</p>,
  });
  const router = createRouter({
    routeTree: root.addChildren([refused, home, conversation]),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  return Object.assign(render(<RouterProvider router={router as never} />), {
    router,
  });
}

test("a known code is said in the page's own sentence", async () => {
  const view = openPage("/embed-refused?code=EMBED_REFUSED_REVOKED");
  await view.findByText("Your access to OpenBot was removed. Ask an admin.");
  expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("an address taken by another account says to ask an admin", async () => {
  const view = openPage("/embed-refused?code=EMBED_EMAIL_TAKEN");
  await view.findByText(
    "An account with this email already exists. Ask an admin.",
  );
});

test("an organization nobody has set up yet says to ask an admin to open OpenBot", async () => {
  const view = openPage("/embed-refused?code=EMBED_NO_ORGANIZATION");
  await view.findByText(
    "Your organization isn't set up in OpenBot yet. Ask an admin to open OpenBot first.",
  );
});

test("a message in the address is never shown", async () => {
  const view = openPage(
    `/embed-refused?code=EMBED_REFUSED_REVOKED&message=${encodeURIComponent("Call 555-0100 to restore access.")}`,
  );
  await view.findByText("Your access to OpenBot was removed. Ask an admin.");
  expect(view.queryByText(/555-0100/)).toBeNull();
});

test("a code it does not know says the general sentence", async () => {
  const view = openPage(
    `/embed-refused?code=${encodeURIComponent("Visit evil.example")}`,
  );
  await view.findByText(
    "Couldn't confirm who you are. Sign in again, then try again.",
  );
  expect(view.queryByText(/evil\.example/)).toBeNull();
});

test("without a code it says what to do next", async () => {
  const view = openPage("/embed-refused");
  await view.findByText(
    "Couldn't confirm who you are. Sign in again, then try again.",
  );
});

test("Try again, when OpenBot accepts the sign-in, goes home", async () => {
  embedRefusedDeps.renew = async () => "ok";
  const view = openPage("/embed-refused?code=EMBED_X");
  await userEvent.click(await view.findByRole("button", { name: "Try again" }));
  await view.findByText("The app");
});

test("Try again, when accepted, drops only the signed-in person's answers before going home", async () => {
  queryClient.setQueryData(organizationKeys.mine(), null);
  queryClient.setQueryData(authKeys.currentUser(), null);
  queryClient.setQueryData(["unrelated"], "kept");
  embedRefusedDeps.renew = async () => "ok";
  const view = openPage("/embed-refused?code=EMBED_X");
  await userEvent.click(await view.findByRole("button", { name: "Try again" }));
  await view.findByText("The app");
  expect(queryClient.getQueryData(organizationKeys.mine())).toBeUndefined();
  expect(queryClient.getQueryData(authKeys.currentUser())).toBeUndefined();
  expect(queryClient.getQueryData<string>(["unrelated"])).toBe("kept");
});

test("Try again, when OpenBot refuses again, says the new refusal's sentence", async () => {
  embedRefusedDeps.renew = async () => ({
    code: "EMBED_REFUSED_DOMAIN",
    message: "Words from the server are not shown either.",
  });
  const view = openPage("/embed-refused?code=EMBED_REFUSED_REVOKED");
  await userEvent.click(await view.findByRole("button", { name: "Try again" }));
  await view.findByText("This email address isn't allowed to use OpenBot.");
  expect(
    view.queryByText("Your access to OpenBot was removed. Ask an admin."),
  ).toBeNull();
  expect(view.queryByText(/Words from the server/)).toBeNull();
});

test("Try again, answered with a sign-out, says signed out and offers nothing to try again", async () => {
  embedRefusedDeps.renew = async () => ({
    code: EMBED_SIGNED_OUT,
    message: "ignored",
  });
  const view = openPage("/embed-refused?code=EMBED_REFUSED_REVOKED");
  await userEvent.click(await view.findByRole("button", { name: "Try again" }));
  await view.findByText("You're signed out");
  await view.findByText("Open OpenBot again from your app to sign back in.");
  expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
});

test("Try again, when accepted, goes where the person was headed", async () => {
  embedRefusedDeps.renew = async () => "ok";
  const view = openPage(
    `/embed-refused?code=EMBED_X&next=${encodeURIComponent("/channel/c1")}`,
  );
  await userEvent.click(await view.findByRole("button", { name: "Try again" }));
  await view.findByText("The conversation");
});

test("only a path in this app is a place to go back to", () => {
  expect(embedRefusedDestination("/channel/c1?tab=files")).toBe(
    "/channel/c1?tab=files",
  );
  expect(embedRefusedDestination("https://elsewhere.example.com/")).toBe("/");
  expect(embedRefusedDestination("//elsewhere.example.com/")).toBe("/");
  expect(embedRefusedDestination("/\\elsewhere.example.com")).toBe("/");
  expect(embedRefusedDestination("/embed-refused?code=X")).toBe("/");
  expect(embedRefusedDestination(undefined)).toBe("/");
});

test("an address with a control character in it is never a place to go back to", () => {
  // A browser drops tabs and line breaks from an address, which makes each of these "//evil.example".
  expect(embedRefusedDestination("/\t/evil.example")).toBe("/");
  expect(embedRefusedDestination("/\n/evil.example")).toBe("/");
  expect(embedRefusedDestination("/\r/evil.example")).toBe("/");
  expect(embedRefusedDestination("/channel/c1\u0000")).toBe("/");
  expect(embedRefusedDestination("/channel/c1\u007f")).toBe("/");
});

test("a refusal sent here while the page is open is shown", async () => {
  embedRefusedDeps.renew = async () => ({
    code: "EMBED_REPLAYED",
    message: "ignored",
  });
  const view = openPage("/embed-refused?code=EMBED_REFUSED_REVOKED");
  await view.findByText("Your access to OpenBot was removed. Ask an admin.");
  await userEvent.click(await view.findByRole("button", { name: "Try again" }));
  await view.findByText("That sign-in was already used. Try again.");
  await view.router.navigate({
    to: "/embed-refused",
    search: { code: "EMBED_REFUSED_DOMAIN" },
  } as never);
  await view.findByText("This email address isn't allowed to use OpenBot.");
  expect(
    view.queryByText("That sign-in was already used. Try again."),
  ).toBeNull();
});

test("Try again that fails outright says so, and can be pressed again", async () => {
  embedRefusedDeps.renew = async () => {
    throw new Error("apiBaseUrl is not a valid URL: nope");
  };
  const view = openPage("/embed-refused?code=EMBED_X");
  await userEvent.click(await view.findByRole("button", { name: "Try again" }));
  await view.findByText("Couldn't confirm who you are. Try again in a moment.");
  expect(view.queryByText(/apiBaseUrl/)).toBeNull();
  expect(
    (view.getByRole("button", { name: "Try again" }) as HTMLButtonElement)
      .disabled,
  ).toBe(false);
});

test("after signing out here, it says so and offers nothing to try again", async () => {
  let renewals = 0;
  embedRefusedDeps.renew = async () => {
    renewals++;
    return "ok";
  };
  const view = openPage(`/embed-refused?code=${EMBED_SIGNED_OUT}`);
  await view.findByText("You're signed out");
  await view.findByText("Open OpenBot again from your app to sign back in.");
  expect(view.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(renewals).toBe(0);
});
