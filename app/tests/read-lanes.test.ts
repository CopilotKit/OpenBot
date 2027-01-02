import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import type { FetchQueryOptions } from "@tanstack/react-query";
import { approvalSettingsOptions } from "@/lib/approvals";
import { botAttentionQueryOptions } from "@/lib/bot-lifecycle/queries";
import {
  channelQueryOptions,
  rankingConversationQueryOptions,
} from "@/lib/channels/queries";
import { chiefOfStaffQueryOptions } from "@/lib/chief-of-staff/queries";
import { REQUESTS_AT_ONCE } from "@/lib/client";
import { componentListQueryOptions } from "@/lib/components/queries";
import { readThreadMessages } from "@/lib/copilot/thread-messages";
import { myCapabilitiesQueryOptions } from "@/lib/enterprise/queries";
import {
  importListQueryOptions,
  importReminderQueryOptions,
} from "@/lib/imports/queries";
import { workHistoryQueryOptions } from "@/lib/main-chat/live-work";
import {
  importListInQueryOptions,
  importListQueryOptions as movesHereQueryOptions,
} from "@/lib/moves/queries";
import { receivedInvitationsQueryOptions } from "@/lib/organizations/queries";
import { agentSkillsQueryOptions } from "@/lib/plugins/queries";
import { skillListQueryOptions } from "@/lib/skills/queries";
import { taskListQueryOptions } from "@/lib/tasks/queries";
import {
  dismissedTaskListQueryOptions,
  tasksListQueryOptions,
} from "@/lib/tasks-list/queries";
import { queryClient } from "@/query-client";

/**
 * WHAT A SCREEN SHOWS GOES OUT FIRST. The page sends only `REQUESTS_AT_ONCE` requests at once; what a
 * screen shows (the conversation, its messages, the Bot, what the person may use) goes ahead of reads
 * nobody looks at yet (the skills, the task list, the approval rules, the imports, the invitations),
 * whatever was asked first, and those go only once it has been answered (lib/request-lanes.ts).
 *
 * FOUND ON STAGING (build 345, 1 Jan 2027): in a Bot's chat opened cold, the messages read waited
 * behind about 35 reads of panels that were closed, going out one or two at a time; the server answered
 * it in about 176 ms, and the last message showed about 2 s after the message box.
 *
 * Through the app's one query client, its real read factories and its client, to a stand-in server
 * that answers only when told, so what is in flight at each moment is seen.
 */

const NativeResponse = globalThis.Response;
const originalFetch = globalThis.fetch;

const CONVERSATION = "channel_open";
const ORGANIZATION = "/api/v2/organizations/default";
const CAPABILITIES = `${ORGANIZATION}/people/me/capabilities`;
const CONVERSATION_PATH = `${ORGANIZATION}/conversations/${CONVERSATION}`;
const MESSAGES = `${CONVERSATION_PATH}/messages`;
const THREAD = "thread_open";
const THREAD_MESSAGES = `/api/copilotkit/threads/${THREAD}/messages`;
/** What a Bot's chat shows first, as the reads here ask for it. */
const FIRST_CONTENT = new Set([CAPABILITIES, CONVERSATION_PATH, MESSAGES]);

type Held = { path: string; answer: () => void };

/** A server that answers only when told to, and keeps the order it was reached in. */
function holdingServer() {
  const held: Held[] = [];
  const reached: string[] = [];
  /** The priority each request was handed to the browser with, by its path. */
  const priorities = new Map<string, RequestInit["priority"]>();
  globalThis.fetch = Object.assign(
    (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const path = new URL(String(input), "http://openbot.invalid").pathname;
      reached.push(path);
      priorities.set(path, init?.priority);
      return new Promise<Response>((resolve) => {
        held.push({
          path,
          // An empty page, in the shape the lists read: what is in it doesn't matter here.
          answer: () =>
            resolve(
              NativeResponse.json(
                { entries: [], nextCursor: null },
                { status: 200 },
              ),
            ),
        });
      });
    },
    { preconnect: () => undefined },
  );
  return {
    held,
    reached,
    priorities,
    /** Answer what is held now whose path `which` picks, and let the next ones go out. */
    async answer(which: (path: string) => boolean = () => true) {
      for (const request of held.filter((one) => which(one.path))) {
        held.splice(held.indexOf(request), 1);
        request.answer();
      }
      await settle();
    },
  };
}

async function settle() {
  for (let turn = 0; turn < 40; turn += 1) await Promise.resolve();
}

/** A read asked as a screen asks it: through the app's client, once, its failure kept to itself. */
function ask(options: object) {
  void queryClient
    .fetchQuery({ ...(options as FetchQueryOptions), retry: false })
    .catch(() => undefined);
}

