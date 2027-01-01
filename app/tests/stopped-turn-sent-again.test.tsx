import {
  afterAll,
  afterEach,
  beforeAll,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import type { Message } from "@ag-ui/core";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ComposerDraft } from "@/components/channels/composer/draft";
import { getCheckPersonalAiConnectionMockHandler } from "@/lib/api/generated/models/models.msw";
import { askAgain } from "@/lib/channels/ask-again";
import type { RefusedTurn } from "@/lib/channels/queries";
import { setCurrentOrganization } from "@/lib/organizations/current";
import { queryClient } from "@/query-client";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { mockModuleForThisFile } from "./module-mock";
import { settleReactWork } from "./settle-react-work";
import { vendoredMarkFor } from "./vendored-marks";

/**
 * ONCE A STOPPED AI WORKS AGAIN, ONE PRESS GOES ON WITH THE TASK, ONCE.
 *
 * The card said "Send your message again to carry on.", with nothing to press. A message refused
 * before it ran had to be typed again, and for a turn that had already done something it was the
 * wrong advice: sent again, the task repeats what it did. Coming back from fixing a key on another
 * page, the conversation offered nothing at all.
 *
 * The real conversation view, transcript, composer and card. `onSubmit` stands in for the channel.
 */

// It reads a directory tree, which grows with the repository (scripts/test-timeouts.ts).
setDefaultTimeout(15_000);

await mockModuleForThisFile("@/lib/marks", () => ({
  markFor: vendoredMarkFor,
}));
const { StoppedConnectionNotice } = await import(
  "@/components/channels/stopped-connection-notice"
);
const { ConversationView } = await import(
  "@/components/channels/conversation-view"
);

const ORG = "/api/v2/organizations/default";
const DETAIL =
  "OpenAI says this account is out of credit or over its spending limit. Add credit or raise the limit, then check again.";
const TASK = "Email Friday's plan to the team.";
const CARRY_ON = "Please carry on where you stopped.";

const server = setupServer(
  http.all("*", () => new HttpResponse(null, { status: 404 })),
);
let stopped = true;

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://openbot.invalid/" });
  server.listen({ onUnhandledRequest: "error" });
  setCurrentOrganization("default");
});
afterEach(() => {
  cleanup();
  queryClient.clear();
  server.resetHandlers();
  stopped = true;
});
afterAll(async () => {
  server.close();
  await settleReactWork();
  setCurrentOrganization(undefined);
  GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function serve(channel: string) {
  const problem = { code: "out-of-credit", detail: DETAIL };
  const listed = {
    id: "openai",
    provider: "openai",
    owner: "personal",
    login: "api-key",
    source: "openai",
    isDefault: true,
    default: "gpt-6.2-sol",
    models: [{ id: "gpt-6.2-sol", label: "GPT-6.2 Sol", vendor: "openai" }],
    listed: true,
  };
  server.use(
    http.get(`*${ORG}/model-catalogue`, () =>
      HttpResponse.json({
        provider: "openai",
        source: "openai",
        exposure: "all",
        default: listed.default,
        models: listed.models,
        choosable: true,
        connections: [
          { ...listed, ready: !stopped, problem: stopped ? problem : null },
        ],
      }),
    ),
    http.get(`*${ORG}/people/me/model-choices/${channel}`, () =>
      HttpResponse.json({
        model: null,
        effort: null,
        connection: null,
        stopped: stopped ? { connection: "openai", problem } : null,
      }),
    ),
    getCheckPersonalAiConnectionMockHandler(() => {
      stopped = false;
      return {
        id: "openai",
        provider: "openai",
        login: "api-key",
        model: null,
        endpointHost: null,
        isDefault: true,
        ready: true,
        problem: null,
        connectedAt: "2026-12-09T09:00:00.000Z",
      };
    }),
  );
}

const asked: Message = { id: "m-1", role: "user", content: TASK };
/** The turn emailed one person before the account ran out. */
const didWork: Message[] = [
  asked,
  {
    id: "a-1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: "call-1",
        type: "function",
        function: { name: "send_email", arguments: "{}" },
      },
    ],
  },
  { id: "t-1", role: "tool", toolCallId: "call-1", content: "Sent." },
];
const record: RefusedTurn = {
  id: "refused-1",
  botId: "bot",
  threadId: "thread",
  afterMessageId: null,
  message: { id: "m-1", text: TASK },
  initiator: "person",
  code: "AI_CONNECTION_STOPPED",
  detail: DETAIL,
  model: null,
  createdAt: "2026-12-28T09:00:00.000Z",
};

