import { conversationPath, problem } from "./conversations-api";

import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider, useQuery } from "@tanstack/react-query";
import { cleanup, render, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { MessageOptions } from "@/components/channels/composer/message-options";
import {
  type MainChatViewInput,
  useMainChatView,
} from "@/components/main-chat/use-main-chat-view";
import { type AgentChannel, channelQueryOptions } from "@/lib/channels/queries";
import {
  type DeploymentCapabilities,
  deploymentKeys,
} from "@/lib/deployment/queries";
import { currentOrganizationId } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { settleReactWork } from "./settle-react-work";

/**
 * WHO DRIVES A SUBTHREAD, AND HANDING IT OVER, AS A PERSON DOES IT.
 *
 * A subthread a Bot started for its work is the Bot's: in place of the message box, "{Bot} is
 * driving" and Take over. Taking over names the run this tab last read, so when another tab or
 * person moved first the server refuses it, the refusal is said, and the subthread is read again to
 * show who drives it now. A subthread the person took over has Hand back in the message box's +
 * menu: its dialog says why it can't go ahead while a message waits, and otherwise hands it back with
 * what the Bot should do next.
 *
 * Everything below `fetch` is real: the hooks, the generated client, the query cache. The server here
 * keeps the subthread's driver and run, and refuses a change named against an older run, as the API
 * says it does.
 */
const NativeResponse = globalThis.Response;
const SUBTHREAD = "sub-pricing";
const LEDGER = { id: "ledger", name: "Ledger", seed: "ledger", finish: null };

type Driven = { driver: string; tookOver: boolean; run: number };
let server: Driven;
let asked: { path: string; body: unknown }[] = [];
let originalFetch: typeof fetch;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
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
      if (url.pathname === conversationPath(SUBTHREAD) && method === "GET")
        return NativeResponse.json({
          conversation: {
            id: SUBTHREAD,
            name: "Pricing page draft",
            botIds: [LEDGER.id],
            threadId: "thread-pricing",
            active: true,
            lastMessageAt: null,
            originConversationId: "main-ledger",
            ...server,
          },
        });
      if (url.pathname === conversationPath(SUBTHREAD, "/messages"))
        return NativeResponse.json({ messages: [], nextCursor: null });
      const change = (to: string, tookOver: boolean) => {
        const body = JSON.parse(String(init?.body ?? "{}")) as {
          expectedRun: number;
        };
        asked.push({ path: url.pathname, body });
        if (body.expectedRun !== server.run)
          return problem(
            409,
            "Someone else changed who drives this subthread.",
            "DRIVER_CHANGED",
          );
        server = { driver: to, tookOver, run: server.run + 1 };
        return NativeResponse.json({ conversationId: SUBTHREAD, ...server });
      };
      if (url.pathname === conversationPath(SUBTHREAD, "/take-over"))
        return change("person", true);
      if (url.pathname === conversationPath(SUBTHREAD, "/hand-back"))
        return change("bot", false);
      return problem(404, "Not here.");
    },
    { preconnect: () => undefined },
  ) as typeof fetch;
});

afterEach(() => {
  cleanup();
  asked = [];
  queryClient.clear();
});

afterAll(async () => {
  await settleReactWork();
  globalThis.fetch = originalFetch;
  await GlobalRegistrator.unregister();
});

