import { expect } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { ChannelChat } from "@/components/channels/channel-chat";
import { GALLERY as ACTIVITY } from "@/components/gallery/activity";
import { GALLERY as CARDS } from "@/components/gallery/cards";
import { GALLERY as CHARTS } from "@/components/gallery/charts";
import { GALLERY as DECISIONS } from "@/components/gallery/decisions";
import { GALLERY as FORMS } from "@/components/gallery/form";
import { GALLERY as QUOTES } from "@/components/gallery/quote";
import { GALLERY as TABLES } from "@/components/gallery/table";
import type { AgentChannel } from "@/lib/channels/queries";
import { GALLERY_COMPONENTS } from "@/lib/copilot/gallery-registry";
import { CopilotProvider } from "@/lib/copilot/provider";
import { deploymentKeys } from "@/lib/deployment/queries";
import { queryClient } from "@/query-client";
import { MY_CAPABILITIES_PATH } from "./admin-settings-api";
import { botGrantsPath, botGrantsResponse } from "./bot-grants-api";
import { answerBotsList, botPath } from "./bots-api";
import {
  ANNOUNCE_COMPONENTS_PATH,
  announcedResponse,
  botComponentsPath,
  botComponentsResponse,
} from "./components-api";
import { settleReactWork } from "./settle-react-work";

/**
 * The signed-in app, as a person's conversation with one Bot sends its runs: the app's own
 * CopilotKit provider with every tool it registers, and every component of the gallery, as Vite
 * registers them (`import.meta.glob` is Vite's, so `bun test` finds none by itself).
 *
 * The Bot is the one with the most to offer: every component, its computer and both authoring
 * skills, with generative UI on. So its runs are production-sized: about 145 KB each, sent whole.
 *
 * Every run the app sends is kept as it left (`runs`), and answered by `answerRun`, which is the
 * server: by default a short reply.
 */

import { storedPage } from "./stored-thread";
import { STATE_PART_MIN_CHARS } from "@openbot/shared/run-parts";

export { storedPage };

/**
 * Which of a stock LangGraph state's four copies of the run's tools and context are large enough to
 * go by reference (`STATE_PART_MIN_CHARS`), in the order the page holds them. The tools always are;
 * the context is only while it carries a guide, which since the drawing guidance is read on request
 * (the speed build, 12 Dec 2026) it may not.
 */
export function largePaths(state: unknown): string[][] {
  return STOCK_COPIES.filter(
    (path) => copyLength(state, path) >= STATE_PART_MIN_CHARS,
  );
}

/** How much of those copies is too small to go by reference, and rides in the state as it is. */
export function smallPiecesLength(state: unknown): number {
  return STOCK_COPIES.map((path) => copyLength(state, path))
    .filter((length) => length < STATE_PART_MIN_CHARS)
    .reduce((sum, length) => sum + length, 0);
}

/** The four places a stock LangGraph state keeps the run's tools and context. */
const STOCK_COPIES = [
  ["ag-ui", "context"],
  ["ag-ui", "tools"],
  ["copilotkit", "actions"],
  ["copilotkit", "context"],
];

function copyLength(state: unknown, path: string[]): number {
  const value = path.reduce<unknown>(
    (at, key) => (at as Record<string, unknown> | undefined)?.[key],
    state,
  );
  return (JSON.stringify(value) ?? "").length;
}

export const BOT = "run-parts-bot";
const channel: AgentChannel = {
  id: "run-parts-channel",
  name: "Run parts",
  agentIds: [BOT],
  threadId: "run-parts-thread",
  active: true,
  lastMessageAt: null,
};
const NativeResponse = globalThis.Response;
const EVERY_COMPONENT = [
  ...ACTIVITY,
  ...CARDS,
  ...CHARTS,
  ...DECISIONS,
  ...FORMS,
  ...QUOTES,
  ...TABLES,
];

/** A run as it left the browser: its body, exactly. */
export type SentRun = { raw: string; body: Record<string, unknown> };

