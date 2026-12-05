import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setSystemTime,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import {
  CopilotChatConfigurationProvider,
  CopilotKitProvider,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { subagentThreadId } from "@openbot/shared/subagent";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import type { ReactElement } from "react";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import {
  type OpenSubtask,
  OpenSubtaskContext,
} from "@/components/channels/open-subtask";
import { SubtaskView } from "@/components/channels/subtask-view";
import { forgetOpenedLines } from "@/components/channels/tool-line";
import { SUBAGENT_POLL_MS } from "@/lib/subagents/queries";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";
import { answered, handedBack, type RecordedSubtask } from "./subagent.fixture";

/**
 * A subtask opened in a view of its own, read as a conversation: what the Bot asked it, its steps on
 * the same grouped line the conversation draws while it works, and its answer once it is done. Drawn
 * by the real transcript, from a call, a result and a subagent thread recorded off a real run (see
 * the fixture), beside the conversation that started it, as the subtask's page draws it over that
 * conversation. The subagent's thread is read through the same route a conversation's history is,
 * answered here the way the server answered it.
 */

const originalFetch = globalThis.fetch;
/** The subagent threads the history route serves, by id. */
const served = new Map<string, unknown[]>();

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  globalThis.fetch = Object.assign(
    async (input: RequestInfo | URL) => {
      const path = new URL(String(input), "http://localhost/").pathname;
      const id = /^\/api\/copilotkit\/threads\/([^/]+)\/messages$/.exec(
        path,
      )?.[1];
      const messages = id ? served.get(decodeURIComponent(id)) : undefined;
      return messages
        ? Response.json({ messages })
        : Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  forgetOpenedLines();
  queryClient.clear();
  served.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

const BOT = "General Assistant";

/** The person's ask, the Bot's calls, and their results once they have them. */
function turn(
  subtasks: readonly RecordedSubtask[],
  settled: boolean,
): Message[] {
  return [
    {
      id: "ask",
      role: "user",
      content: "Which account needs attention first?",
    },
    {
      id: "call-message",
      role: "assistant",
      content: "",
      toolCalls: subtasks.map((subtask) => ({
        id: subtask.call.id,
        type: "function" as const,
        function: { name: subtask.call.name, arguments: subtask.call.args },
      })),
    },
    ...(settled
      ? subtasks.map((subtask) => ({
          id: `result-${subtask.call.id}`,
          role: "tool" as const,
          toolCallId: subtask.call.id,
          content: subtask.result,
        }))
      : []),
  ];
}

function wrap(parentThreadId: string, children: ReactElement) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <CopilotChatConfigurationProvider
          agentId="general-assistant"
          threadId={parentThreadId}
        >
          {children}
        </CopilotChatConfigurationProvider>
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

/** The conversation, and the subtask's view beside it, as its page draws it over the conversation. */
function conversationAndView(
  subtask: RecordedSubtask,
  { settled, busy }: { settled: boolean; busy: boolean },
) {
  return wrap(
    subtask.parentThreadId,
    <>
      <ChatTranscript
        busy={busy}
        messages={turn([subtask], settled)}
        restoring={false}
        threadId={subtask.parentThreadId}
      />
      <SubtaskView
        botName={BOT}
        channelId="conversation"
        parentThreadId={subtask.parentThreadId}
        toolCallId={subtask.call.id}
      />
    </>,
  );
}

function theView(container: HTMLElement) {
  const view = container.querySelector<HTMLElement>(
    '[data-slot="subtask-view"]',
  );
  if (!view) throw new Error("No subtask view");
  return view;
}

/**
 * The subagent's thread read again. In the browser it comes every few seconds on its own; under this
 * test's DOM the query library keeps no timers, so it is asked for here, as its timer would, once a
 * poll's interval has gone by.
 */
async function nextPoll() {
  setSystemTime(new Date(Date.now() + SUBAGENT_POLL_MS));
  await queryClient.refetchQueries({ queryKey: ["subagents"] });
  setSystemTime();
}

test("a subtask's view reads it as a conversation: what the Bot asked it, its steps on the turn's line as it works, its answer once done", async () => {
  const thread = await subagentThreadId(
    answered.parentThreadId,
    answered.call.id,
  );
  // It has asked for its first two steps, and neither has answered yet.
  served.set(thread, answered.subagent.slice(0, 2));
  const page = render(
    conversationAndView(answered, { settled: false, busy: true }),
  );

  // What it was asked: the task the Bot wrote, sent from the Bot, not the server's framing of it.
  const view = () => within(theView(page.container));
  expect(await view().findByText(`Sent from ${BOT}`)).toBeTruthy();
  expect(view().getByText(/^For customer account Birch Labs/)).toBeTruthy();
  expect(view().queryByText(/You are a subagent/)).toBeNull();

  // While it works, its steps are on the turn's one line, running, as a conversation's are.
  await waitFor(() =>
    expect(
      theView(page.container).querySelector(
        '[data-slot="worked-for"][data-running]',
      ),
    ).not.toBeNull(),
  );
  expect(
    theView(page.container)
      .querySelector('[role="log"]')
      ?.getAttribute("aria-busy"),
  ).toBe("true");

  // It finishes: its steps answer, it writes its answer, and the conversation's call has its result.
  served.set(thread, answered.subagent);
  await nextPoll();
  page.rerender(conversationAndView(answered, { settled: true, busy: false }));

  // Its answer stands under the turn's line, which says what it did, and nothing is working.
  expect(await view().findByText("Marco Diaz", { exact: false })).toBeTruthy();
  await waitFor(() =>
    expect(
      theView(page.container).querySelector(
        '[data-slot="worked-for"]:not([data-running])',
      ),
    ).not.toBeNull(),
  );
  expect(
    theView(page.container)
      .querySelector('[role="log"]')
      ?.getAttribute("aria-busy"),
  ).toBe("false");
  // The task stays where it started, sent from the Bot.
  expect(view().getByText(`Sent from ${BOT}`)).toBeTruthy();
}, 30_000);

test("a subtask that stopped before a step needing approval says so in its view, and asks nothing", async () => {
  served.set(
    await subagentThreadId(handedBack.parentThreadId, handedBack.call.id),
    handedBack.subagent,
  );
  const page = render(
    conversationAndView(handedBack, { settled: true, busy: false }),
  );
  const notice = within(
    await within(theView(page.container)).findByRole("region", {
      name: "Handed back",
    }),
  );
  expect(notice.getByText("List open tickets on accounts")).toBeTruthy();
  expect(
    within(theView(page.container)).queryByRole("button", { name: /Approve/ }),
  ).toBeNull();
});

test("a subtask's thread that can't be read still shows what it was asked and its answer, from the call", async () => {
  // Nothing served for its thread: the read fails, and the call's result still holds the answer.
  const page = render(
    conversationAndView(answered, { settled: true, busy: false }),
  );
  const view = within(await waitFor(() => theView(page.container)));
  expect(await view.findByText(`Sent from ${BOT}`)).toBeTruthy();
  expect(await view.findByText("Marco Diaz", { exact: false })).toBeTruthy();
});

/** Four subtasks the Bot started together, the first three of them listed and the rest behind See all. */
const four: RecordedSubtask[] = [
  "Birch Labs",
  "Acme Robotics",
  "Northwind",
  "Globex",
].map((account, index) => ({
  ...answered,
  call: {
    ...answered.call,
    id: `call-${index}`,
    args: JSON.stringify({ task: `Summarise ${account}'s open tickets.` }),
  },
}));

test("where its view can open, a subtask's row is a link to it, and so is each row in See all, which makes way", async () => {
  const opened: string[] = [];
  const opens: OpenSubtask = {
    hrefOf: (toolCallId) => `/channel/conversation/subtask/${toolCallId}`,
    open: (toolCallId) => opened.push(toolCallId),
  };
  const page = render(
    wrap(
      answered.parentThreadId,
      <OpenSubtaskContext.Provider value={opens}>
        <ChatTranscript
          busy
          messages={turn(four, false)}
          restoring={false}
          threadId={answered.parentThreadId}
        />
      </OpenSubtaskContext.Provider>,
    ),
  );

  // A row is a link to the subtask's own address, and opens nothing in place.
  const subtasks = await page.findByRole("list", { name: "Subtasks" });
  const first = within(subtasks).getByRole("link", {
    name: /Summarise Birch Labs's open tickets/,
  });
  expect(first.getAttribute("href")).toBe(
    "/channel/conversation/subtask/call-0",
  );
  expect(subtasks.querySelector("details")).toBeNull();
  fireEvent.click(first);
  expect(opened).toEqual(["call-0"]);

  // A press that asks for a new tab is the browser's, as on any link.
  fireEvent.click(first, { metaKey: true });
  expect(opened).toEqual(["call-0"]);

  // See all lists every one, each a link; the one opened from there puts the list away.
  fireEvent.click(page.getByRole("button", { name: /See all/ }));
  const all = await page.findByRole("dialog");
  fireEvent.click(
    within(all).getByRole("link", { name: /Summarise Globex's open tickets/ }),
  );
  expect(opened).toEqual(["call-0", "call-3"]);
  await waitFor(() => expect(page.queryByRole("dialog")).toBeNull());
});