/** Reads a Bot's chat asks for as it opens that nobody looks at yet. */
function askWhatCanWait() {
  for (const options of [
    skillListQueryOptions(),
    agentSkillsQueryOptions("bot_open"),
    tasksListQueryOptions(),
    dismissedTaskListQueryOptions(true),
    taskListQueryOptions(),
    approvalSettingsOptions(),
    importListQueryOptions(),
    importReminderQueryOptions(),
    receivedInvitationsQueryOptions(),
    componentListQueryOptions(),
    botAttentionQueryOptions(),
    chiefOfStaffQueryOptions(),
    // The "moved elsewhere" bar's reads, here and in another of the person's organizations.
    movesHereQueryOptions(),
    importListInQueryOptions("org_other"),
    // The dock's read of a conversation a request was raised in, only to rank it.
    rankingConversationQueryOptions("channel_raised_elsewhere"),
  ])
    ask(options);
}

const shows = (path: string) => FIRST_CONTENT.has(path);
const canWait = (path: string) => !FIRST_CONTENT.has(path);

beforeAll(() => GlobalRegistrator.register({ url: "http://openbot.invalid/" }));
afterEach(() => {
  globalThis.fetch = originalFetch;
});
afterAll(() => GlobalRegistrator.unregister());

test("a chat's messages go out at once past reads that can wait, asked before them, and those go once it is answered", async () => {
  const server = holdingServer();
  // What the person may use, asked first as the frame opens: the chat's components wait on it.
  ask(myCapabilitiesQueryOptions());
  askWhatCanWait();
  await settle();
  // Only what the screen shows is out: every read that can wait holds back behind it.
  expect(server.reached).toEqual([CAPABILITIES]);

  // The conversation and its messages, asked after a dozen reads that can wait, go out at once.
  ask(channelQueryOptions(CONVERSATION));
  ask(workHistoryQueryOptions(CONVERSATION));
  await settle();
  expect(server.reached).toEqual([CAPABILITIES, CONVERSATION_PATH, MESSAGES]);

  // Answered, and the rest go, never more at once than the page's places.
  await server.answer(shows);
  expect(server.reached.slice(3).length).toBeGreaterThan(0);
  expect(server.reached.slice(3).every(canWait)).toBe(true);
  for (let round = 0; round < 50 && server.held.length > 0; round += 1) {
    expect(server.held.length).toBeLessThanOrEqual(REQUESTS_AT_ONCE);
    await server.answer();
  }
});

test("asked while reads that can wait fill every place, what a screen shows is the next to go out", async () => {
  const server = holdingServer();
  // Nothing the screen shows is waiting: reads that can wait take every place.
  askWhatCanWait();
  await settle();
  expect(server.held).toHaveLength(REQUESTS_AT_ONCE);
  expect(server.reached.every(canWait)).toBe(true);

  ask(workHistoryQueryOptions(CONVERSATION));
  await settle();
  expect(server.reached).not.toContain(MESSAGES);

  // One place frees: it goes to the messages, not to the next read that can wait.
  const first = server.held[0]?.path;
  await server.answer((path) => path === first);
  expect(server.reached.at(-1)).toBe(MESSAGES);
  // And while the messages are in flight, nothing that can wait goes out.
  expect(server.held.filter((one) => canWait(one.path))).toHaveLength(
    REQUESTS_AT_ONCE - 1,
  );

  for (let round = 0; round < 50 && server.held.length > 0; round += 1)
    await server.answer();
});

/*
 * A CONVERSATION'S MESSAGES GO AHEAD OF THE REST OF WHAT ITS SCREEN SHOWS. FOUND IN A COLD LOAD
 * MEASURED IN CHROMIUM AND WEBKIT (1 Jan 2027): in WebKit the messages read went out about 500 ms after
 * the message box, behind seven reads of the same screen's asked a moment before it, each waiting for
 * one of the page's places in the order it was asked.
 */
test("a conversation's messages are the next to go out, past the screen's other reads asked before them", async () => {
  const server = holdingServer();
  // The screen's own reads, more than the page sends at once: the rest wait, in the order asked.
  const others = ["a", "b", "c", "d", "e", "f", "g"].map(
    (id) => `${ORGANIZATION}/conversations/channel_${id}`,
  );
  for (const id of ["a", "b", "c", "d", "e", "f", "g"])
    ask(channelQueryOptions(`channel_${id}`));
  await settle();
  expect(server.reached).toEqual(others.slice(0, REQUESTS_AT_ONCE));

  // The conversation's messages, asked last.
  void readThreadMessages(THREAD, "bot_open");
  await settle();
  expect(server.reached).not.toContain(THREAD_MESSAGES);

  // One place frees: it goes to the messages, not to the screen's next read asked before them.
  await server.answer((path) => path === others[0]);
  expect(server.reached.at(-1)).toBe(THREAD_MESSAGES);
  // Handed to the browser as the one read to fetch first, as a page's largest image is.
  expect(server.priorities.get(THREAD_MESSAGES)).toBe("high");
  expect(server.priorities.get(others[0] ?? "")).toBeUndefined();

  for (let round = 0; round < 50 && server.held.length > 0; round += 1)
    await server.answer();
});
