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
 * A FILE THE SERVER REFUSES AFTER SEND, ON A COMPOSER THAT HOLDS FILES, COSTS THE PERSON NOTHING ELSE.
 *
 * Home and `/channel/new` hold files in the tab and upload them only once Send has made the
 * conversation. The composer screens only what the server always refuses, so a text file over the
 * server's 1MB limit for text is held, and refused by the server after Send. The conversation made
 * for that message is taken back, and the words and every file the server took come back to the
 * box, with the server's sentence about the one it refused. The refused file does not come back: on
 * the strip it would be refused again by the next Send.
 *
 * Harness as `new-conversation-attachments.test.tsx`: everything below `fetch` is real.
 */
const NativeResponse = globalThis.Response;
const BOT = "terra-bot";
const REFUSED = "big.txt";
const REFUSAL = `'${REFUSED}' is larger than the 1MB limit for text files.`;
/** Turned away by a proxy in front of OpenBot, with its own page and no sentence of the server's. */
const PROXIED = "scan.txt";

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
/** The once-only key each create went under, in order. */
let createKeys: string[] = [];
/** The next create is made by the server and its answer lost on the way back. */
let loseCreate = false;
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
        createKeys.push(
          new Headers(init?.headers).get("Idempotency-Key") ?? "",
        );
        // Made, and its answer lost on the way back.
        if (loseCreate) {
          loseCreate = false;
          throw new TypeError("Failed to fetch");
        }
        return NativeResponse.json(
          { conversation: conversationOf(channel) },
          { status: 201 },
        );
      }
      if (url.pathname === conversationPath(channel.id, "/attachments")) {
        const file = (init?.body as FormData | undefined)?.get("file") as File;
        trail.push(`upload ${file.name}`);
        if (file.name === REFUSED) return problem(413, REFUSAL);
        if (file.name === PROXIED)
          return new NativeResponse(
            "<html>413 Request Entity Too Large</html>",
            {
              status: 413,
              headers: { "content-type": "text/html" },
            },
          );
        uploads += 1;
        return NativeResponse.json(
          {
            id: `att-${uploads}`,
            name: file.name,
            mimeType: "text/plain",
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
  createKeys = [];
  loseCreate = false;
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

/** A text file over the server's 1MB limit for text, under the 8MB the composer screens to. */
function big() {
  return new File(["x".repeat(2 * 1024 * 1024)], REFUSED, {
    type: "text/plain",
  });
}

function dropOn(form: HTMLFormElement, files: File[]) {
  fireEvent.drop(form, { dataTransfer: { files, types: ["Files"] } });
}

test("on /channel/new, a held file the server refuses after Send comes back as its refusal, and the words and the other file come back to send", async () => {
  const view = renderAt(`/channel/new?agent=${BOT}`);
  const form = (
    await view.findByRole("button", { name: "Attach a file" })
  ).closest("form") as HTMLFormElement;
  dropOn(form, [notes(), big()]);
  // Under the largest limit, so held: the server is the one that knows text is held to 1MB.
  await view.findByLabelText(`Remove ${REFUSED}`);

  await view.user.click(view.getByRole("textbox", { name: "Message" }));
  await view.user.keyboard("Summarise both{Enter}");

  // The server's own sentence.
  expect((await view.findByRole("alert")).textContent).toBe(REFUSAL);
  // The file that did land is withdrawn before the conversation is discarded.
  expect(trail.slice(-2)).toEqual(["withdraw att-1", "discard true"]);
  expect(trail).not.toContain("run");
  const box = view.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe("Summarise both"));
  await view.findByLabelText("Remove notes.txt");
  // The refused file is not put back, to be refused again by the next Send.
  await settleReactWork();
  expect(view.queryByLabelText(`Remove ${REFUSED}`)).toBeNull();

  // Send again: the words and the file the server took go, and the message runs.
  trail = [];
  await view.user.click(box);
  await view.user.keyboard("{Enter}");
  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  expect(trail).toEqual(["create", "upload notes.txt", "run"]);
  expect(
    sentParts().map(
      (part) => (part as { metadata: { filename: string } }).metadata.filename,
    ),
  ).toEqual(["notes.txt"]);
});

test("on home, a held file the server refuses after Send comes back as its refusal, and the words and the other file come back to send", async () => {
  const view = renderAt("/");
  const form = (await view.findByRole("textbox", { name: "Message" })).closest(
    "form",
  ) as HTMLFormElement;
  dropOn(form, [notes(), big()]);
  await view.findByLabelText(`Remove ${REFUSED}`);

  await view.user.click(view.getByRole("textbox", { name: "Message" }));
  await view.user.keyboard("Read these{Enter}");

  // Back home from the placeholder, with the server's own sentence under the box.
  expect(
    (await view.findByRole("alert", {}, { timeout: 5000 })).textContent,
  ).toBe(REFUSAL);
  expect(view.router.state.location.pathname).toBe("/");
  expect(trail.slice(-2)).toEqual(["withdraw att-1", "discard true"]);
  expect(trail).not.toContain("run");
  const box = view.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe("Read these"));
  await view.findByLabelText("Remove notes.txt");
  await settleReactWork();
  expect(view.queryByLabelText(`Remove ${REFUSED}`)).toBeNull();
});

/*
 * TRY AGAIN MAKES A NEW CONVERSATION ONCE. The server made the conversation and its answer was lost on
 * the way back, so the screen says the message wasn't sent. Try again asks again under the first try's
 * once-only key (`Idempotency-Key`), which the server answers with the conversation it already made:
 * never a second conversation with the same first message. Before, each Send made a new key.
 */
test("on /channel/new, Try again after a start whose answer was lost asks under the first try's key", async () => {
  loseCreate = true;
  const view = renderAt(`/channel/new?agent=${BOT}`);
  await view.user.click(await view.findByRole("textbox", { name: "Message" }));
  await view.user.keyboard("Plan my week{Enter}");

  const ended = await view.findByRole("group", { name: "How the turn ended" });
  const box = view.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe("Plan my week"));
  await view.user.click(
    within(ended).getByRole("button", { name: "Try again" }),
  );

  await waitFor(() => expect(trail).toContain("run"), { timeout: 5000 });
  expect(createKeys).toHaveLength(2);
  expect(createKeys[0]).not.toBe("");
  expect(createKeys[1]).toBe(createKeys[0] as string);
});

