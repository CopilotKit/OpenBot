import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import type { Message } from "@ag-ui/core";
import { CopilotKitProvider } from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import { QueryClientProvider } from "@tanstack/react-query";
import { MotionGlobalConfig } from "motion/react";
import {
  act,
  cleanup,
  fireEvent,
  render,
  waitFor,
  within,
} from "@testing-library/react";
import { PendingApprovals } from "@/components/approvals/inline-approval";
import { ChatTranscript } from "@/components/channels/chat-transcript";
import { approvalQueueOptions } from "@/lib/approvals";
import { queryClient } from "@/query-client";
import { approvalInboxResponse, approvalWriteResponse } from "./approvals-api";
import { settleReactWork } from "./settle-react-work";

/**
 * A request the server asks about again is answered again: the card offers its choices once more.
 *
 * The server puts an "Allow once" back in front of the person when it could not carry it out as it
 * was approved (the answer ran out before it was used, or what it changes moved since), and the
 * caption says why. FOUND IN THE SETTINGS MCP V4 END-TO-END RUN (12 Dec 2026): the card that came back
 * still said "Allowed once", from the answer given on it before, with nothing to press. The Bot never
 * replied and "1 thing needs you" stayed until the page was reloaded.
 */

const originalFetch = globalThis.fetch;
const CALL = "call-rename";
let inbox: unknown[] = [];

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
  // A card folds away as it is answered; done at once here, so what is left is what the person sees.
  MotionGlobalConfig.skipAnimations = true;
  globalThis.fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const wrote = approvalWriteResponse(input, init, { requests: inbox });
      if (wrote) {
        // Answered: the inbox has it approved from now on, as the server's does.
        const answer = (await wrote.clone().json()) as { id?: string };
        inbox = inbox.map((one) =>
          (one as { id?: string }).id === answer.id ? answer : one,
        );
        return wrote;
      }
      const read = approvalInboxResponse(input, {
        enabled: true,
        requests: inbox,
      });
      if (read) return read;
      return Response.json({ error: "not served" }, { status: 404 });
    },
    { preconnect: originalFetch.preconnect },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  inbox = [];
});

afterAll(async () => {
  MotionGlobalConfig.skipAnimations = false;
  await settleReactWork();
  globalThis.fetch = originalFetch;
  GlobalRegistrator.unregister();
});

/** A turn that called a tool OpenBot asks about, with no answer yet. */
const asked: Message[] = [
  { id: "u1", role: "user", content: "Send Sam the Friday plan." },
  {
    id: "a1",
    role: "assistant",
    content: "",
    toolCalls: [
      {
        id: CALL,
        type: "function",
        function: {
          name: "mcp__arcade-Slack__SendMessage",
          arguments: JSON.stringify({ channel: "sam", text: "Friday plan" }),
        },
      },
    ],
  },
];

const action = {
  botId: "personal-assistant",
  toolRef: "arcade-Slack/SendMessage",
  effect: "write",
  scope: "arcade-Slack",
  threadId: "thread-1",
  toolCallId: CALL,
  args: { channel: "sam", text: "Friday plan" },
  target: {},
};

const waiting = {
  id: "approval-1",
  action: {
    ...action,
    policy: { behaviour: "ask", source: "default", reason: "Asks first." },
  },
};

/** The same request, back in front of the person, saying why. */
const askedAgain = {
  id: "approval-1",
  action: {
    ...action,
    policy: {
      behaviour: "ask",
      source: "default",
      reason:
        "Your approval ran out before the Bot used it, so nothing was done. Approve it again to go ahead.",
    },
  },
};

function transcript(messages: Message[]) {
  return (
    <QueryClientProvider client={queryClient}>
      <CopilotKitProvider>
        <ChatTranscript busy={false} messages={messages} restoring={false} />
      </CopilotKitProvider>
    </QueryClientProvider>
  );
}

const card = (view: ReturnType<typeof render>) =>
  view.findByRole("region", { name: "Waiting for your approval" });

/*
 * Both places a card is drawn: in the step's own place in the transcript, and beside a group of steps
 * folded into one line (`PendingApprovals`, as "Looked for a tool" folds them), where the card stays
 * the same component from the answer to the asking again. The second is where it was found.
 */
const surfaces = [
  ["in the step's own place", () => transcript(asked)],
  [
    "beside a folded group of steps",
    () => (
      <QueryClientProvider client={queryClient}>
        <PendingApprovals toolCallIds={[CALL]} />
      </QueryClientProvider>
    ),
  ],
] as const;

test.each(surfaces)(
  "a request asked again after the person allowed it offers its choices again, %s",
  async (_where, draw) => {
    inbox = [waiting];
    const view = render(draw());
    await within(await card(view)).findByRole("button", { name: /Allow once/ });

    // The person allows it once; the server takes the answer.
    fireEvent.click(
      within(await card(view)).getByRole("button", { name: /Allow once/ }),
    );
    // The inbox has it answered, as the server's answer said.
    await waitFor(() =>
      expect(
        queryClient
          .getQueryData(approvalQueueOptions().queryKey)
          ?.requests.find((one) => one.id === "approval-1")?.status,
      ).toBe("approved"),
    );
    await settleReactWork();
    // The answer is said where the choices were.
    expect(view.getAllByText("Allowed once").length).toBeGreaterThan(0);

    // The server could not carry it out as approved, and asks again.
    inbox = [askedAgain];
    await act(() =>
      queryClient.invalidateQueries({
        queryKey: approvalQueueOptions().queryKey,
      }),
    );

    await waitFor(() =>
      expect(
        queryClient
          .getQueryData(approvalQueueOptions().queryKey)
          ?.requests.find((one) => one.id === "approval-1")?.status,
      ).toBe("pending"),
    );
    await settleReactWork();
    // The choices are there to press again, not the earlier answer.
    await waitFor(() => {
      const cards = view.getAllByRole("region", {
        name: "Waiting for your approval",
      });
      // One card for the one request, wherever the transcript draws it, and none stuck on the old answer.
      expect(cards.length).toBeGreaterThan(0);
      for (const again of cards) {
        expect(
          within(again).getByRole("radio", { name: /Allow once/ }),
        ).toBeTruthy();
        expect(within(again).getByRole("radio", { name: /Deny/ })).toBeTruthy();
        /*
         * Not the answer given before it was asked again. The card's header carries its state; the rows
         * that fold away are left in place here (happy-dom never finishes a fold), where a browser
         * removes them, so the header is what's read.
         */
        const header = again.querySelector("figcaption");
        if (!header) throw new Error("no card header");
        expect(within(header).queryByText("Allowed once")).toBeNull();
      }
    });
    await settleReactWork();
  },
);
