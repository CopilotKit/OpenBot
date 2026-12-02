import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { useCanConnectProviders } from "@/lib/ai-connection/can-connect";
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

test("while either answer is on its way, nothing is offered", () => {
  hold = new Promise(() => {});
  personal = { available: true, required: false, uses: "organization" };
  const view = renderHook(() => useCanConnectProviders(), { wrapper });
  expect(view.result.current).toBe(false);
});