export function sse(events: unknown[]): Response {
  return new NativeResponse(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** A run answered in a word, as a Bot does. */
export function reply(body: Record<string, unknown>): Response {
  const id = `reply-${String(body.runId)}`;
  return sse([
    { type: "RUN_STARTED", threadId: body.threadId, runId: body.runId },
    { type: "TEXT_MESSAGE_START", messageId: id, role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: id, delta: "Done." },
    { type: "TEXT_MESSAGE_END", messageId: id },
    { type: "RUN_FINISHED", threadId: body.threadId, runId: body.runId },
  ]);
}

class QuietSocket {
  static readonly OPEN = 1;
  readyState = 0;
  onopen: (() => void) | null = null;
  onclose: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  send() {}
  close() {}
}

export const runs: SentRun[] = [];

/** What the conversation's thread holds, in the store's dialect; empty unless a test fills it. */
export const storedThread: Record<string, unknown>[] = [];
/** Each read of the thread's messages, as asked. */
export const threadReads: URLSearchParams[] = [];

/** Every join of the conversation the app sends (`agent/<id>/connect`), as it left. */
export const joins: SentRun[] = [];

/** A join answered with an empty conversation. */
export function emptyJoin(join: SentRun): Response {
  const threadId = join.body.threadId;
  return sse([
    { type: "RUN_STARTED", threadId, runId: "join" },
    { type: "MESSAGES_SNAPSHOT", messages: [] },
    { type: "RUN_FINISHED", threadId, runId: "join" },
  ]);
}

/** The server's answer to each join. */
let answerJoin: (join: SentRun) => Response | Promise<Response> = emptyJoin;
export function answerJoinsWith(
  answer: (join: SentRun) => Response | Promise<Response>,
) {
  answerJoin = answer;
}
/** The server's answer to each run. */
export let answerRun: (run: SentRun) => Response | Promise<Response> = (run) =>
  reply(run.body);
export function answerRunsWith(
  answer: (run: SentRun) => Response | Promise<Response>,
) {
  answerRun = answer;
}

/** The server's answer to each read of the deployment: by default none (404). */
let answerDeployment: (() => Response) | undefined;
export function answerDeploymentWith(answer: (() => Response) | undefined) {
  answerDeployment = answer;
}

let originalFetch: typeof fetch;
let originalSocket: typeof WebSocket;
let added: typeof EVERY_COMPONENT = [];

export function setUpApp() {
  if (GALLERY_COMPONENTS.length === 0) {
    added = [...EVERY_COMPONENT].sort((a, b) => a.name.localeCompare(b.name));
    GALLERY_COMPONENTS.push(...added);
  }
  GlobalRegistrator.register();
  originalFetch = globalThis.fetch;
  originalSocket = globalThis.WebSocket;
  globalThis.WebSocket = QuietSocket as unknown as typeof WebSocket;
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
      const request = input instanceof Request ? input : new Request(url, init);
      if (url.pathname === ANNOUNCE_COMPONENTS_PATH) return announcedResponse();
      if (url.pathname === botComponentsPath(BOT))
        return botComponentsResponse(
          EVERY_COMPONENT.map((spec) => ({
            name: spec.name,
            description: spec.description,
          })),
        );
      if (url.pathname === botPath(BOT))
        return NativeResponse.json({
          bot: {
            id: BOT,
            name: "Run parts",
            visibility: "public",
            canManage: true,
          },
        });
      if (url.pathname === botGrantsPath(BOT))
        return botGrantsResponse({
          skills: [
            {
              slug: "bot-creator",
              title: "Make a coworker",
              summary: "",
              instructions: "",
            },
            {
              slug: "skill-creator",
              title: "Make a skill",
              summary: "",
              instructions: "",
            },
          ],
          tools: [],
        });
      if (answerDeployment && /\/deployment$/.test(url.pathname))
        return answerDeployment();
      if (url.pathname === MY_CAPABILITIES_PATH)
        return NativeResponse.json({ capabilities: {}, enforced: false });
      if (url.pathname.endsWith("/info"))
        return NativeResponse.json({
          version: "fixture",
          agents: { [BOT]: { description: "Fixture", capabilities: {} } },
          mode: "sse",
          telemetryDisabled: true,
        });
      if (url.pathname.endsWith("/connect")) {
        const raw = await request.text();
        const join = { raw, body: JSON.parse(raw) as Record<string, unknown> };
        joins.push(join);
        return answerJoin(join);
      }
      if (url.pathname.endsWith("/run")) {
        const raw = await request.text();
        const run = { raw, body: JSON.parse(raw) as Record<string, unknown> };
        runs.push(run);
        return answerRun(run);
      }
      if (url.pathname.match(/\/threads\/[^/]+\/messages$/)) {
        threadReads.push(url.searchParams);
        return NativeResponse.json(storedPage(storedThread, url.searchParams));
      }
      const bots = answerBotsList(url, init, { visible: [] });
      if (bots) return bots;
      if (/^\/api\/plugins\/for\/[^/]+$/.test(url.pathname))
        return NativeResponse.json({ skills: [], tools: [] });
      if (/voice-sessions$/.test(url.pathname))
        return NativeResponse.json({ sessions: [], nextCursor: null });
      if (/\/(activity|signal-busy|mark-read)$/.test(url.pathname))
        return new NativeResponse(null, { status: 204 });
      if (/approval-modes\/[^/]+$/.test(url.pathname))
        return NativeResponse.json({ asksEveryStep: false });
      return NativeResponse.json({ error: "Not found" }, { status: 404 });
    },
    { preconnect: () => undefined },
  );
}

