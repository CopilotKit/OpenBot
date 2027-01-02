import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  QueryClientProvider,
  useMutation,
  useQuery,
} from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { useMainChatView } from "@/components/main-chat/use-main-chat-view";
import { authKeys } from "@/lib/auth/queries";
import { channelQueryOptions } from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import {
  currentOrganizationId,
  setCurrentOrganization,
} from "@/lib/organizations/current";
import { stopTaskMutationOptions } from "@/lib/tasks/mutations";
import { taskListQueryOptions } from "@/lib/tasks/queries";
import { queryClient } from "@/query-client";
import { conversationPath, problem, TASKS_PATH, taskPath } from "./conversations-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A JOB'S THREAD OPENED WHILE ITS STOP IS ON ITS WAY NEVER SAYS ITS BOT IS DRIVING.
 *
 * SEEN ON STAGING (1.5, both a built-in Bot and a stock AG-UI one): the person pressed Stop on a job's
 * row in the chat that handed it out and opened its thread at once. For a second or more the thread
 * said "{Bot} is driving" with Take over in place of the message box, and only then read Stopped. The
 * server reads the job stopped from the moment the Stop lands (tasks/stop.ts writes when first), but
 * it answers the Stop only once the job's run has ended; until then this tab held the job as it last
 * read it, at work, and the thread drew its Bot driving from that. A Stop the person pressed is their
 * word that the job is over here at once, as TanStack Query's optimistic updates write a change the
 * moment it is asked for and put it back if the server refuses it.
 *
 * Everything below `fetch` is real: the Stop's own mutation, the job's reads, the thread's view.
 */
const NativeResponse = globalThis.Response;
const LEDGER = { id: "ledger", name: "Ledger", seed: "ledger", finish: null };
const MAIN = "main-ledger";
const THREAD = "job-venue";
const TASK = "task-venue";
const STOPPED_AT = "2027-01-02T10:00:00.000Z";

/** The job as the server reads it now: stopped from the moment the Stop lands. */
let stopped = false;
/** The Stop's answer, held until the job's run has ended (`endRun`). */
let endRun: (() => void) | null = null;
let stopAsked = 0;
let refuseStop = false;
let originalFetch: typeof fetch;

const task = () => ({
  id: TASK,
  title: "Find a venue in Lisbon",
  status: stopped ? "failed" : "working",
  jobState: stopped ? "stopped" : "at_work",
  stoppedAt: stopped ? STOPPED_AT : null,
  stopReason: null,
  botId: LEDGER.id,
  conversationId: THREAD,
  originConversationId: MAIN,
  updatedAt: stopped ? STOPPED_AT : "2027-01-02T09:59:00.000Z",
});

