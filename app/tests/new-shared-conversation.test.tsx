import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render } from "@testing-library/react";
import { SharedPeopleField } from "@/components/channels/shared-people-field";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

let originalFetch: typeof fetch;
beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = (async () =>
    Response.json({ people: [], nextCursor: null })) as unknown as typeof fetch;
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const field = (
  people: { email: string; name: string | null }[],
  onChange = (_: unknown) => {},
) =>
  render(
    <QueryClientProvider client={queryClient}>
      <SharedPeopleField onChange={onChange} people={people} />
    </QueryClientProvider>,
  );

test("picking a person says what a shared conversation is", () => {
  const view = field([{ email: "ben@example.test", name: "Ben" }]);
  expect(view.getByText(/Bots here work for the conversation/)).not.toBeNull();
});

test("with nobody picked it says nothing of it", () => {
  const view = field([]);
  expect(view.queryByText(/Bots here work for the conversation/)).toBeNull();
});

test("a picked person can be taken off again", () => {
  let next: unknown;
  const view = field([{ email: "ben@example.test", name: "Ben" }], (value) => {
    next = value;
  });
  fireEvent.click(view.getByRole("button", { name: "Remove Ben" }));
  expect(next).toEqual([]);
});
