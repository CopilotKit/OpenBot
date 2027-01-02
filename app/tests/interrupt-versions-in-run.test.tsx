import { afterAll, afterEach, beforeAll, expect, test } from "bun:test";
import {
  AbstractAgent,
  type BaseEvent,
  CopilotKitCore,
  EventType,
  type RunAgentInput,
} from "@copilotkit/react-core/v2";
import { GlobalRegistrator } from "@happy-dom/global-registrator";
import {
  INTERRUPT_VERSIONS_PROP,
  interruptVersion,
} from "@openbot/shared/interrupt-version";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, cleanup, render, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Observable } from "rxjs";
import { BotApprovalNotice } from "@/components/approvals/bot-approval-notice";
import type { HeldInterrupt } from "@/lib/copilot/bot-raised-interrupts";
import { BROWSER_TEARDOWN_MS } from "./browser-teardown";
import { settleReactWork } from "./settle-react-work";

/**
 * ALLOW ONCE IS THIS VERSION, FOR A CONNECTED BOT'S OWN WAIT.
 *
 * A Bot connected over AG-UI pauses its run with an interrupt, and the next run's `resume` answers it
 * by its id. The id alone doesn't say what was asked: a Bot can raise the same id again asking
 * something else. So the run that answers carries, in its forwarded props under
 * `INTERRUPT_VERSIONS_PROP`, the version of each wait as the card showed it, and the server refuses an
 * answer for any other version (shared/interrupt-version.ts).
 *
 * Real: the card (`BotApprovalNotice`), the SDK's core that starts the run (`copilotkit.runAgent`, as
 * channel-chat.tsx's `answerBotWait` calls it) and the AG-UI agent, with its own check that the run
 * addresses every wait it holds. The agent records the `RunAgentInput` the run was given, which is
 * what goes to the server.
 */

const APPROVED = {
  type: "object",
  properties: { approved: { type: "boolean" } },
  required: ["approved"],
};

const asked = (message: string): HeldInterrupt => ({
  id: "int-send",
  reason: "tool_approval",
  message,
  responseSchema: APPROVED,
});

/** A stock AG-UI agent holding its own wait, recording each run's input. */
class Held extends AbstractAgent {
  inputs: RunAgentInput[] = [];
  constructor(interrupt: HeldInterrupt) {
    super({ agentId: "ledger", threadId: "thread-1" });
    this.pendingInterrupts = [interrupt] as typeof this.pendingInterrupts;
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    this.inputs.push(input);
    return new Observable<BaseEvent>((subscriber) => {
      subscriber.next({
        type: EventType.RUN_STARTED,
        threadId: input.threadId,
        runId: input.runId,
      } as BaseEvent);
      subscriber.next({
        type: EventType.RUN_FINISHED,
        threadId: input.threadId,
        runId: input.runId,
      } as BaseEvent);
      subscriber.complete();
    });
  }
}

beforeAll(() => {
  GlobalRegistrator.register({ url: "http://localhost/" });
});
afterEach(() => {
  cleanup();
});
afterAll(async () => {
  await settleReactWork();
  await GlobalRegistrator.unregister();
}, BROWSER_TEARDOWN_MS);

function drawCard(agent: Held) {
  const copilotkit = new CopilotKitCore({});
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <BotApprovalNotice
        agent={agent as never}
        botName="Ledger"
        conversationId="conv-1"
        ready
        run={(input) => copilotkit.runAgent({ agent, ...input })}
      />
    </QueryClientProvider>,
  );
}

test("Allow sends the version of the wait the card showed beside its answer, in the run's input", async () => {
  const shown = asked("May I send the invoice to Acme?");
  const agent = new Held(shown);
  const view = drawCard(agent);
  await userEvent
    .setup({ document })
    .click(view.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(agent.inputs.length).toBe(1));
  const input = agent.inputs[0] as RunAgentInput;
  expect(input.resume).toEqual([
    {
      interruptId: "int-send",
      status: "resolved",
      payload: { approved: true },
    },
  ]);
  expect(
    (input.forwardedProps as Record<string, unknown>)[INTERRUPT_VERSIONS_PROP],
  ).toEqual({ "int-send": interruptVersion(shown) });
});

test("the same id asking something else is drawn again before anything is sent, then answered at its own version", async () => {
  const agent = new Held(asked("May I send the invoice to Acme?"));
  const view = drawCard(agent);
  view.getByText("May I send the invoice to Acme?");

  // The Bot asks again under the same id, with other words; the card hasn't drawn it yet.
  const now = asked("May I send the invoice and the contract to Acme?");
  agent.pendingInterrupts = [now] as typeof agent.pendingInterrupts;
  const user = userEvent.setup({ document });
  await user.click(view.getByRole("button", { name: "Allow" }));
  await act(() => settleReactWork());
  // Nothing went: the Allow was given to what the card showed, which the Bot no longer asks.
  expect(agent.inputs).toEqual([]);
  view.getByText("May I send the invoice and the contract to Acme?");

  await user.click(view.getByRole("button", { name: "Allow" }));
  await waitFor(() => expect(agent.inputs.length).toBe(1));
  const input = agent.inputs[0] as RunAgentInput;
  const versions = (input.forwardedProps as Record<string, unknown>)[
    INTERRUPT_VERSIONS_PROP
  ];
  expect(versions).toEqual({ "int-send": interruptVersion(now) });
  expect(interruptVersion(now)).not.toBe(
    interruptVersion(asked("May I send the invoice to Acme?")),
  );
});