const conversation = () => ({
  id: THREAD,
  name: "Find a venue in Lisbon",
  botIds: [LEDGER.id],
  threadId: `thread-${THREAD}`,
  active: true,
  lastMessageAt: null,
  driver: "bot",
  originConversationId: MAIN,
  tookOver: false,
  run: 0,
});

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  setCurrentOrganization("org-1");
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
      if (url.pathname === TASKS_PATH && method === "GET")
        return NativeResponse.json({ tasks: [task()], nextCursor: null });
      if (url.pathname === taskPath(TASK) && method === "GET")
        return NativeResponse.json({ task: task() });
      if (url.pathname === taskPath(TASK, "/stop") && method === "POST") {
        stopAsked += 1;
        if (refuseStop)
          return problem(409, "This task has already finished.", "CONFLICT");
        // Written first, answered once the run has ended (tasks/stop.ts).
        stopped = true;
        await new Promise<void>((resolve) => {
          endRun = resolve;
        });
        return NativeResponse.json({ task: task() });
      }
      if (url.pathname === conversationPath(THREAD) && method === "GET")
        return NativeResponse.json({ conversation: conversation() });
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(async () => {
  endRun?.();
  endRun = null;
  stopped = false;
  stopAsked = 0;
  refuseStop = false;
  cleanup();
  window.localStorage.clear();
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

/** Signed in, the redesign on, and a server that offers main chats. */
function offerMainChats() {
  queryClient.setQueryData(authKeys.currentUser(), { id: "person-1" });
  queryClient.setQueryData(
    deploymentKeys.redesign(currentOrganizationId()),
    true,
  );
  queryClient.setQueryData(deploymentKeys.capabilities(), {
    generativeUi: true,
    selfHostBanner: false,
    localEvaluation: true,
    edition: "team",
    mainConversations: true,
  } satisfies DeploymentCapabilities);
}

/** The job's thread as far as who drives it: the bar in place of the box, or the box itself. */
function Thread() {
  const channel = useQuery(channelQueryOptions(THREAD)).data;
  const view = useMainChatView({
    channel: channel ?? {
      id: THREAD,
      name: "",
      agentIds: [],
      threadId: "",
      active: true,
      lastMessageAt: null,
    },
    agent: { subscribe: () => ({ unsubscribe: () => undefined }) },
    messages: [],
    bots: new Map([[LEDGER.id, LEDGER]]),
  });
  if (!channel) return null;
  return (
    <div>
      {view.inPlaceOfComposer ?? (
        <textarea aria-label="Message" disabled={false} />
      )}
    </div>
  );
}

/** The chat that handed the job out: its row, with Stop, and the thread opened from it. */
function Chat() {
  const tasks = useQuery(taskListQueryOptions()).data;
  const stop = useMutation(stopTaskMutationOptions(queryClient));
  const [opened, setOpened] = useState(false);
  const job = tasks?.find((one) => one.id === TASK);
  return (
    <div>
      {job ? (
        <button type="button" onClick={() => stop.mutate(job.id)}>
          Stop {job.title}
        </button>
      ) : null}
      <button type="button" onClick={() => setOpened(true)}>
        Open {THREAD}
      </button>
      {stop.error ? <p role="alert">{stop.error.message}</p> : null}
      {opened ? <Thread /> : null}
    </div>
  );
}

function open() {
  offerMainChats();
  return render(
    <QueryClientProvider client={queryClient}>
      <Chat />
    </QueryClientProvider>,
  );
}

/** Whether the thread draws its Bot driving (Take over in place of the box), and the box's state. */
function reads(view: ReturnType<typeof open>) {
  const box = view.queryByRole("textbox", { name: "Message" });
  return {
    driving: view.queryByRole("button", { name: "Take over" }) !== null,
    box: box === null ? "none" : box.hasAttribute("disabled") ? "disabled" : "enabled",
  };
}

test("a job's thread opened 0.1 s after its Stop never says its Bot is driving, while the Stop is on its way and after", async () => {
  const view = open();
  const user = userEvent.setup({ document });
  const stop = await view.findByRole("button", {
    name: "Stop Find a venue in Lisbon",
  });
  await user.click(stop);
  await waitFor(() => expect(stopAsked).toBe(1));
  await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  await user.click(view.getByRole("button", { name: `Open ${THREAD}` }));
  await view.findByRole("textbox", { name: "Message" }).catch(() => undefined);

  // Read every 100 ms while the Stop is on its way, as staging's looks were: never driving.
  const seen: ReturnType<typeof reads>[] = [];
  for (let at = 0; at < 10; at += 1) {
    seen.push(reads(view));
    await act(() => new Promise((resolve) => setTimeout(resolve, 100)));
  }
  expect(seen.filter((one) => one.driving || one.box !== "enabled")).toEqual([]);

  // The run ends and the Stop is answered: still the person's box.
  await act(async () => endRun?.());
  await waitFor(() => expect(reads(view)).toEqual({ driving: false, box: "enabled" }));
});

test("a Stop the server refuses puts the job back as it was: its Bot drives again", async () => {
  refuseStop = true;
  const view = open();
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", { name: "Stop Find a venue in Lisbon" }),
  );
  await user.click(view.getByRole("button", { name: `Open ${THREAD}` }));
  await view.findByRole("alert");
  await waitFor(() => expect(reads(view)).toEqual({ driving: true, box: "none" }));
});