export async function tearDownApp() {
  cleanup();
  await settleReactWork();
  for (const spec of added)
    GALLERY_COMPONENTS.splice(GALLERY_COMPONENTS.indexOf(spec), 1);
  added = [];
  globalThis.fetch = originalFetch;
  globalThis.WebSocket = originalSocket;
  GlobalRegistrator.unregister();
}

/**
 * The app open on the Bot's conversation, on a server that does or doesn't take a run's parts by
 * reference, with `send` to type a message and press Enter.
 */
export async function openConversation(options: {
  runPartsByReference: boolean | undefined;
  runStateByReference?: boolean;
  runHistoryByReference?: boolean;
  /**
   * False: what the server can do was never read, as when the signed-in gate's read of it failed
   * (this server answers the deployment with 404). By default it is in, as the gate leaves it.
   */
  capabilitiesRead?: boolean;
}) {
  cleanup();
  queryClient.clear();
  runs.length = 0;
  joins.length = 0;
  threadReads.length = 0;
  if (options.capabilitiesRead !== false)
    queryClient.setQueryData(deploymentKeys.capabilities(), {
      generativeUi: true,
      selfHostBanner: false,
      localEvaluation: false,
      ...(options.runPartsByReference === undefined
        ? {}
        : { runPartsByReference: options.runPartsByReference }),
      ...(options.runStateByReference === undefined
        ? {}
        : { runStateByReference: options.runStateByReference }),
      ...(options.runHistoryByReference === undefined
        ? {}
        : { runHistoryByReference: options.runHistoryByReference }),
    } as never);
  const view = render(
    <QueryClientProvider client={queryClient}>
      <CopilotProvider>
        <ChannelChat channel={channel} runtimeAgentId={BOT} />
      </CopilotProvider>
    </QueryClientProvider>,
  );
  const user = userEvent.setup({ document: view.container.ownerDocument });
  const editor = await view.findByRole("textbox", { name: "Message" });
  await waitFor(() =>
    expect(editor.getAttribute("aria-disabled")).not.toBe("true"),
  );
  const send = async (text: string) => {
    const before = runs.length;
    await user.click(editor);
    await user.keyboard(text);
    await user.keyboard("{Enter}");
    await waitFor(() => expect(runs.length).toBeGreaterThan(before), {
      timeout: 10_000,
    });
    return runs[runs.length - 1] as SentRun;
  };
  return { view, send };
}
