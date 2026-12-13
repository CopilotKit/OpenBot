import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { CallbackTokenPanel } from "@/components/agents/callback-token-panel";
import {
  botOperationPath,
  botResponse,
  callbackTokenResponse,
  type SentRequest,
  sentRequest,
} from "./bots-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A Bot that runs somewhere else gets a key for calling OpenBot's tools back. The key is handed over
 * once, in the answer to issuing it, and the panel shows it until the person says Done; revoking
 * takes it away. Both are writes at the Bot's own address in the API.
 */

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

/** A package-defined id, which stays one segment of the address. */
const BOT = "pkg/expenses";
const TOKEN = "obt_9f2c1e7a4b";

function serving() {
  const writes: SentRequest[] = [];
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const sent = sentRequest(input, init);
    writes.push(sent);
    if (sent.path === botOperationPath(BOT, "issue-callback-token"))
      return callbackTokenResponse(TOKEN);
    if (sent.path === botOperationPath(BOT, "revoke-callback-token"))
      return botResponse({ id: BOT, hasCallbackToken: false });
    return Response.json({ error: "not served" }, { status: 404 });
  }) as unknown as typeof fetch;
  return writes;
}

function draw(hasToken: boolean) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <CallbackTokenPanel agentId={BOT} hasToken={hasToken} />
    </QueryClientProvider>,
  );
}

test("generating a key shows it once, and Done puts it away for good", async () => {
  const writes = serving();
  const view = draw(false);
  fireEvent.click(view.getByRole("button", { name: "Generate key" }));
  expect(await view.findByText(TOKEN)).toBeTruthy();
  expect(
    view.getByText("Copy this key now. You won't see it again."),
  ).toBeTruthy();
  expect(writes).toEqual([
    {
      method: "POST",
      path: botOperationPath(BOT, "issue-callback-token"),
      key: expect.stringMatching(/^[0-9a-f]{32}$/),
      body: undefined,
    },
  ]);
  expect(writes[0]?.path).toContain("pkg%2Fexpenses");

  fireEvent.click(view.getByRole("button", { name: "Done" }));
  expect(view.queryByText(TOKEN)).toBeNull();
  expect(view.getByRole("button", { name: "Generate key" })).toBeTruthy();
});

/*
 * A connected Bot gets OpenBot's tools in its conversations over AG-UI and hands each call back for
 * OpenBot to run, with no key. The panel used to tell one with no key that it "can't use tools",
 * right after it had used four of them.
 */
test("a Bot with no key is told it can use OpenBot's tools, and what a key is for", () => {
  const view = draw(false);
  const said = view.container.textContent ?? "";
  expect(said).not.toContain("can't use tools");
  expect(
    view.getByText(
      "This Bot can use OpenBot's tools in its conversations without a key. Generate a key only if your agent calls OpenBot's tools itself.",
    ),
  ).toBeTruthy();
});

/*
 * Revoke key used to fire on the one press, cutting the agent off with nothing asked. Now it asks
 * first, as Stripe's Expire key and Slack's Revoke do: Cancel sends nothing, and the dialog's own
 * Revoke key is the API's revoke.
 */
test("revoking a key asks first: Cancel keeps it, and the dialog's Revoke key is the API's revoke", async () => {
  const writes = serving();
  const view = draw(true);
  fireEvent.click(view.getByRole("button", { name: "Revoke key" }));
  const asked = await view.findByRole("dialog");
  // Focus starts on the safe choice, so Enter alone can't revoke.
  await waitFor(() =>
    expect(document.activeElement).toBe(
      within(asked).getByRole("button", { name: "Cancel" }),
    ),
  );
  expect(writes).toEqual([]);

  fireEvent.click(within(asked).getByRole("button", { name: "Cancel" }));
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(writes).toEqual([]);
  expect(view.getByRole("button", { name: "Revoke key" })).toBeTruthy();

  fireEvent.click(view.getByRole("button", { name: "Revoke key" }));
  fireEvent.click(
    within(await view.findByRole("dialog")).getByRole("button", {
      name: "Revoke key",
    }),
  );
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes).toEqual([
    {
      method: "POST",
      path: botOperationPath(BOT, "revoke-callback-token"),
      key: expect.stringMatching(/^[0-9a-f]{32}$/),
      body: undefined,
    },
  ]);
  await waitFor(() => expect(view.queryByRole("dialog")).toBeNull());
  expect(view.getByRole("button", { name: "Revoke key" })).toBeTruthy();
  expect(view.queryByRole("alert")).toBeNull();
});

test("a refused revoke is said inside the dialog that asked, and the dialog stays", async () => {
  global.fetch = (async () =>
    Response.json(
      { error: "Only the Bot's owner can revoke its key." },
      { status: 403 },
    )) as unknown as typeof fetch;
  const view = draw(true);
  fireEvent.click(view.getByRole("button", { name: "Revoke key" }));
  const asked = await view.findByRole("dialog");
  fireEvent.click(within(asked).getByRole("button", { name: "Revoke key" }));
  expect(await within(asked).findByRole("alert")).toBeTruthy();
  expect(view.getByRole("dialog")).toBe(asked);
  // Said once, in the dialog, not again on the page behind it.
  expect(view.getAllByRole("alert", { hidden: true })).toHaveLength(1);
});
