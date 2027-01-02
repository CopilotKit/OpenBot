import { afterAll, afterEach, beforeAll, expect } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { parse } from "yaml";
import { getGetBotResponseMock } from "@/lib/api/generated/bots/bots.msw";
import { ReportedErrorComponent } from "@/lib/error-reporting";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { routeTree } from "@/routeTree.gen";
import { approvalInboxResponse } from "./approvals-api";
import { botGrantsResponse } from "./bot-grants-api";
import { answerBotAttention } from "./bots-api";
import { conversationOf, conversationPath } from "./conversations-api";
import { answerFrame, type World } from "./inbox-scene";
import { isPhoenixFrame } from "./phoenix-frame";
import { settleReactWork } from "./settle-react-work";

/**
 * A BOT'S CHAT OPENED COLD, FOR A TEST THAT COUNTS WHAT IT ASKS.
 *
 * The app as it ships (its generated route tree, sign-in gate, frame and the conversation's page),
 * opened at a Bot's chat with nothing cached, against a stand-in for OpenBot's API at the fetch
 * boundary and for the gateway's thread join over its real Phoenix protocol. The gateway replays the
 * thread slower than the join waits for it (`JOIN_DEADLINE_MS`), as it does for a long conversation;
 * the store answers its read in a moment. Every request the page sends is kept, in order.
 *
 * `eventsSocket`: whether the app's own socket (the conversation list's live events) reaches the
 * stand-in, which takes it and says nothing on it. Left out, it finds nothing at the page's address
 * and stays closed.
 *
 * One scene a test file: the page's query client, request limiter and kept conversations are each
 * held once by the process, as a tab holds them.
 */

const NativeResponse = globalThis.Response;
const NativeWebSocket = globalThis.WebSocket;
export const ORGANIZATION = "/api/v2/organizations/default";
export const BOT_ID = "bot_cold";
export const CHANNEL_ID = "channel_cold";
export const THREAD = "thread_cold";
const TOPIC = `thread:${THREAD}`;
export const LAST_REPLY = "The cycle is on track and nothing is blocked.";
/** Longer than the join waits for a replay (`JOIN_DEADLINE_MS`, 1.5 s), as a long thread's is. */
export const SLOW_REPLAY_MS = 2_500;
/** How long the store takes to answer a read of the history. */
const HISTORY_MS = 50;

const STORED = [
  { id: "cold-user-1", role: "user", content: "How is the cycle going?" },
  { id: "cold-reply-1", role: "assistant", content: "Checking the board." },
  { id: "cold-user-2", role: "user", content: "And now?" },
  { id: "cold-reply-2", role: "assistant", content: LAST_REPLY },
];

const BOT = {
  ...getGetBotResponseMock().bot,
  id: BOT_ID,
  name: "Cycle Scout",
  mine: true,
  canManage: true,
  systemOwned: false,
  visibility: "private" as const,
  hidden: false,
  builtIn: false,
  endpoint: null,
  framework: "LangChain",
};

export const CHANNEL = {
  id: CHANNEL_ID,
  name: "Cycle Scout",
  agentIds: [BOT_ID],
  threadId: THREAD,
  active: true,
  summary: null,
  lastMessage: LAST_REPLY,
  lastMessageAgentId: BOT_ID,
  lastMessageAt: "2026-12-31T11:59:00.000Z",
  createdAt: "2026-12-01T09:00:00.000Z",
  pinned: false,
  lastReadAt: "2026-12-31T11:59:00.000Z",
};

export type Asked = {
  method: string;
  path: string;
  search: string;
  at: number;
};

const trace = process.env.COLD_LOAD_TRACE === "1";

function json(body: unknown, status = 200) {
  return NativeResponse.json(body, { status });
}

type Spec = {
  paths: Record<string, Record<string, unknown>>;
  components: { examples: Record<string, { value: unknown }> };
};

/**
 * Every other read answered as the API describes its answer: the first example its spec gives for
 * the read's 200 (api/openapi.yaml). So each read the page makes gets the server's own shape, as on
 * a real server, and none fails and is asked again for want of a stand-in.
 */
function specAnswers(): (method: string, url: URL) => Response | undefined {
  const spec = parse(
    readFileSync(
      join(import.meta.dir, "..", "..", "api", "openapi.yaml"),
      "utf8",
    ),
  ) as Spec;
  const exampleValue = (example: unknown): unknown => {
    const ref = (example as { $ref?: string } | undefined)?.$ref;
    if (ref)
      return spec.components.examples[ref.split("/").at(-1) ?? ""]?.value;
    return (example as { value?: unknown } | undefined)?.value;
  };
  const reads = Object.entries(spec.paths).flatMap(([template, item]) => {
    const get = item.get as
      | {
          responses?: Record<
            string,
            {
              content?: Record<
                string,
                { example?: unknown; examples?: Record<string, unknown> }
              >;
            }
          >;
        }
      | undefined;
    const content = get?.responses?.["200"]?.content?.["application/json"];
    if (!content) return [];
    const body =
      content.example ?? exampleValue(Object.values(content.examples ?? {})[0]);
    if (body === undefined) return [];
    const pattern = new RegExp(`^${template.replace(/\{[^}]+\}/g, "[^/]+")}$`);
    return [{ pattern, body }];
  });
  return (method, url) => {
    if (method !== "GET") return undefined;
    const read = reads.find(({ pattern }) => pattern.test(url.pathname));
    return read ? json(structuredClone(read.body)) : undefined;
  };
}

