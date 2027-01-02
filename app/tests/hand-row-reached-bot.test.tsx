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
import { cleanup, render, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { HandRow } from "@/components/tasks/hand-row";
import { TooltipProvider } from "@/components/ui/tooltip";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * A BOT THE TASK REACHED SITS ON ITS ROW, WHENEVER IT JOINED AND HOWEVER IT WAS ASKED.
 *
 * FOUND ON STAGING (2027-01-01, GPT and Claude): the person asked General Assistant "Could you get
 * the wave code word from Breakwater?", about a Bot they made after the chat began, without an @ tag.
 * General Assistant handed the work to a task, and the task asked Breakwater, which answered. But the
 * row under the reply showed General Assistant's orb alone: the second orb came only from a tag,
 * read as the task started (`DelegateResult.with`). The design: "up to two participating orbs", and
 * "Add the collaborator to the live work reference only when confirmed".
 *
 * Now the server says, on the task, the Bot its thread reached (`with`), once it is under way. The
 * row is the app's own (`HandRow`), drawn as the `delegate` renderer draws an untagged hand-off (no
 * `helper`), reading its task through the generated client from a server faked at the HTTP boundary
 * only, in the API's shapes. Who is on it is read where a screen reader reads it: the link's
 * accessible description.
 */

const AT = "2027-01-01T10:00:00.000Z";
const LEAD = { id: "general-assistant", name: "General Assistant" };
/** Made after the chat began, and never tagged. */
const BREAKWATER = { id: "breakwater", name: "Breakwater" };

/** General Assistant's task, at work, as a server answers it; `with` as each case sets it. */
const WORKING_TASK = {
  id: "task-code-word",
  botId: LEAD.id,
  conversationId: "c-code-word",
  threadId: "t-code-word",
  title: "Find Breakwater's wave code word",
  why: null,
  origin: "delegated",
  suggestionId: null,
  sourceApp: null,
  sourceLink: null,
  originConversationId: "c-main",
  agent: null,
  status: "working",
  stopReason: null,
  failure: null,
  failedAt: null,
  stoppedAt: null,
  workingSince: AT,
  tryingAgainAt: null,
  lastActivityAt: AT,
  next: null,
  resolvedAt: null,
  createdAt: AT,
  updatedAt: AT,
};

let task: Record<string, unknown> = { ...WORKING_TASK };

const server = setupServer(
  http.get("*/api/v2/organizations/:organizationId/tasks/:id", () =>
    HttpResponse.json({ task }),
  ),
  http.get("*/api/v2/organizations/:organizationId/bots", () =>
    HttpResponse.json({ bots: [LEAD, BREAKWATER], nextCursor: null }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
});
beforeEach(() => {
  task = { ...WORKING_TASK };
});
afterEach(() => {
  cleanup();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** The row of an untagged hand-off, once its task is read: whom it names, and its orbs. */
async function row(names: string) {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <HandRow
          channelId={WORKING_TASK.conversationId}
          taskId={WORKING_TASK.id}
          title={WORKING_TASK.title}
        />
      ),
    }),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  const view = render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: false } } })
      }
    >
      <TooltipProvider>
        <RouterProvider router={router as never} />
      </TooltipProvider>
    </QueryClientProvider>,
  );
  const link = await view.findByRole("link", {
    name: new RegExp(`^${WORKING_TASK.title}`),
  });
  const said = () =>
    document.getElementById(link.getAttribute("aria-describedby") ?? "")
      ?.textContent ?? "";
  await waitFor(() => expect(said()).toStartWith(`${names} · `));
  return {
    said: said(),
    orbs: view.container.querySelectorAll("[data-slot=hand-row-orb]").length,
    href: link.getAttribute("href"),
  };
}

test("a Bot the task asked, untagged and added after the chat began, is named and drawn beside the Bot", async () => {
  task = { ...WORKING_TASK, with: BREAKWATER };
  const drawn = await row("General Assistant and Breakwater");
  expect(drawn.orbs).toBe(2);
  expect(drawn.href).toBe(`/channel/${WORKING_TASK.conversationId}`);
});

test("until it has reached another Bot, and from a server that doesn't say, the row is the Bot's alone", async () => {
  task = { ...WORKING_TASK, with: null };
  const none = await row("General Assistant");
  expect(none.orbs).toBe(1);
  cleanup();
  task = { ...WORKING_TASK };
  const older = await row("General Assistant");
  expect(older.orbs).toBe(1);
});