function conversation(
  channel: string,
  {
    messages,
    ended = false,
    refusedTurns = [],
    onlyWhenSaid = false,
  }: {
    messages: Message[];
    ended?: boolean;
    refusedTurns?: RefusedTurn[];
    onlyWhenSaid?: boolean;
  },
) {
  serve(channel);
  const sent: string[] = [];
  const refusals = ended ? new Map() : new Map([["m-1", DETAIL]]);
  const draw = () =>
    render(
      <QueryClientProvider client={queryClient}>
        <ConversationView
          channelId={channel}
          messages={messages}
          onSubmit={(draft: ComposerDraft) => {
            sent.push(draft.text);
            return new Promise<void>(() => {});
          }}
          refusals={refusals}
          {...(ended ? { stopped: { message: DETAIL } } : {})}
          stoppedNotice={
            <StoppedConnectionNotice
              again={askAgain({
                messages,
                refusals,
                refusedTurns,
                ended,
                carryOn: CARRY_ON,
                kept: (id) => messages.find((message) => message.id === id),
              })}
              channelId={channel}
              onlyWhenSaid={onlyWhenSaid}
              said={[DETAIL]}
            />
          }
        />
      </QueryClientProvider>,
    );
  return { sent, draw };
}

/** Two presses in one go, as an impatient double click is, before anything is drawn again. */
const pressTwice = (button: HTMLElement) =>
  act(async () => {
    button.click();
    button.click();
  });

test("a message refused before it ran: Send again sends those words, once", async () => {
  const { sent, draw } = conversation("c-refused", { messages: [asked] });
  const view = draw();
  (await view.findByRole("button", { name: "Check again" })).click();
  const again = await view.findByRole("button", { name: "Send again" });
  await pressTwice(again);
  await waitFor(() => expect(sent).toEqual([TASK]));
  // On its way: not offered a second time.
  await waitFor(() =>
    expect(view.queryByRole("button", { name: "Send again" })).toBeNull(),
  );
  expect(sent).toEqual([TASK]);
});

test.each([
  ["a built-in Bot", false],
  ["a Bot connected over AG-UI", true],
])(
  "a turn of %s that had already done something: Continue, never the task again",
  async (_, onlyWhenSaid) => {
    const { sent, draw } = conversation(`c-worked-${onlyWhenSaid}`, {
      messages: didWork,
      ended: true,
      onlyWhenSaid,
    });
    const view = draw();
    (await view.findByRole("button", { name: "Check again" })).click();
    const carryOn = await view.findByRole("button", { name: "Continue" });
    expect(view.queryByRole("button", { name: "Send again" })).toBeNull();
    await pressTwice(carryOn);
    await waitFor(() => expect(sent).toEqual([CARRY_ON]));
  },
);

test("the key fixed on another page: back in the conversation, the same press is there", async () => {
  const { sent, draw } = conversation("c-elsewhere", {
    messages: didWork,
    ended: true,
  });
  const before = draw();
  await before.findByRole("button", { name: "Check again" });
  before.unmount();
  stopped = false;
  queryClient.clear();
  const view = draw();
  await pressTwice(await view.findByRole("button", { name: "Continue" }));
  await waitFor(() => expect(sent).toEqual([CARRY_ON]));
});

test("back in the conversation, the server's record of the refused turn offers Send again", async () => {
  stopped = false;
  const { sent, draw } = conversation("c-reloaded", {
    messages: [asked],
    refusedTurns: [record],
  });
  const view = draw();
  await pressTwice(await view.findByRole("button", { name: "Send again" }));
  await waitFor(() => expect(sent).toEqual([TASK]));
});

test("what is never sent for the person", () => {
  const refusals = new Map([["m-1", DETAIL]]);
  const base = {
    refusals,
    refusedTurns: [],
    ended: false,
    carryOn: CARRY_ON,
    kept: () => asked,
  };
  // Failed before it did anything: its words are already back in the message box.
  expect(
    askAgain({ ...base, messages: [asked], refusals: new Map(), ended: true }),
  ).toBeUndefined();
  // A later turn got past the refusal.
  expect(askAgain({ ...base, messages: didWork })).toBeUndefined();
  // A routine's turn.
  expect(
    askAgain({
      ...base,
      messages: [asked],
      refusedTurns: [{ ...record, initiator: "routine" }],
    }),
  ).toBeUndefined();
  // Known only from the server's record, which says nothing of files it may have had.
  expect(
    askAgain({ ...base, messages: [asked], kept: () => undefined }),
  ).toBeUndefined();
});
