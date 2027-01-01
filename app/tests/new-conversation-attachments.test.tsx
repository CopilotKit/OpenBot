import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { RunAgentInputSchema } from "@ag-ui/core/schemas";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { type AgentProfile, agentKeys } from "@/lib/agents/queries";
import { takeFailedStart } from "@/lib/channels/pending-start";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import { queryClient } from "@/query-client";
import { Route as ChannelNewRoute } from "@/routes/_authed/_app/channel/new";
import { Route as HomeRoute } from "@/routes/_authed/_app/index";
import { ME_PATH, meResponse } from "./accounts-api";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import { botComponentsPath, botComponentsResponse } from "./components-api";
import {
  attachmentPath,
  CONVERSATIONS_PATH,
  conversationOf,
  conversationPage,
  conversationPath,
  problem,
  ROUTE_PATH,
} from "./conversations-api";
import { drawHomeWithoutSidebarToggle } from "./home-fallback-routing.fixture";
import { settleReactWork } from "./settle-react-work";

await drawHomeWithoutSidebarToggle();

/**
 * A FILE ATTACHED BEFORE THE FIRST MESSAGE GOES WITH THAT MESSAGE.
 *
 * `/channel/new` and the home screen create the conversation with the first message, and their
 * composer used to take no files at all: `+` said it had nothing to offer and a drop was refused
 * with "There is no conversation here yet". Now the files are held in the tab, uploaded to the
 * conversation the first message creates, and sent with it, so the Bot reads them on that turn.
 *
 * Everything below the HTTP boundary is real: the routes, the composer, the start sequence, the
 * hand-over to `ChannelChat` and the run request. Only `fetch` is a fixture, answering the upload,
 * withdraw and discard operations as the API does: `POST /conversations/:id/attachments`,
 * `DELETE /attachments/:id` and `DELETE /conversations/:id?discardFailedStart=true`, under
 * `/api/v2/organizations/default`.
 */

const NativeResponse = globalThis.Response;
const BOT = "terra-bot";
/** A Word document with macros: only the server, opening the package, can refuse it. */
const REFUSED = "report.docx";
/** office-package.ts's `officeRefusalSentence` for a macro-enabled file named .docx. */
const REFUSAL = `'${REFUSED}' is a macro-enabled file or a template. Save it as a .docx without macros and attach it again.`;

const bot: AgentProfile = {
  assignedToMe: false,
  keyFromOpenBot: false,
  avatarSeed: "seed",
  builtIn: true,
  canManage: true,
  endpoint: null,
  hasAuth: false,
  hasCallbackToken: false,
  isolated: false,
  isolationActive: false,
  isolationOffReason: null,
  hidden: false,
  pinned: false,
  mine: true,
  name: "Terra Bot",
  roleDescription: "Answers on OpenBot's model.",
  // The person's own General Assistant: where a message nobody was named for goes.
  systemOwned: false,
  packageBotId: "general-assistant",
  title: "Analyst",
  visibility: "private",
  id: BOT,
  runsOnOpenBotModel: false,
};

const channel: AgentChannel = {
  id: "attach-channel",
  name: "Terra Bot",
  agentIds: [BOT],
  threadId: "attach-thread",
  active: true,
  lastMessageAt: "2026-11-11T00:00:00.000Z",
};

/** Every request that creates, uploads, withdraws, discards or runs, in the order it left. */
let trail: string[] = [];
/** The user turns each run carried. */
let runs: unknown[] = [];
let uploads = 0;
let originalFetch: typeof fetch;

