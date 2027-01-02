/**
 * The conversation's header names it. While the conversation is on its way it names nothing, and
 * when it could not be loaded (here OpenBot answers every request with a server error; a lost
 * connection waits under the connection line instead) it says "Conversation".
 * A person never reads "Channel": the word for it in OpenBot is conversation.
 *
 * The conversation's real route under the app's layout ids, on the app's one query client.
 */
import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor } from "@testing-library/react";
import { queryClient } from "@/query-client";
import { Route as ChannelRoute } from "@/routes/_authed/_app/channel/$channelId";
import { real, routeTreeWith } from "./real-route-ids";

const originalFetch = globalThis.fetch;
/** Held until released, to look at the header before the conversation's answer. */
let gate: Promise<void> = Promise.resolve();

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://127.0.0.1:53111/" });
  globalThis.fetch = Object.assign(
    async () => {
      await gate;
      return Response.json(
        { status: 500, detail: "Something went wrong." },
        {
          status: 500,
          headers: { "content-type": "application/problem+json" },
        },
      );
    },
    { preconnect: originalFetch.preconnect },
  );
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  globalThis.fetch = originalFetch;
  await new Promise((resolve) => setTimeout(resolve, 50));
  await GlobalRegistrator.unregister();
});

/* The conversation's route file, everything it gives, under its real id. */
const rootRoute = createRootRoute({ component: Outlet });
const routeTree = routeTreeWith(rootRoute, [
  real(ChannelRoute, { take: "all" }),
]);

function opened() {
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: ["/channel/c-unreached"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

function header(container: HTMLElement): HTMLElement {
  const found = container.querySelector<HTMLElement>(
    '[data-slot="conversation-header"]',
  );
  if (!found) throw new Error("No conversation header");
  return found;
}

test("a conversation that could not be loaded is headed Conversation, never Channel", async () => {
  let release: () => void = () => {};
  gate = new Promise((resolve) => {
    release = resolve;
  });
  const view = opened();
  await waitFor(() => header(view.container));
  // On its way: the header names nothing yet.
  expect(header(view.container).textContent).not.toContain("Channel");
  expect(header(view.container).textContent).not.toContain("Conversation");

  release();
  // The app asks once more before it gives up (query-client.ts).
  await view.findByRole("alert", undefined, { timeout: 5_000 });
  await waitFor(() =>
    expect(header(view.container).textContent).toContain("Conversation"),
  );
  expect(view.container.textContent).not.toContain("Channel");
}, 15_000);
