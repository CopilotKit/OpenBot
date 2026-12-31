import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import { CallbackTokenPanel } from "@/components/agents/callback-token-panel";
import { botResponse, type SentRequest, sentRequest } from "./bots-api";
import { settleReactWork } from "./settle-react-work";

beforeAll(() => GlobalRegistrator.register());
afterEach(cleanup);
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});
const originalFetch = global.fetch;
afterEach(() => {
  global.fetch = originalFetch;
});

test("moving to another Bot closes the revoke dialog and revokes nothing", async () => {
  const writes: SentRequest[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    writes.push(sentRequest(input, init));
    return botResponse({ id: "x", hasCallbackToken: false });
  }) as unknown as typeof fetch;
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const tree = (id: string) => (
    <QueryClientProvider client={client}>
      <CallbackTokenPanel agentId={id} hasToken />
    </QueryClientProvider>
  );
  const view = render(tree("bot-a"));
  fireEvent.click(view.getByRole("button", { name: "Revoke key" }));
  await waitFor(() => view.getByRole("dialog"));
  view.rerender(tree("bot-b"));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(writes).toEqual([]);
});