function sse(events: unknown[]) {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  Range.prototype.getBoundingClientRect = () => new DOMRect(8, 8, 1, 16);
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
      if (url.pathname === CONVERSATIONS_PATH && method === "POST") {
        trail.push("create");
        return NativeResponse.json(
          { conversation: conversationOf(channel) },
          { status: 201 },
        );
      }
      if (url.pathname === conversationPath(channel.id, "/attachments")) {
        const file = (init?.body as FormData | undefined)?.get("file") as File;
        trail.push(`upload ${file.name}`);
        if (file.name === REFUSED) return problem(415, REFUSAL);
        uploads += 1;
        return NativeResponse.json(
          {
            id: `att-${uploads}`,
            name: file.name,
            // As the server stores it: a zip is kept as a zip, a download the Bot is told about.
            mimeType: file.name.endsWith(".zip")
              ? "application/zip"
              : "text/plain",
            sizeBytes: file.size,
          },
          { status: 201 },
        );
      }
      if (url.pathname.startsWith(attachmentPath("")) && method === "DELETE") {
        trail.push(`withdraw ${url.pathname.split("/").at(-1)}`);
        return new NativeResponse(null, { status: 204 });
      }
      // Where the transcript loads a sent file from.
      if (url.pathname.startsWith(attachmentPath("")))
        return new NativeResponse(null, { status: 200 });
      if (
        url.pathname === conversationPath(channel.id) &&
        method === "DELETE"
      ) {
        trail.push(`discard ${url.searchParams.get("discardFailedStart")}`);
        return new NativeResponse(null, { status: 204 });
      }
      if (url.pathname === ROUTE_PATH)
        return NativeResponse.json({
          botId: BOT,
          name: bot.name,
          reason: "chosen",
          fallback: false,
          viaMention: false,
        });
      const bots = answerBotsList(url, init, { visible: [bot] });
      if (bots) return bots;
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({ bot: bot });
      if (url.pathname === botGrantsPath(BOT)) return botGrantsResponse();
      if (url.pathname === botComponentsPath(BOT))
        return botComponentsResponse();
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/voice-sessions$/.test(
          url.pathname,
        )
      )
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect"))
        return sse([
          { type: "RUN_STARTED", threadId: channel.threadId, runId: "join" },
          { type: "MESSAGES_SNAPSHOT", messages: [] },
          { type: "RUN_FINISHED", threadId: channel.threadId, runId: "join" },
        ]);
      if (url.pathname.endsWith("/run")) {
        const request =
          input instanceof Request ? input : new Request(url, init);
        const body = RunAgentInputSchema.parse(await request.json());
        trail.push("run");
        runs.push(body.messages.filter((message) => message.role === "user"));
        return sse([
          { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
          { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
        ]);
      }
      if (url.pathname === conversationPath(channel.id) && method === "GET")
        return NativeResponse.json({ conversation: conversationOf(channel) });
      if (
        /^\/api\/v2\/organizations\/default\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(
          url.pathname,
        ) &&
        method === "POST"
      )
        return new NativeResponse(null, { status: 204 });
      if (/\/threads\/[^/]+(\/messages)?$/.test(url.pathname))
        return NativeResponse.json({ messages: [] });
      // The new conversation's card orders its Bots as the sidebar does, from the conversation list.
      if (url.pathname === CONVERSATIONS_PATH && method === "GET")
        return NativeResponse.json(conversationPage([]));
      if (url.pathname === ME_PATH)
        return meResponse({
          user: { id: "me", role: "user", email: "me@example.test" },
        });
      throw new Error(`Unexpected fixture request: ${method} ${url.pathname}`);
    },
    {
      preconnect() {
        throw new Error("Unexpected fixture preconnect");
      },
    },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  takeFailedStart();
  trail = [];
  runs = [];
  uploads = 0;
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const rootRoute = createRootRoute({ component: Outlet });
type TestFileRouteWiring = Parameters<typeof ChannelNewRoute.update>[0] & {
  id: string;
  path: string;
  getParentRoute: () => typeof rootRoute;
};
const homeRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/",
  validateSearch: HomeRoute.options.validateSearch,
  component: HomeRoute.options.component,
});
const startRoute = createRoute({
  getParentRoute: () => rootRoute,
  path: "/start/$startId",
  component: () => <p>Starting</p>,
});
const testChannelNewRoute = ChannelNewRoute.update({
  id: "/channel/new",
  path: "/channel/new",
  getParentRoute: () => rootRoute,
} as TestFileRouteWiring);

