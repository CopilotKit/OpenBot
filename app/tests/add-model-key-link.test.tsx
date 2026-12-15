import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { cleanup, render, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import {
  ADD_MODEL_KEY_PATH,
  AddModelKeyLink,
  NO_AI_CONNECTION,
  NO_PERSONAL_AI_CONNECTION,
  ORGANIZATION_ACCESS_REMOVED,
} from "@/components/channels/add-model-key-link";
import {
  getGetPersonMockHandler,
  getGetPersonResponseMock,
} from "@/lib/api/generated/people/people.msw";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot with no model key: the turn ends on the server's sentence that the organization has no AI
 * connection yet. FOUND ON OPENBOT CLOUD, where every organization brings its own key, so this is
 * what a new organization's first message ends on. An admin gets the way to add the key beside the
 * sentence; a member reads it, and it tells them to ask an admin. Read through the client generated
 * from api/openapi.yaml and answered by the spec's own mock handler.
 */

const server = setupServer(
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
  setCurrentOrganization("default");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  server.resetHandlers();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  setCurrentOrganization(undefined);
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function signedInAs(role: "owner" | "admin" | "member") {
  const answer = getGetPersonResponseMock();
  server.use(
    getGetPersonMockHandler({ ...answer, person: { ...answer.person, role } }),
  );
}

test("an admin reads that there is no AI connection and gets the way to add a model key", async () => {
  for (const role of ["admin", "owner"] as const) {
    signedInAs(role);
    const view = render(<AddModelKeyLink reason={NO_AI_CONNECTION} />);
    const link = await waitFor(() =>
      view.getByRole("link", { name: "Add a model key" }),
    );
    expect(link.getAttribute("href")).toBe(ADD_MODEL_KEY_PATH);
    cleanup();
    queryClient.clear();
  }
});

test("a member gets the sentence alone, with nothing to click", async () => {
  signedInAs("member");
  const view = render(<AddModelKeyLink reason={NO_AI_CONNECTION} />);
  await settleReactWork();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(view.queryByRole("link")).toBeNull();
});

test("on OpenBot Cloud anybody, a member too, gets Connect your AI, which opens the step and comes back to the conversation", async () => {
  history.replaceState(null, "", "/channel/c_7Hq2");
  for (const role of ["member", "admin"] as const) {
    signedInAs(role);
    const view = render(<AddModelKeyLink reason={NO_PERSONAL_AI_CONNECTION} />);
    const link = await waitFor(() =>
      view.getByRole("link", { name: "Connect your AI" }),
    );
    // Once connected, onboarding goes on to `next`: the conversation, not Home (1.2.14 dogfood).
    expect(link.getAttribute("href")).toBe(
      "/onboarding?step=ai&next=%2Fchannel%2Fc_7Hq2",
    );
    // Not the admin's way to the organization's key: their own AI is the fix here.
    expect(view.queryByRole("link", { name: "Add a model key" })).toBeNull();
    cleanup();
    queryClient.clear();
  }
});

test("an admin whose organization's access was removed gets Sign in again, back to this conversation in this organization", async () => {
  // FOUND ON OPENBOT CLOUD, 14 DEC 2026: people who deleted OpenBot's key on the CopilotKit
  // dashboard; their admin's sign-in puts a new key in place.
  history.replaceState(null, "", "/channel/c_7Hq2");
  setCurrentOrganization("org_acme");
  try {
    const view = render(
      <AddModelKeyLink reason={ORGANIZATION_ACCESS_REMOVED} />,
    );
    const link = view.getByRole("link", { name: "Sign in again" });
    expect(link.getAttribute("href")).toBe(
      "/api/auth/hosted/sign-in?returnTo=%2Fchannel%2Fc_7Hq2&organizationId=org_acme",
    );
  } finally {
    setCurrentOrganization("default");
  }
});

test("a member whose organization's access was removed is told to ask an admin, with nothing to click", async () => {
  const view = render(
    <AddModelKeyLink reason="OpenBot's access to this organization was removed. Ask an admin of this organization to sign in again to restore it." />,
  );
  await settleReactWork();
  expect(view.queryByRole("link")).toBeNull();
});

test("any other reason a turn ended draws nothing and asks the server nothing", async () => {
  const view = render(
    <AddModelKeyLink reason="The Bot stopped without saying why." />,
  );
  await settleReactWork();
  expect(view.queryByRole("link")).toBeNull();
});
