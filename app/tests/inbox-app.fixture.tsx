import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider } from "@tanstack/react-router";
import { createRoot } from "react-dom/client";
import { tasksListQueryOptions } from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";
import { router } from "@/router";
import { type Asked, answerServer, type World } from "./inbox-scene";

/**
 * The whole app as main.tsx mounts it, on the real route tree (app/src/routeTree.gen.ts), for
 * inbox-layout-browser.test.tsx to bundle and open at /inbox in a real browser. The server is a
 * stand-in at the fetch boundary, inbox-scene.ts, the same world the route test uses. Every request
 * is kept in `window.inboxAsked`, and anything nobody answers in `window.unanswered`, for the test
 * to print. The test sets the world (`window.inboxWorld`) before the page loads.
 */
const world: World = (window as unknown as { inboxWorld?: World })
  .inboxWorld ?? { scene: "inbox", usedUp: false, redesign: true };
const asked: Asked[] = [];
const unanswered: string[] = [];
// The router too, for a test that moves within the app as a link in it does (`appRouter.navigate`).
Object.assign(window, {
  inboxAsked: asked,
  unanswered,
  appRouter: router,
  // Update the server's next page, then ask for the same read a live task hint invalidates.
  refreshInbox: async (next: Partial<World>) => {
    Object.assign(world, next);
    await queryClient.invalidateQueries({
      queryKey: tasksListQueryOptions().queryKey,
    });
  },
});

const realFetch = globalThis.fetch;
globalThis.fetch = Object.assign(
  async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> =>
    answerServer(world, input, init, { asked, unanswered }),
  { preconnect: realFetch.preconnect },
);

/** No socket: nothing here answers one. */
class OfflineWebSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = 3;
  onclose = null;
  onerror = null;
  onmessage = null;
  onopen = null;
  close() {}
  send() {}
}
globalThis.WebSocket = OfflineWebSocket as unknown as typeof WebSocket;

const root = document.getElementById("root");
if (root)
  createRoot(root).render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} context={{ queryClient }} />
    </QueryClientProvider>,
  );
