import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ProfileNameForm } from "@/components/settings/profile";
import { authKeys } from "@/lib/auth/queries";
import { queryClient } from "@/query-client";
import { personBody } from "./accounts-api";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
const originalFetch = globalThis.fetch;
afterEach(() => {
  cleanup();
  queryClient.clear();
  globalThis.fetch = originalFetch;
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

/** The app's own cache, which the name save invalidates, seeded with who is signed in. */
function client(needsName = true) {
  const query = queryClient;
  query.clear();
  // The refetch after a save hits the stubbed fetch; one answer is enough to read the outcome.
  query.setQueryDefaults(authKeys.currentUser(), { retry: false });
  query.setQueryData(authKeys.currentUser(), {
    id: "existing-user",
    email: "dev@openbot.local",
    name: needsName ? "dev@openbot.local" : "Sam",
    needsName,
    onboarding: { completedAt: "2026-01-01", step: 0 },
  });
  return query;
}

test("settings saves only the display name and refreshes the current user", async () => {
  const query = client(false);
  let sent: unknown;
  globalThis.fetch = Object.assign(
    async (_url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      sent = JSON.parse(String(init?.body));
      // As the API answers a change of name (updatePerson): the person, as they now are.
      return Response.json({
        person: personBody({
          id: "existing-user",
          email: "dev@openbot.local",
          name: "Samuel",
          needsName: false,
        }),
      });
    },
    { preconnect: originalFetch.preconnect },
  );
  const view = render(
    <QueryClientProvider client={query}>
      <ProfileNameForm initialName="Sam" />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await user.clear(view.getByLabelText("Name"));
  await user.type(view.getByLabelText("Name"), " Samuel ");
  fireEvent.click(view.getByRole("button", { name: "Save name" }));
  await waitFor(() =>
    expect(view.getByRole("status").textContent).toBe(
      "Your name has been saved.",
    ),
  );
  expect(sent).toEqual({ name: "Samuel" });
  // The name the server answered is on the current user at once, and who they are is read again.
  expect(
    (query.getQueryData(authKeys.currentUser()) as { name?: string })?.name,
  ).toBe("Samuel");
  expect(query.getQueryState(authKeys.currentUser())?.isInvalidated).toBe(true);
});

test("failed saves show an error and preserve the draft for retry", async () => {
  globalThis.fetch = Object.assign(
    async () =>
      Response.json({ error: "Could not save your profile." }, { status: 500 }),
    { preconnect: originalFetch.preconnect },
  );
  const view = render(
    <QueryClientProvider client={client(false)}>
      <ProfileNameForm initialName="Sam" />
    </QueryClientProvider>,
  );
  fireEvent.click(view.getByRole("button", { name: "Save name" }));
  // A server error's own text is never shown: the save says its own sentence.
  await waitFor(() =>
    expect(view.getByRole("alert").textContent).toContain(
      "Your name could not be saved",
    ),
  );
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe("Sam");
});

test("an untouched settings form reflects a name saved by the welcome dialog", () => {
  const query = client();
  const view = render(
    <QueryClientProvider client={query}>
      <ProfileNameForm initialName="" />
    </QueryClientProvider>,
  );
  view.rerender(
    <QueryClientProvider client={query}>
      <ProfileNameForm initialName="Sam" />
    </QueryClientProvider>,
  );
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe("Sam");
});

test("a profile refetch does not overwrite an unsaved draft", async () => {
  const query = client(false);
  const view = render(
    <QueryClientProvider client={query}>
      <ProfileNameForm initialName="Sam" />
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document });
  await user.type(view.getByLabelText("Name"), " Julien");
  view.rerender(
    <QueryClientProvider client={query}>
      <ProfileNameForm initialName="Samuel" />
    </QueryClientProvider>,
  );
  expect((view.getByLabelText("Name") as HTMLInputElement).value).toBe(
    "Sam Julien",
  );
});