/** The channel screen, as far as sending goes: the channel record and `ChannelChat` on it. */
function ChannelScreen() {
  const { channelId } = channelRoute.useParams();
  const { data } = useQuery(channelQueryOptions(channelId));
  return data ? <ChannelChat channel={data} runtimeAgentId={BOT} /> : null;
}
const channelRoute = createRoute({
  path: "/channel/$channelId",
  getParentRoute: () => rootRoute,
  component: ChannelScreen,
});
const routeTree = rootRoute.addChildren([
  homeRoute,
  startRoute,
  testChannelNewRoute,
  channelRoute,
]);

function renderAt(entry: string) {
  queryClient.setQueryData(agentKeys.list(false), [bot]);
  const router = createRouter({
    routeTree,
    history: createMemoryHistory({ initialEntries: [entry] }),
  });
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider runtimeUrl="http://localhost/api/copilotkit">
        <RouterProvider router={router} />
      </CopilotKitProvider>
    </QueryClientProvider>,
  );
  return Object.assign(view, {
    router,
    user: userEvent.setup({ document }),
  });
}

function notes(name = "notes.txt") {
  return new File(["Secret word: PINEAPPLE"], name, { type: "text/plain" });
}

/** The attachment parts the first run's user turn carried. */
function sentParts() {
  const [turns] = runs as Array<Array<{ content: unknown }>>;
  const content = turns?.at(-1)?.content;
  return Array.isArray(content)
    ? content.filter((part) => (part as { type: string }).type !== "text")
    : [];
}

test("a file attached with + on /channel/new is uploaded to the conversation it creates and sent with the first message", async () => {
  const view = renderAt(`/channel/new?agent=${BOT}`);

  // Before the fix this composer had no `+` to offer and no file input behind it.
  await view.findByRole("button", { name: "Attach a file" });
  const input = view.container.querySelector(
    'input[type="file"]',
  ) as HTMLInputElement;
  await view.user.upload(input, notes());
  await view.findByLabelText("Remove notes.txt");
  // Held in the tab: nothing is created or uploaded until the message is sent.
  expect(trail).toEqual([]);

  await view.user.click(await view.findByRole("textbox", { name: "Message" }));
  await view.user.keyboard("What is the secret word?{Enter}");

  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  expect(trail).toEqual(["create", "upload notes.txt", "run"]);
  expect(sentParts()).toEqual([
    {
      type: "document",
      source: {
        type: "url",
        value: "/api/attachments/att-1",
        mimeType: "text/plain",
      },
      // The size goes with the part, so a reader decides how to show the file without fetching it.
      metadata: { attachmentId: "att-1", filename: "notes.txt", sizeBytes: 22 },
    },
  ]);
  // And the conversation draws the file in the message it was sent with.
  await waitFor(() =>
    expect(
      view.container
        .querySelector('[data-slot="message-scroller-viewport"]')
        ?.textContent?.includes("notes.txt"),
    ).toBe(true),
  );
});

test("a file dropped on the home composer goes with the message that starts the conversation", async () => {
  const view = renderAt("/");

  const form = (await view.findByRole("textbox", { name: "Message" })).closest(
    "form",
  ) as HTMLFormElement;
  fireEvent.drop(form, {
    dataTransfer: { files: [notes()], types: ["Files"] },
  });
  await view.findByLabelText("Remove notes.txt");
  expect(trail).toEqual([]);

  await view.user.click(view.getByRole("textbox", { name: "Message" }));
  await view.user.keyboard("Read this{Enter}");

  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  expect(trail).toEqual(["create", "upload notes.txt", "run"]);
  expect(sentParts()).toEqual([
    {
      type: "document",
      source: {
        type: "url",
        value: "/api/attachments/att-1",
        mimeType: "text/plain",
      },
      // The size goes with the part, so a reader decides how to show the file without fetching it.
      metadata: { attachmentId: "att-1", filename: "notes.txt", sizeBytes: 22 },
    },
  ]);
});

