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
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { ArtifactPolicyPage } from "@/components/artifacts/admin/artifact-policy-page";
import {
  getGetArtifactPolicyMockHandler,
  getUpdateArtifactPolicyMockHandler,
} from "@/lib/api/generated/artifact-sharing/artifact-sharing.msw";
import type {
  ArtifactPolicy,
  UpdateArtifactPolicyRequest,
} from "@/lib/api/generated/model";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/*
 * Admin, Artifacts. Turning public links or outside invitations off takes access away from people at
 * once, so it asks first and sends nothing until confirmed; turning one on, or the connected apps
 * switch, saves at once. The server is the spec's own handlers at the API's address, keeping the
 * policy as a real one does.
 */

let policy: ArtifactPolicy;
const writes: UpdateArtifactPolicyRequest[] = [];

const server = setupServer(
  getGetArtifactPolicyMockHandler(() => policy),
  getUpdateArtifactPolicyMockHandler(async ({ request }) => {
    const change = (await request.json()) as UpdateArtifactPolicyRequest;
    writes.push(change);
    policy = { ...policy, ...change };
    return policy;
  }),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(cleanup);
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);
beforeEach(() => {
  policy = {
    publicLinks: true,
    outsideInvites: true,
    connectedApps: true,
    retentionDays: null,
    publicLinksAvailable: true,
  };
  writes.length = 0;
  queryClient.clear();
});

async function draw() {
  const router = createRouter({
    routeTree: createRootRoute({ component: ArtifactPolicyPage }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  await router.load();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
  return { view, person: userEvent.setup({ document }) };
}

test("turning public links off asks first, and cancelling sends nothing", async () => {
  const { view, person } = await draw();
  const toggle = await view.findByRole("switch", { name: "Public links" });
  expect(toggle.getAttribute("aria-checked")).toBe("true");

  await person.click(toggle);
  await view.findByRole("dialog", { name: "Turn off public links?" });
  expect(
    view.getByText(
      /Every public link in the organization stops working at once/,
    ),
  ).toBeTruthy();
  expect(writes).toEqual([]);

  await person.click(view.getByRole("button", { name: "Keep public links" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(writes).toEqual([]);

  await person.click(view.getByRole("switch", { name: "Public links" }));
  await person.click(
    await view.findByRole("button", { name: "Turn off public links" }),
  );
  await waitFor(() => expect(writes).toEqual([{ publicLinks: false }]));
  await waitFor(() =>
    expect(
      view
        .getByRole("switch", { name: "Public links" })
        .getAttribute("aria-checked"),
    ).toBe("false"),
  );
  expect(
    view.getByText(
      "Off. Artifacts open only to people in the organization and the people invited.",
    ),
  ).toBeTruthy();

  // Turning it back on asks nothing.
  await person.click(view.getByRole("switch", { name: "Public links" }));
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toEqual({ publicLinks: true });
  expect(view.queryByRole("dialog")).toBeNull();
});

test("turning outside invitations off asks first too; connected apps saves at once", async () => {
  const { view, person } = await draw();
  await person.click(
    await view.findByRole("switch", { name: "Outside invitations" }),
  );
  await view.findByRole("dialog", { name: "Turn off outside invitations?" });
  expect(writes).toEqual([]);
  await person.click(
    view.getByRole("button", { name: "Turn off invitations" }),
  );
  await waitFor(() => expect(writes).toEqual([{ outsideInvites: false }]));

  await person.click(
    view.getByRole("switch", { name: "Connected apps in artifacts" }),
  );
  await waitFor(() => expect(writes).toHaveLength(2));
  expect(writes[1]).toEqual({ connectedApps: false });
  expect(view.queryByRole("dialog")).toBeNull();
});

test("an OpenBot with no public address says so and offers no public links", async () => {
  policy = { ...policy, publicLinksAvailable: false };
  const { view } = await draw();
  const toggle = await view.findByRole("switch", { name: "Public links" });
  expect(toggle.getAttribute("aria-checked")).toBe("false");
  expect(toggle.hasAttribute("data-disabled")).toBe(true);
  expect(
    view.getByText(
      "This OpenBot has no public address, so artifacts can't be opened to anyone with the link.",
    ),
  ).toBeTruthy();
});

test("earlier versions are kept for good until an admin sets a number of days", async () => {
  const { view, person } = await draw();
  expect(await view.findByText("Every version is kept.")).toBeTruthy();
  await person.click(view.getByRole("button", { name: /Earlier versions/ }));
  await view.findByRole("dialog", { name: "Earlier versions" });
  await person.click(view.getByRole("combobox", { name: "Keep" }));
  await person.click(
    await view.findByRole("option", { name: "Keep for a number of days" }),
  );
  const days = view.getByRole("textbox", { name: "Days" });
  await person.clear(days);
  await person.type(days, "30");
  await person.click(view.getByRole("button", { name: "Save" }));
  await waitFor(() => expect(writes).toEqual([{ retentionDays: 30 }]));
  expect(
    await view.findByText(
      "Kept for 30 days. The latest version is always kept.",
    ),
  ).toBeTruthy();
});
