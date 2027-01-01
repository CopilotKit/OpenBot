import { useCopilotKit, useFrontendTool } from "@copilotkit/react-core/v2";
import {
  type ComponentType,
  useCallback,
  useLayoutEffect,
  useRef,
  useState,
} from "react";
import type { ToolCallContext } from "@/lib/copilot/active-bot";
import { NOTHING_WAITING_LINE } from "@/lib/copilot/unanswered";

/**
 * The calls that wait on the person, and how each is answered: one mechanism for every card that
 * holds a run open (a Bot's approval, choice and form, a paused run, a Bot or a skill a Bot wrote).
 *
 * ONE WAITING CALL PER TOOL CALL, NOT ONE PER TOOL. The SDK's `useHumanInTheLoop` keeps a single
 * answer slot, which is enough while only the conversation on screen is offered a decision. Every run
 * of a Bot holding it is offered one now (`bot-offer.ts`), on screen or not, so two can wait at once: a
 * second call took the slot, the first never heard back, and the answer given on one card went to
 * whichever call had asked last, which could be another conversation's. Each call waits under its own
 * id, and each card answers its own.
 *
 * AN ANSWER WITH NOWHERE TO GO IS SAID, NOT SWALLOWED. Answering a call nothing waits on used to do
 * nothing at all, so its card stayed on "Sending…" for good. It fails now ({@link NothingWaiting}), and
 * the card says so.
 */

type FrontendTool = Parameters<typeof useFrontendTool>[0];

/** An answer to a call that no longer waits for one. Its message is what the card says. */
export class NothingWaiting extends Error {
  constructor() {
    super(NOTHING_WAITING_LINE);
    this.name = "NothingWaiting";
  }
}

/** Answers one waiting call. Fails with {@link NothingWaiting} when that call isn't waiting. */
export type RespondToCall = (
  result: unknown,
  toolCallId?: string,
) => Promise<void>;

/** The calls of one tool that wait on the person: `wait` is its handler's, `respond` its cards'. */
export function usePersonWaits(): {
  wait: (context?: ToolCallContext) => Promise<unknown>;
  respond: RespondToCall;
} {
  // By tool call id: how to answer each, and how to stop listening for its run being stopped.
  const waitingRef = useRef(
    new Map<string, { resolve: (result: unknown) => void; stop: () => void }>(),
  );

  const respond = useCallback<RespondToCall>(
    async (result, toolCallId = "") => {
      const waiting = waitingRef.current.get(toolCallId);
      if (!waiting) throw new NothingWaiting();
      waitingRef.current.delete(toolCallId);
      waiting.stop();
      waiting.resolve(result);
    },
    [],
  );

  const wait = useCallback(
    (context: ToolCallContext = {}) =>
      new Promise<unknown>((resolve, reject) => {
        const signal = context.signal;
        if (signal?.aborted) {
          reject(new Error("Human-in-the-loop interaction aborted"));
          return;
        }
        const id = context.toolCall?.id ?? "";
        const onAbort = () => {
          if (waitingRef.current.get(id)?.resolve === resolve)
            waitingRef.current.delete(id);
          reject(new Error("Human-in-the-loop interaction aborted"));
        };
        signal?.addEventListener("abort", onAbort, { once: true });
        waitingRef.current.set(id, {
          resolve,
          stop: () => signal?.removeEventListener("abort", onAbort),
        });
      }),
    [],
  );

  return { wait, respond };
}

/**
 * The removal the SDK's `useHumanInTheLoop` does on unmount: without it a card's renderer stayed
 * registered after its tool went away, drawing from a store nobody updated any more.
 */
export function useForgetRenderOnUnmount(
  name: string,
  core: { removeHookRenderToolCall(name: string, agentId?: string): void },
) {
  useLayoutEffect(
    () => () => core.removeHookRenderToolCall(name),
    [core, name],
  );
}

/** `useFrontendTool`, and its renderer removed again on unmount, as `useHumanInTheLoop` does. */
export function useHumanInTheLoopTool(tool: FrontendTool) {
  const { copilotkit } = useCopilotKit();
  useFrontendTool(tool);
  useForgetRenderOnUnmount(tool.name, copilotkit);
}

/** What a card of {@link usePersonTool} is drawn with. */
type PersonCardProps = {
  respond?: (result: unknown) => Promise<void>;
};

/** The card of one waiting tool, given `respond` for its own call while that call waits. */
function makePersonCard<Props extends PersonCardProps>(
  Card: ComponentType<Props>,
  respond: RespondToCall,
) {
  return function PersonCard(props: Record<string, unknown>) {
    const toolCallId =
      typeof props.toolCallId === "string" ? props.toolCallId : "";
    const answer = useCallback(
      (result: unknown) => respond(result, toolCallId),
      [toolCallId],
    );
    return (
      <Card
        {...(props as Props)}
        respond={props.status === "executing" ? answer : undefined}
      />
    );
  };
}

/**
 * A tool that is only its card: the run waits until the person answers on it. The card is given
 * `respond` while its call waits, and answers that call and no other.
 */
export function usePersonTool<Props extends PersonCardProps>({
  render: Card,
  ...tool
}: Pick<FrontendTool, "name" | "description" | "parameters"> & {
  /** Kept from the first render: the SDK rebuilds a card whenever its render changes identity. */
  render: ComponentType<Props>;
}) {
  const { wait, respond } = usePersonWaits();
  const [render] = useState(() => makePersonCard(Card, respond));
  useHumanInTheLoopTool({
    ...tool,
    type: "human-in-the-loop",
    handler: (_args: unknown, context?: ToolCallContext) => wait(context),
    render,
  } as FrontendTool);
}