/*
 * Only the server's own refusal of the file takes it off the draft. A 413 page from a proxy carries
 * no sentence of the server's: the file may go through another way (a smaller part, a proxy put
 * right), so it comes back with the words, to be sent again.
 */
test("on /channel/new, a held file turned away by a proxy, with no refusal of the server's, comes back with the draft", async () => {
  const view = renderAt(`/channel/new?agent=${BOT}`);
  const form = (
    await view.findByRole("button", { name: "Attach a file" })
  ).closest("form") as HTMLFormElement;
  dropOn(form, [notes(), notes(PROXIED)]);
  await view.findByLabelText(`Remove ${PROXIED}`);

  await view.user.click(view.getByRole("textbox", { name: "Message" }));
  await view.user.keyboard("Summarise both{Enter}");

  expect((await view.findByRole("alert")).textContent).toBe(
    `'${PROXIED}' couldn't be uploaded. Try again.`,
  );
  expect(trail.slice(-2)).toEqual(["withdraw att-1", "discard true"]);
  expect(trail).not.toContain("run");
  const box = view.getByRole("textbox", { name: "Message" });
  await waitFor(() => expect(box.textContent).toBe("Summarise both"));
  await view.findByLabelText("Remove notes.txt");
  await settleReactWork();
  expect(view.queryByLabelText(`Remove ${PROXIED}`)).not.toBeNull();
});
