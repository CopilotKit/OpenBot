import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { deploymentKeys } from "@/lib/deployment/queries";
import { openRequestsQueryOptions as inboxOpenRequests } from "@/lib/inbox/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { requestKeys } from "@/lib/requests/queries";
import { queryClient } from "@/query-client";
import { ORGANIZATION_PATH, problem } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A LATER PAGE OF THE REQUESTS THAT FAILS NEVER DROPS WHAT WAS READ (R49).
 *
 * The open requests come a page at a time. Before, a second page that failed failed the whole read:
 * the requests on the first page never reached the dock, which kept only what an earlier read had
 * found whole, or nothing. Now the pages read are kept, added to the requests already known (by id,
 * the freshest version winning), and the dock says some may be missing, with Retry, which reads every
 * page again. The Inbox's read is the same read.
 *
 * Everything below `fetch` is real: the dock's hook, the generated client, the query options, the
 * app's query client and its cache. The server lists one request a page, newest first, and fails
 * every page after the first (a 503) while told to.
 */
const NativeResponse = globalThis.Response;
const BOT = "ledger";
const HERE = "conv-here";
const REQUESTS = `${ORGANIZATION_PATH}/people/me/requests`;

type Served = Record<string, unknown> & { id: string; version: number };

/** What waits, newest first; the server pages it one to a page. */
let served: Served[] = [];
/** While true, every page after the first fails. */
let laterPagesFail = false;
let originalFetch: typeof fetch;

let raised = 0;
function request(id: string, subject: string, version = 1): Served {
  raised += 1;
  const at = new Date(Date.UTC(2026, 11, 31, 10, raised)).toISOString();
  return {
    id,
    version,
    kind: "question",
    state: "open",
    botId: BOT,
    askingBotId: BOT,
    conversationId: HERE,
    askedFor: "sam",
    canAnswer: true,
    answeredIn: "here",
    subject,
    message: null,
    raisedAt: at,
    updatedAt: at,
    expiresAt: null,
    interruptId: null,
    toolCallId: null,
    responseSchema: null,
    source: { kind: "question", id },
    job: null,
    later: null,
    receipt: null,
  };
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  originalFetch = globalThis.fetch;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url,
        "http://localhost",
      );
      const method =
        init?.method ?? (input instanceof Request ? input.method : "GET");
      if (url.pathname === REQUESTS && method === "GET") {
        const at = Number(url.searchParams.get("cursor") ?? "0");
        if (at > 0 && laterPagesFail)
          return problem(503, "OpenBot is busy. Try again.");
        return NativeResponse.json({
          requests: served.slice(at, at + 1),
          counts: { open: served.length, later: 0 },
          nextCursor: at + 1 < served.length ? String(at + 1) : null,
        });
      }
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  served = [];
  laterPagesFail = false;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

/** A conversation's dock, with the requests its hook holds, by id, in its order. */
function Conversation() {
  const dock = useRequestDock({
    conversationId: HERE,
    botId: BOT,
    botName: "Ledger",
    savedFinishOf: () => null,
    active: true,
    onReplyMessage: async () => undefined,
  });
  return (
    <div>
      <p data-testid="held">{dock.requests.map((one) => one.id).join(",")}</p>
      {dock.dock}
    </div>
  );
}

function draw() {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  return render(
    <QueryClientProvider client={queryClient}>
      <Conversation />
    </QueryClientProvider>,
  );
}

test("a later page that fails keeps the pages read with what was known, says some may be missing, and Retry reads it whole", async () => {
  served = [request("b", "Second?"), request("a", "First?")];
  const view = draw();
  const held = view.getByTestId("held");
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await waitFor(() => expect(held.textContent).toBe("b,a"));
  expect(within(dock).queryByRole("alert")).toBeNull();

  // A new request on the first page, and the second page fails: the new one is kept, and the one
  // the failed page held is still known.
  served = [request("c", "Third?"), ...served];
  laterPagesFail = true;
  await act(() =>
    queryClient.invalidateQueries({ queryKey: ["requests", "open"] }),
  );
  const alert = await within(dock).findByRole("alert");
  await waitFor(() => expect(held.textContent).toBe("c,b,a"));

  // Retry reads every page again: answered whole, the line goes and the list is the server's.
  laterPagesFail = false;
  served = served.filter((one) => one.id !== "a");
  await userEvent.click(within(alert).getByRole("button", { name: "Retry" }));
  await waitFor(() => expect(within(dock).queryByRole("alert")).toBeNull());
  expect(held.textContent).toBe("c,b");
});

test("a first read whose second page fails shows the first page's requests and says some may be missing", async () => {
  served = [request("b", "Second?"), request("a", "First?")];
  laterPagesFail = true;
  const view = draw();
  const dock = await view.findByRole("region", { name: "Pending requests" });
  await within(dock).findByRole("alert");
  await waitFor(() => expect(view.getByTestId("held").textContent).toBe("b"));
  expect(within(dock).getByRole("heading", { level: 3 }).textContent).toBe(
    "Second?",
  );
});

test("the Inbox's read keeps the pages read too, the newer version winning, and says it isn't complete", async () => {
  served = [request("b", "Second?"), request("a", "First?")];
  const whole = await queryClient.fetchQuery(inboxOpenRequests(true));
  expect(whole.complete).toBe(true);
  expect(whole.requests.map((one) => one.id)).toEqual(["b", "a"]);

  // The first page's request changed (version 2); the second page fails.
  served = [request("b", "Second, changed?", 2), ...served.slice(1)];
  laterPagesFail = true;
  const part = await queryClient.fetchQuery({
    ...inboxOpenRequests(true),
    staleTime: 0,
  });
  expect(part.complete).toBe(false);
  expect(part.requests.map((one) => [one.id, one.version])).toEqual([
    ["b", 2],
    ["a", 1],
  ]);
});
