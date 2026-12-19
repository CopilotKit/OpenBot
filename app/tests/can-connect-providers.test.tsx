import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  useCanConnectProviders,
  useConnectProviderAddress,
} from "@/lib/ai-connection/can-connect";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/*
 * Whether this person can connect an AI provider themselves: on OpenBot Cloud everybody brings
 * their own; elsewhere only where the organization's connection is theirs to change, or inside
 * OpenBot Desktop. What decides whether "Connect more providers" is offered, and whether Settings →
 * AI providers has anything to show rather than "Set by your organization".
 */

const ORG = "/api/v2/organizations/default";
const originalFetch = globalThis.fetch;
let personal: unknown = null;
let organization: unknown = null;
let hold: Promise<void> | undefined;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: string | URL | Request) => {
      const path = new URL(String(input), "http://localhost/").pathname;
      await hold;
      const answer =
        path === `${ORG}/people/me/ai-connection`
          ? personal
          : path === `${ORG}/ai-connection`
            ? organization
            : null;
      return answer === null
        ? Response.json({ error: "not served" }, { status: 404 })
        : Response.json(answer);
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  personal = null;
  organization = null;
  hold = undefined;
});
afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const wrapper = ({ children }: { children: ReactNode }) => (
  <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
);

/** The hook's answer once both reads have settled. */
async function settled() {
  const view = renderHook(() => useCanConnectProviders(), { wrapper });
  await waitFor(() =>
    expect(queryClient.isFetching({ queryKey: ["ai-connection"] })).toBe(0),
  );
  return view.result.current;
}

test("on OpenBot Cloud everybody can connect their own", async () => {
  personal = { available: true, required: false, uses: "organization" };
  expect(await settled()).toBe(true);
});

test("where the organization's AI is theirs to change, they can", async () => {
  organization = { editable: true };
  expect(await settled()).toBe(true);
});

test("a member whose admin set the AI, in a plain browser, can't", async () => {
  personal = { available: false, required: false, uses: "organization" };
  organization = { editable: false };
  expect(await settled()).toBe(false);
});

/** Where "Connect more providers" goes once both reads have settled. */
async function address(listed = true) {
  const view = renderHook(() => useConnectProviderAddress(true, listed), {
    wrapper,
  });
  await waitFor(() =>
    expect(queryClient.isFetching({ queryKey: ["ai-connection"] })).toBe(0),
  );
  return view.result.current;
}

/*
 * ONE PRESS TO THE CHOOSER, IN THE LIST THE PERSON'S RUNS USE. Found in dogfooding: the plus went to
 * the list of providers, a press short of connecting one, and Simplified (the picker most people see)
 * had no plus at all.
 */
test("on OpenBot Cloud, someone on their own AI connects another of their own", async () => {
  personal = { available: true, required: true, uses: "personal" };
  organization = { editable: true };
  expect(await address()).toBe("/settings/providers/new?owner=personal");
});

test("on OpenBot Cloud, a member on the organization's AI connects their own", async () => {
  personal = { available: true, required: true, uses: "organization" };
  organization = { editable: false };
  expect(await address()).toBe("/settings/providers/new?owner=personal");
});

test("an admin whose runs use the organization's AI adds one to the organization's", async () => {
  personal = { available: true, required: true, uses: "organization" };
  organization = { editable: true };
  expect(await address()).toBe("/settings/providers/new");
  personal = null;
  queryClient.clear();
  // Self-hosted, where the organization's list is the only one.
  expect(await address()).toBe("/settings/providers/new");
});

test("a server older than several connections, or Desktop changing its one in place, gets the list", async () => {
  organization = { editable: true };
  expect(await address(false)).toBe("/settings/providers");
  queryClient.clear();
  organization = { editable: false };
  const shell = window as { __TAURI_INTERNALS__?: unknown };
  shell.__TAURI_INTERNALS__ = {
    invoke: async () => undefined,
    transformCallback: () => 0,
  };
  try {
    expect(await address()).toBe("/settings/providers");
  } finally {
    delete shell.__TAURI_INTERNALS__;
  }
});

test("a member whose admin set the AI, in a plain browser, is sent nowhere", async () => {
  personal = { available: false, required: false, uses: "organization" };
  organization = { editable: false };
  expect(await address()).toBeNull();
});

test("while either answer is on its way, nothing is offered", () => {
  hold = new Promise(() => {});
  personal = { available: true, required: false, uses: "organization" };
  const view = renderHook(() => useCanConnectProviders(), { wrapper });
  expect(view.result.current).toBe(false);
});
