import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, fireEvent, render, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import {
  UpdateKindChannels,
  UpdateRoutingSection,
} from "@/components/settings/update-routing";
import {
  NOTIFICATION_SETTINGS_PATH,
  notificationsResponse,
  TRANSPORTS_PATH,
} from "./notifications-api";
import { settleReactWork } from "./settle-react-work";

/**
 * Where updates go, in the new design (scene notifications): each kind of update is a row saying
 * where it goes, and opens a page of its own with a switch per channel. The page saves exactly what
 * today's section saves for that kind.
 */

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
beforeEach(() => document.documentElement.setAttribute("data-redesign", ""));
afterEach(() => {
  cleanup();
  document.documentElement.removeAttribute("data-redesign");
});
afterAll(async () => {
  await settleReactWork();
  GlobalRegistrator.unregister();
});

const originalFetch = global.fetch;
const writes: { request: string; body: unknown }[] = [];
const routing = {
  progress: ["push"],
  decision: "all",
  question: [],
  attention: ["push", "slack"],
};
beforeEach(() => {
  writes.length = 0;
  global.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    if (method !== "GET") {
      writes.push({
        request: `${method} ${String(input)}`,
        body: typeof init?.body === "string" ? JSON.parse(init.body) : null,
      });
      return Response.json({ ok: true });
    }
    if (String(input).startsWith(TRANSPORTS_PATH))
      return notificationsResponse("GET", String(input), {
        available: { push: true, slack: true, teams: false, sms: true },
      }) as Response;
    return Response.json({ routing });
  }) as unknown as typeof fetch;
});
afterEach(() => {
  global.fetch = originalFetch;
});

function draw(screen: () => ReactNode) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  const router = createRouter({
    history: createMemoryHistory({ initialEntries: ["/"] }),
    routeTree: createRootRoute({ component: screen }),
  });
  return render(
    <QueryClientProvider client={client}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("each kind is a row naming the channels it goes to, opening its own page", async () => {
  const view = draw(() => <UpdateRoutingSection />);
  const progress = await view.findByRole("link", { name: /^Progress/ });
  expect(progress.textContent).toContain("Push");
  expect(progress.getAttribute("href")).toBe(
    "/settings/notifications/progress",
  );
  // "all" names every channel this OpenBot can carry, never one it can't (Teams is not set up).
  const decisions = view.getByRole("link", { name: /^Decisions/ });
  expect(decisions.textContent).toContain("Push · Slack · SMS");
  // None chosen: the update stays in OpenBot.
  expect(view.getByRole("link", { name: /^Questions/ }).textContent).toContain(
    "OpenBot only",
  );
  // No switches on the list itself: they are on each kind's page.
  expect(view.queryAllByRole("switch")).toHaveLength(0);
});

test("a kind's page switches one channel and saves that kind's channels", async () => {
  const view = draw(() => <UpdateKindChannels kind="attention" />);
  const sms = await view.findByRole("switch", {
    name: "Something needs you by SMS",
  });
  expect(sms.getAttribute("aria-checked")).toBe("false");
  expect(
    view
      .getByRole("switch", { name: "Something needs you by Slack" })
      .getAttribute("aria-checked"),
  ).toBe("true");
  // A channel this OpenBot can't carry gets no switch.
  expect(
    view.queryByRole("switch", {
      name: "Something needs you by Microsoft Teams",
    }),
  ).toBeNull();
  fireEvent.click(sms);
  await waitFor(() => expect(writes).toHaveLength(1));
  expect(writes[0]).toEqual({
    request: `PATCH ${NOTIFICATION_SETTINGS_PATH}`,
    body: { routing: { attention: ["push", "slack", "sms"] } },
  });
});