/*
 * Any file that isn't a picture goes, kept as a download the Bot is told about: a zip goes with the
 * first message as a document part, under the type the server stored it as, with its size.
 */
test("a zip attached on /channel/new goes with the first message as a file", async () => {
  const view = renderAt(`/channel/new?agent=${BOT}`);
  const form = (
    await view.findByRole("button", { name: "Attach a file" })
  ).closest("form") as HTMLFormElement;
  fireEvent.drop(form, {
    dataTransfer: {
      files: [
        new File([new Uint8Array([0x50, 0x4b, 3, 4, 0, 0])], "results.zip", {
          type: "application/zip",
        }),
      ],
      types: ["Files"],
    },
  });
  await view.findByLabelText("Remove results.zip");
  expect(trail).toEqual([]);

  await view.user.click(view.getByRole("textbox", { name: "Message" }));
  await view.user.keyboard("What is in here?{Enter}");

  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  expect(trail).toEqual(["create", "upload results.zip", "run"]);
  expect(sentParts()).toEqual([
    {
      type: "document",
      source: {
        type: "url",
        value: "/api/attachments/att-1",
        mimeType: "application/zip",
      },
      metadata: {
        attachmentId: "att-1",
        filename: "results.zip",
        sizeBytes: 6,
      },
    },
  ]);
});

test("a file the server refuses on the first send takes the new conversation back and keeps the rest of the draft", async () => {
  const view = renderAt(`/channel/new?agent=${BOT}`);

  // Small and named as a Word document: nothing the composer screens for.
  const form = (
    await view.findByRole("button", { name: "Attach a file" })
  ).closest("form") as HTMLFormElement;
  fireEvent.drop(form, {
    dataTransfer: {
      files: [
        notes(),
        new File(["PK\u0003\u0004"], REFUSED, {
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        }),
      ],
      types: ["Files"],
    },
  });
  await view.findByLabelText(`Remove ${REFUSED}`);

  await view.user.click(view.getByRole("textbox", { name: "Message" }));
  await view.user.keyboard("Summarise both{Enter}");

  // The server's own sentence, in the screen's notice.
  expect((await view.findByRole("alert")).textContent).toBe(REFUSAL);
  // The file that did land is withdrawn before the conversation is discarded, so nothing is left
  // staged against a conversation nobody can see. No run.
  const uploaded = trail.filter((step) => step.startsWith("upload")).sort();
  expect(uploaded).toEqual(["upload notes.txt", `upload ${REFUSED}`]);
  expect(trail.slice(-2)).toEqual(["withdraw att-1", "discard true"]);
  expect(trail).not.toContain("run");
  // The words and the file the server took are back in the box for another try; the one it
  // refused is said above, not put back to be refused again.
  await view.findByLabelText("Remove notes.txt");
  const box = view.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe("Summarise both"));
  // Settled first, so a late restore of the refused file would be on screen to be seen.
  await settleReactWork();
  expect(view.queryByLabelText(`Remove ${REFUSED}`)).toBeNull();
  expect(view.router.state.location.pathname).toBe("/channel/new");
});

test("attaching a file and leaving creates no conversation and uploads nothing", async () => {
  const view = renderAt(`/channel/new?agent=${BOT}`);

  const input = (await view.findByRole("button", { name: "Attach a file" }))
    .closest("form")
    ?.querySelector('input[type="file"]') as HTMLInputElement;
  await view.user.upload(input, notes());
  const chip = await view.findByLabelText("Remove notes.txt");
  expect(within(chip.closest("form") as HTMLElement).getByText("notes.txt"));

  await view.router.navigate({ to: "/" });
  await view.findByRole("textbox", { name: "Message" });
  await settleReactWork();

  expect(trail).toEqual([]);
});