/** The redesign on, and a server that offers main chats, as getDeployment says them. */
function offerMainChats() {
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

const NO_EVENTS: MainChatViewInput["agent"] = {
  subscribe: () => ({ unsubscribe: () => undefined }),
};
const BOTS = new Map([[LEDGER.id, LEDGER]]);

/** What the conversation screen draws from the view: the stack, then the bar or the box with its +. */
function Screen({
  channel,
  queued,
}: {
  channel: AgentChannel;
  queued: number;
}) {
  const view = useMainChatView({
    channel,
    agent: NO_EVENTS,
    messages: [],
    bots: BOTS,
    queued,
  });
  return (
    <div>
      {view.aboveComposer}
      {view.inPlaceOfComposer ?? (
        <fieldset aria-label="Message box">
          <MessageOptions
            attachments
            disabled={false}
            iconClassName="size-4"
            onAttach={() => undefined}
            rows={view.composerMenuRows ?? []}
          />
        </fieldset>
      )}
    </div>
  );
}

function Subthread({ queued = 0 }: { queued?: number }) {
  const channel = useQuery(channelQueryOptions(SUBTHREAD)).data;
  return channel ? <Screen channel={channel} queued={queued} /> : null;
}

function draw(queued = 0) {
  offerMainChats();
  const view = render(
    <QueryClientProvider client={queryClient}>
      <Subthread queued={queued} />
    </QueryClientProvider>,
  );
  return Object.assign(view, {
    queue: (count: number) =>
      view.rerender(
        <QueryClientProvider client={queryClient}>
          <Subthread queued={count} />
        </QueryClientProvider>,
      ),
  });
}

test("a subthread its Bot drives shows who is driving in place of the box; Take over gives the person the box", async () => {
  server = { driver: "bot", tookOver: false, run: 3 };
  const view = draw();
  const takeOver = await view.findByRole("button", { name: "Take over" });
  expect(view.getByText("Ledger")).toBeTruthy();
  expect(view.queryByRole("group", { name: "Message box" })).toBeNull();

  await userEvent.setup({ document }).click(takeOver);
  await view.findByRole("group", { name: "Message box" });
  expect(view.queryByRole("button", { name: "Take over" })).toBeNull();
  // Named against the run this tab read.
  expect(asked).toEqual([
    {
      path: conversationPath(SUBTHREAD, "/take-over"),
      body: { expectedRun: 3 },
    },
  ]);
  expect(view.getByRole("status").textContent).toBe(
    "You took over Pricing page draft. You can send a message.",
  );
});

test("a take over another tab beat is refused in the server's words, and the subthread is read again", async () => {
  server = { driver: "bot", tookOver: false, run: 3 };
  const view = draw();
  const takeOver = await view.findByRole("button", { name: "Take over" });
  // Another tab took it over and handed it back since this tab read it.
  server = { driver: "bot", tookOver: false, run: 5 };
  await userEvent.setup({ document }).click(takeOver);
  expect((await view.findByRole("alert")).textContent).toBe(
    "Someone else changed who drives this subthread.",
  );
  // Read again: the next press names the run the server has now, and wins.
  await waitFor(() =>
    expect(
      queryClient.getQueryData<AgentChannel>(
        channelQueryOptions(SUBTHREAD).queryKey,
      )?.run,
    ).toBe(5),
  );
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Take over" }));
  await view.findByRole("group", { name: "Message box" });
  expect(asked.map((one) => one.body)).toEqual([
    { expectedRun: 3 },
    { expectedRun: 5 },
  ]);
});

test("Hand back waits while a message is queued, then hands the subthread back with what to do next", async () => {
  server = { driver: "person", tookOver: true, run: 4 };
  const view = draw(1);
  const user = userEvent.setup({ document });
  await user.click(
    await view.findByRole("button", { name: "Message options" }),
  );
  await user.click(
    await view.findByRole("menuitem", { name: /Hand back to Ledger/ }),
  );
  const dialog = await view.findByRole("dialog", {
    // The name sits in its own <bdi>, so the words may be spaced apart.
    name: /^Hand back to\s*Ledger\s*\?$/,
  });
  expect(within(dialog).getByRole("alert")).toBeTruthy();
  expect(
    within(dialog)
      .getByRole("button", { name: "Hand back" })
      .hasAttribute("disabled"),
  ).toBe(true);
  expect(asked).toEqual([]);

  // The queued message goes; now it can.
  view.queue(0);
  await waitFor(() =>
    expect(
      within(dialog)
        .getByRole("button", { name: "Hand back" })
        .hasAttribute("disabled"),
    ).toBe(false),
  );
  await user.type(
    within(dialog).getByRole("textbox", { name: "Instructions (optional)" }),
    "  Send the draft.  ",
  );
  await user.click(within(dialog).getByRole("button", { name: "Hand back" }));
  await view.findByRole("button", { name: "Take over" });
  expect(asked).toEqual([
    {
      path: conversationPath(SUBTHREAD, "/hand-back"),
      body: { expectedRun: 4, note: "Send the draft." },
    },
  ]);
  expect(view.getByRole("status").textContent).toBe(
    "Ledger is driving this subthread.",
  );
});
