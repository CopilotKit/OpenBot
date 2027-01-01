import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  expect,
  test,
} from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import { useState } from "react";
import { useRequestDock } from "@/components/channels/requests/request-dock";
import { RedirectBand } from "@/components/tasks/redirect-band";
import { WorkItemMenu } from "@/components/tasks/work-item-menu";
import { ConversationProvider } from "@/lib/copilot/conversation";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { useWorkDockValue } from "@/lib/requests/drawn-once";
import { requestKeys } from "@/lib/requests/queries";
import { useRedirectScope } from "@/lib/tasks/redirect";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";
import {
  apiSubthread,
  apiTask,
  BOT,
  MAIN,
  SUBTHREAD,
  TASK,
  TITLE,
} from "./work-item.data";

/**
 * REDIRECT ON A WORK ITEM: THE PERSON'S OWN WORDS TO WORK THAT IS RUNNING.
 *
 * The design's Redirect, where Write a reply would be on work that asks nothing: it turns the message
 * box to the work ("Redirecting {title}"), and what the person sends there goes to the work once, by
 * `redirectTask`, with their words and a key for the press. Close turns the box back. A server that
 * doesn't take a Redirect is never offered one.
 *
 * Real: the dock, the menu, the Redirect scope and its band, the query cache and the router. The
 * message box is reduced to its words and Send, calling what the conversation's box calls
 * (channel-chat.tsx `onSubmit`). The server is faked at the HTTP boundary, as the API says it answers.
 */
const asked: { path: string; key: string | null; body: unknown }[] = [];
let status: "working" | "needs_input" = "working";

const ORG = "*/api/v2/organizations/:organizationId";
const server = setupServer(
  http.get(`${ORG}/people/me/requests`, () =>
    HttpResponse.json({
      requests: [],
      counts: { open: 0, later: 0 },
      nextCursor: null,
    }),
  ),
  http.get(`${ORG}/conversations/:id`, () =>
    HttpResponse.json({ conversation: apiSubthread() }),
  ),
  http.get(`${ORG}/tasks/:id`, () =>
    HttpResponse.json({ task: apiTask(status) }),
  ),
  http.post(`${ORG}/tasks/:id/redirect`, async ({ request }) => {
    asked.push({
      path: new URL(request.url).pathname,
      key: request.headers.get("Idempotency-Key"),
      body: await request.json(),
    });
    return HttpResponse.json({ task: apiTask("working") });
  }),
  http.get(`${ORG}/bots`, () =>
    HttpResponse.json({
      bots: [{ id: BOT, name: "General Assistant" }],
      nextCursor: null,
    }),
  ),
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  server.listen({ onUnhandledRequest: "bypass" });
});
beforeEach(() => {
  asked.length = 0;
  status = "working";
});
afterEach(() => {
  cleanup();
  queryClient.clear();
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

/** The main chat, as channel-chat.tsx wires it: the dock, Redirect's scope, the box. */
function MainChat() {
  const dock = useRequestDock({
    conversationId: MAIN,
    botId: BOT,
    botName: "General Assistant",
    savedFinishOf: () => null,
    active: true,
    allWork: true,
    onReplyMessage: async () => undefined,
  });
  const redirecting = useRedirectScope();
  const workDock = useWorkDockValue({ ...dock, redirect: redirecting.start });
  const [text, setText] = useState("");
  const to = redirecting.target;
  return (
    <ConversationProvider ask={null} workDock={workDock}>
      <WorkItemMenu channelId={SUBTHREAD} taskId={TASK} title={TITLE} />
      {to ? <RedirectBand onClose={redirecting.close} target={to} /> : null}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (to) void redirecting.send(text).then(() => setText(""));
        }}
      >
        <textarea
          aria-label={to ? `Redirect ${to.title}` : "Message"}
          onChange={(event) => setText(event.target.value)}
          value={text}
        />
        <button type="submit">Send</button>
      </form>
    </ConversationProvider>
  );
}

function draw(taskRedirect: boolean) {
  const organization = currentOrganizationId();
  queryClient.setQueryData(deploymentKeys.redesign(organization), true);
  queryClient.setQueryData(requestKeys.served(organization), true);
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
    taskRedirect,
  } satisfies DeploymentCapabilities);
  const root = createRootRoute({ component: Outlet });
  const router = createRouter({
    routeTree: root.addChildren([
      createRoute({
        getParentRoute: () => root,
        path: "/",
        component: MainChat,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  return render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router as never} />
    </QueryClientProvider>,
  );
}

test("Redirect on running work turns the box to it, and Send gives the work the person's words once", async () => {
  const view = draw(true);
  const user = userEvent.setup({ document });
  const manage = await view.findByRole("button", { name: `Manage ${TITLE}` });
  await user.click(manage);
  const menu = await view.findByRole("menu");
  // Where Write a reply would be: the work asks nothing, and is running.
  await within(menu).findByRole("menuitem", { name: "Redirect" });
  expect(
    within(menu).queryByRole("menuitem", { name: "Write a reply" }),
  ).toBeNull();

  await user.click(within(menu).getByRole("menuitem", { name: "Redirect" }));
  await view.findByRole("region", { name: `Redirecting ${TITLE}` });
  const box = view.getByRole("textbox", { name: `Redirect ${TITLE}` });
  await user.type(box, "Check Friday's listings too.");
  await user.click(view.getByRole("button", { name: "Send" }));

  await waitFor(() =>
    expect(asked.map(({ path, body }) => ({ path, body }))).toEqual([
      {
        path: `/api/v2/organizations/default/tasks/${TASK}/redirect`,
        body: { text: "Check Friday's listings too." },
      },
    ]),
  );
  expect(asked[0]?.key).toBeTruthy();
  // Sent, the box writes to the conversation again.
  await waitFor(() =>
    expect(
      view.queryByRole("region", { name: `Redirecting ${TITLE}` }),
    ).toBeNull(),
  );
  view.getByRole("textbox", { name: "Message" });
  expect(asked.length).toBe(1);
});

test("Close turns the box back without sending, and a server that doesn't take a Redirect never offers one", async () => {
  const view = draw(true);
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", { name: `Manage ${TITLE}` }),
  );
  await user.click(
    await within(await view.findByRole("menu")).findByRole("menuitem", {
      name: "Redirect",
    }),
  );
  await user.click(
    await view.findByRole("button", { name: "Close and keep draft" }),
  );
  await waitFor(() =>
    expect(
      view.queryByRole("region", { name: `Redirecting ${TITLE}` }),
    ).toBeNull(),
  );
  expect(asked).toEqual([]);
  cleanup();
  queryClient.clear();

  const older = draw(false);
  await user.click(
    await older.findByRole("button", { name: `Manage ${TITLE}` }),
  );
  const menu = await older.findByRole("menu");
  await within(menu).findByRole("menuitem", { name: "Open subthread" });
  expect(within(menu).queryByRole("menuitem", { name: "Redirect" })).toBeNull();
});