/** The thread's events, as the gateway replays them: the last turn, its reply whole. */
function replayed(): unknown[] {
  const event = (seq: number, fields: Record<string, unknown>) => ({
    ...fields,
    threadId: THREAD,
    runId: "cold-run",
    metadata: { cpki_event_id: `cold-${seq}` },
  });
  return [
    event(1, { type: "RUN_STARTED" }),
    event(2, {
      type: "TEXT_MESSAGE_START",
      messageId: "cold-reply-2",
      role: "assistant",
    }),
    event(3, {
      type: "TEXT_MESSAGE_CONTENT",
      messageId: "cold-reply-2",
      delta: LAST_REPLY,
    }),
    event(4, { type: "TEXT_MESSAGE_END", messageId: "cold-reply-2" }),
    event(5, { type: "RUN_FINISHED" }),
  ];
}

export function coldLoadScene({
  eventsSocket,
  answer,
  offers,
}: {
  eventsSocket: boolean;
  /** More the deployment offers, by getDeployment's own field (`mainConversations`...). */
  offers?: Record<string, boolean>;
  /** Reads a test answers itself, before the scene's own: undefined for the scene's. */
  answer?: (method: string, url: URL) => Response | undefined;
}) {
  let asked: Asked[] = [];
  let opened = 0;
  let gateway: ReturnType<typeof Bun.serve>;
  const originalFetch = globalThis.fetch;
  const world: World = {
    scene: "inbox",
    usedUp: false,
    redesign: true,
    ...(offers ? { offers } : {}),
  };
  const fromSpec = specAnswers();

  /** What the Bot's chat reads that the frame's world doesn't answer. */
  function answerChat(method: string, url: URL): Response | undefined {
    const path = url.pathname;
    if (path === "/api/copilotkit/info")
      return json({
        version: "fixture",
        agents: { [BOT_ID]: { description: "Fixture", capabilities: {} } },
        mode: "intelligence",
        intelligence: { wsUrl: `ws://127.0.0.1:${gateway.port}/client` },
        telemetryDisabled: true,
      });
    if (path === `/api/copilotkit/agent/${BOT_ID}/connect`)
      return json({
        threadId: THREAD,
        runId: null,
        joinToken: "join-token",
        realtime: {
          clientUrl: `ws://127.0.0.1:${gateway.port}/client`,
          topic: TOPIC,
        },
      });
    if (path === conversationPath(CHANNEL_ID) && method === "GET")
      return json({ conversation: conversationOf(CHANNEL) });
    if (path === `${ORGANIZATION}/conversations` && method === "GET")
      return json({
        conversations: [conversationOf(CHANNEL)],
        nextCursor: null,
      });
    if (path === conversationPath(CHANNEL_ID, "/run-status"))
      return json({ runId: null });
    if (/\/conversations\/[^/]+\/(activity|signal-busy|mark-read)$/.test(path))
      return new NativeResponse(null, { status: 204 });
    if (/\/conversations\/[^/]+\/voice-sessions$/.test(path))
      return json({ sessions: [], nextCursor: null });
    if (path === `${ORGANIZATION}/bots` && method === "GET")
      return json({ bots: [BOT], nextCursor: null });
    if (path === `${ORGANIZATION}/bots/${BOT_ID}`) return json({ bot: BOT });
    if (path === `${ORGANIZATION}/bots/${BOT_ID}/grants`)
      return botGrantsResponse();
    const inbox = approvalInboxResponse(path, {
      enabled: true,
      requests: [],
      rules: [],
      teamRules: [],
      questions: [],
    });
    if (inbox) return inbox;
    return answerBotAttention(url.href, undefined, { bots: [] });
  }

  async function serve(
    input: RequestInfo | URL,
    init?: RequestInit,
  ): Promise<Response> {
    const url = new URL(
      input instanceof Request ? input.url : String(input),
      "http://localhost",
    );
    const method = (
      init?.method ?? (input instanceof Request ? input.method : "GET")
    ).toUpperCase();
    asked.push({
      method,
      path: url.pathname,
      search: url.search,
      at: performance.now() - opened,
    });
    if (/\/threads\/[^/]+\/messages$/.test(url.pathname)) {
      await new Promise((resolve) => setTimeout(resolve, HISTORY_MS));
      return json({ messages: STORED });
    }
    const answered =
      answer?.(method, url) ??
      answerChat(method, url) ??
      answerFrame(world, method, url, init) ??
      fromSpec(method, url) ??
      json({ type: "about:blank", status: 404, code: "NOT_FOUND" }, 404);
    if (trace && answered.status >= 400)
      console.log(`unanswered ${answered.status} ${method} ${url.pathname}`);
    return answered;
  }

  /** Every socket the page opens reaches the stand-in, the app's own moved from the page's address. */
  class RoutedSocket extends NativeWebSocket {
    constructor(address: string | URL, protocols?: string | string[]) {
      const url = new URL(String(address));
      if (url.hostname === "localhost") url.host = `127.0.0.1:${gateway.port}`;
      super(url, protocols);
    }
  }

  beforeAll(() => {
    gateway = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request, server) {
        return server.upgrade(request, { data: undefined })
          ? undefined
          : new NativeResponse("upgrade failed", { status: 400 });
      },
      websocket: {
        message(socket, message) {
          if (!isPhoenixFrame(message)) return;
          const [joinRef, ref, topic, event] = JSON.parse(String(message)) as [
            string | null,
            string | null,
            string,
            string,
            unknown,
          ];
          socket.send(
            JSON.stringify([
              joinRef,
              ref,
              topic,
              "phx_reply",
              { status: "ok", response: {} },
            ]),
          );
          if (event !== "phx_join" || topic !== TOPIC) return;
          const send = (name: string, payload: unknown) => {
            if (socket.readyState === 1)
              socket.send(
                JSON.stringify([joinRef, null, TOPIC, name, payload]),
              );
          };
          void (async () => {
            await new Promise((resolve) => setTimeout(resolve, SLOW_REPLAY_MS));
            const events = replayed();
            for (const one of events) send("ag_ui_event", one);
            const last = `cold-${events.length}`;
            send("replay_complete", { latestEventId: last });
            send("stream_idle", { latestEventId: last });
          })();
        },
      },
    });
    GlobalRegistrator.register({ url: "http://localhost/" });
    globalThis.WebSocket = (
      eventsSocket ? RoutedSocket : NativeWebSocket
    ) as typeof WebSocket;
    globalThis.fetch = Object.assign(serve, {
      preconnect: originalFetch.preconnect,
    });
    setCurrentOrganization("default");
  });
  afterEach(async () => {
    cleanup();
    await settleReactWork();
    queryClient.clear();
  });
  afterAll(async () => {
    await settleReactWork();
    globalThis.fetch = originalFetch;
    globalThis.WebSocket = NativeWebSocket;
    await GlobalRegistrator.unregister();
    gateway.stop(true);
  });

  const sleep = (milliseconds: number) =>
    act(
      () => new Promise<void>((resolve) => setTimeout(resolve, milliseconds)),
    );

  return {
    /** Every request the page sent since it was opened, in order. */
    asked: (): readonly Asked[] => asked,
    /** Now, on the clock each request's `at` is on: since the page was opened. */
    since: () => performance.now() - opened,
    sleep,
    /** The app as it ships, opened cold at the Bot's chat, once its last reply is on screen. */
    async openCold() {
      asked = [];
      opened = performance.now();
      const router = createRouter({
        routeTree,
        history: createMemoryHistory({
          initialEntries: [`/channel/${CHANNEL_ID}`],
        }),
        context: { queryClient },
        defaultErrorComponent: ReportedErrorComponent,
      });
      const view = render(
        <QueryClientProvider client={queryClient}>
          <RouterProvider router={router as never} />
        </QueryClientProvider>,
      );
      await waitFor(
        () => expect(view.container.textContent ?? "").toContain(LAST_REPLY),
        { timeout: 10_000 },
      );
      return view;
    },
    /** How many times the page asked for `path` (GET), by what it asked. */
    readsOf(path: RegExp, search: (query: URLSearchParams) => boolean) {
      return asked.filter(
        (one) =>
          one.method === "GET" &&
          path.test(one.path) &&
          search(new URLSearchParams(one.search)),
      ).length;
    },
    /** Every request as method, path and the names of its query, with how many times it was sent. */
    byRequest(): Map<string, number> {
      const counted = new Map<string, number>();
      for (const one of asked) {
        const names = [...new URLSearchParams(one.search).keys()].join("&");
        const key = `${one.method} ${one.path}${names ? `?${names}` : ""}`;
        counted.set(key, (counted.get(key) ?? 0) + 1);
      }
      return counted;
    },
    /** Everything the page asked, one line each, when COLD_LOAD_TRACE=1. */
    trace() {
      if (!trace) return;
      for (const one of asked)
        console.log(
          `${Math.round(one.at)} ${one.method} ${one.path}${one.search}`,
        );
    },
  };
}
