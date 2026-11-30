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
import {
  Route as EmbedRefusedRoute,
  embedRefusedDeps,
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
  const router = createRouter({
    routeTree: root.addChildren([refused, home]),
    history: createMemoryHistory({ initialEntries: [start] }),
  });
  return render(<RouterProvider router={router as never} />);
}

test("the message in the address is shown", async () => {
  const view = openPage(
    `/embed-refused?code=EMBED_HOST_REFUSED&message=${encodeURIComponent("Your app isn't set up for OpenBot.")}`,
  );
  await view.findByText("Your app isn't set up for OpenBot.");
  expect(view.getByRole("button", { name: "Try again" })).toBeTruthy();
});

test("without a message it says what to do next", async () => {
  const view = openPage("/embed-refused");
  await view.findByText(
    "Couldn't confirm who you are. Sign in again, then try again.",
  );
});

test("Try again, when OpenBot accepts the sign-in, goes home", async () => {
  embedRefusedDeps.renew = async () => "ok";
  const view = openPage("/embed-refused?message=Nope");
  await userEvent.click(await view.findByRole("button", { name: "Try again" }));
  await view.findByText("The app");
});

test("Try again, when accepted, drops only the signed-in person's answers before going home", async () => {
  queryClient.setQueryData(organizationKeys.mine(), null);
  queryClient.setQueryData(authKeys.currentUser(), null);
  queryClient.setQueryData(["unrelated"], "kept");
  embedRefusedDeps.renew = async () => "ok";
  const view = openPage("/embed-refused?message=Nope");
  await userEvent.click(await view.findByRole("button", { name: "Try again" }));
  await view.findByText("The app");
  expect(queryClient.getQueryData(organizationKeys.mine())).toBeUndefined();
  expect(queryClient.getQueryData(authKeys.currentUser())).toBeUndefined();
  expect(queryClient.getQueryData<string>(["unrelated"])).toBe("kept");
});

test("Try again, when OpenBot refuses again, shows the new message", async () => {
  embedRefusedDeps.renew = async () => ({
    code: "EMBED_HOST_NO_ASSERTION",
    message: "Sign in again, then try again.",
  });
  const view = openPage("/embed-refused?message=Nope");
  await userEvent.click(await view.findByRole("button", { name: "Try again" }));
  await view.findByText("Sign in again, then try again.");
  expect(view.queryByText("Nope")).toBeNull();
});
