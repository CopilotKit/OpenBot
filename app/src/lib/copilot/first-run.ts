import {
  type Message,
  PROTOCOL_VERSION,
  type RunAgentInput,
} from "@ag-ui/core";
import {
  buildGenerativeUIEnvelope,
  envelopeOptionsFor,
} from "@copilotkit/core/generative-ui";
import type { CopilotKitCore } from "@copilotkit/react-core/v2";
import type { useGenerativeUIRuntime } from "@copilotkit/react-core/v2/generative-ui/native";
import { CANVAS_DESCRIPTION } from "@openbot/shared/native-ui-guidance";
import type { QueryClient } from "@tanstack/react-query";
import { CANVAS_TARGET } from "@/components/channels/drawn-answers";
import { withNativeUiGuidance } from "@/lib/copilot/a2ui-guidance";
import { channelAgentId } from "@/lib/copilot/active-bot";
import { factsFor, offerFor } from "@/lib/copilot/bot-offer";
import { keptByThePage } from "@/lib/page-memory";
import { personalMemory } from "@/lib/personal-memory";

/**
 * A NEW CONVERSATION'S FIRST RUN GOES WITH THE REQUEST THAT MAKES IT.
 *
 * WHY. A first message from Home made the conversation, waited for the answer, opened the
 * conversation's screen, built the run there and only then posted it: a round trip and a page's
 * work between the conversation existing and the Bot being asked anything. The leaders start the
 * answer with the request that creates the chat: ChatGPT and Grok send the first message in the
 * create request and stream the answer back on it, and the AI SDK's chat template creates the chat
 * and streams the model in one POST. So where the server says `firstRunInCreate`, the run is built
 * here, before the conversation exists, sent with createConversation, and started by the server in
 * that request, through the chat runtime exactly as the screen's own run request would go.
 *
 * THE SCREEN STILL RUNS ITS FIRST TURN, AS EVER. Nothing about the turn moves off the screen: it
 * sends its first message as it always has (`deliver`), with the turn's watch, notices and tools.
 * Only the run's request is answered here, once, with what the server answered the run sent with
 * the conversation (`takeFirstRunAnswer`, in `run-parts.ts`), so the SDK joins the run already
 * going: the realtime join replays the run from its start, and the browser runs its tools as for any
 * run it started. A refusal reads exactly as the screen's own run refused would.
 *
 * THE SAME RUN THE SCREEN WOULD HAVE SENT. Built from what the SDK builds a run from (the page's
 * tools, context and properties, the generative UI envelope of a new thread, the canvas the screen
 * offers), narrowed to its Bot's offer as every run is (`offerItsOwnTools`), and sent in the form
 * the server takes (`firstRunBody`). The screen's run is compared with it as it would have left, and
 * a difference is said in the console (`[first-run] drift`): an end-to-end test fails on it.
 */

/** The generative UI runtime of the provider, absent where generative UI is off. */
type UIRuntime = ReturnType<typeof useGenerativeUIRuntime>;

/** The local id the run is built for: any conversation's agent is offered the same. */
const NOT_YET = channelAgentId("first-run");

/** A first run, as the SDK hands it to the request: the run before the form it is sent in. */
export type FirstRun = Omit<RunAgentInput, "threadId"> & { threadId: string };

/**
 * The first run of a new conversation with `botId`, carrying `message`: the run the conversation's
 * screen would send for it, but its thread, which the server sets.
 */
export async function buildFirstRun({
  copilotkit,
  ui,
  queries,
  botId,
  message,
}: {
  copilotkit: Pick<
    CopilotKitCore,
    "getPropertiesForAgent" | "getContextForAgent"
  >;
  ui: UIRuntime;
  queries: QueryClient;
  botId: string;
  message: Message;
}): Promise<FirstRun> {
  /*
   * The tools as the SDK lists them for a run (`buildFrontendTools`, which its types keep private,
   * as `kept-agents.ts` reaches its delegate). Should the SDK rename it, no run goes with the
   * conversation and the screen sends its own, as before; first-run-in-create-browser.test.tsx fails.
   */
  const listTools = (
    copilotkit as unknown as {
      buildFrontendTools?: (agentId?: string) => RunAgentInput["tools"];
    }
  ).buildFrontendTools;
  if (typeof listTools !== "function")
    throw new Error("The SDK no longer lists a run's tools.");
  const properties = copilotkit.getPropertiesForAgent(NOT_YET);
  const envelope = ui ? newThreadEnvelope(ui) : undefined;
  const run: FirstRun = {
    threadId: "",
    runId: crypto.randomUUID(),
    // As every run of the runtime's agent says it (AG-UI's `prepareRunAgentInput`).
    protocolVersion: PROTOCOL_VERSION,
    state: {},
    messages: [message],
    tools: listTools.call(copilotkit, NOT_YET),
    context: copilotkit.getContextForAgent(NOT_YET),
    forwardedProps: {
      ...properties,
      ...(envelope
        ? {
            copilotkit: {
              ...(record(properties.copilotkit) ?? {}),
              ui: envelope,
            },
          }
        : {}),
      __copilotkitRequestId: crypto.randomUUID(),
    },
  };
  // Its Bot's offer, as `offerItsOwnTools` narrows every run of a conversation's agent.
  const bot = await factsFor(queries, botId);
  return withNativeUiGuidance({ ...run, tools: offerFor(run.tools, bot) });
}

/**
 * The generative UI envelope a new conversation's run carries: the screen's targets (the canvas
 * beside the conversation) and no surfaces yet, as the provider builds it for each run.
 */
function newThreadEnvelope(ui: NonNullable<UIRuntime>): unknown {
  const off = ui.manager.registerTarget(CANVAS_TARGET, {
    description: CANVAS_DESCRIPTION,
  });
  try {
    return buildGenerativeUIEnvelope(ui, undefined, envelopeOptionsFor({}));
  } finally {
    off();
  }
}

function record(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

/** What the server answered the run sent with a conversation, held for its screen's first run. */
type HeldAnswer = {
  status: number;
  body: unknown;
  /** The run as it was built, to compare the screen's with. */
  sent: FirstRun;
  /** The hashes of the parts it carried, held by the server once it answered 200. */
  carried: readonly string[];
};

/**
 * By thread, the answer waiting for that conversation's first run. The person's own
 * (`personalMemory`): it holds the run built for them, taken only by their own screen.
 */
const answers = personalMemory<HeldAnswer>("openbot:first-run-answer:");

/** Hold the server's answer to a conversation's first run for the run its screen sends. */
export function holdFirstRunAnswer(threadId: string, answer: HeldAnswer): void {
  answers.set(threadId, answer);
}

/** Every difference found between a first run sent with its conversation and the screen's. */
const drifts: string[][] = [];

/**
 * The answer to `run` when it is a conversation's first run, already started with the conversation:
 * taken once, and compared with the run that started.
 */
export function takeFirstRunAnswer(
  run: Record<string, unknown>,
): HeldAnswer | undefined {
  if (typeof run.threadId !== "string") return undefined;
  const held = answers.get(run.threadId);
  if (!held) return undefined;
  answers.delete(run.threadId);
  const differs = driftBetween(held.sent, run);
  if (differs.length > 0) {
    drifts.push(differs);
    console.warn("[first-run] drift", differs.join(", "));
  }
  return held;
}

/** What a run says apart from what each run has of its own: its thread, its id, its request. */
function comparable(run: unknown): Record<string, unknown> {
  const {
    threadId: _thread,
    runId: _run,
    ...rest
  } = JSON.parse(JSON.stringify(run)) as Record<string, unknown>;
  const props = record(rest.forwardedProps);
  if (props) {
    const { __copilotkitRequestId: _request, ...others } = props;
    rest.forwardedProps = others;
  }
  return rest;
}

/** The parts of the two runs that differ, by name. Empty when they are the same run. */
export function driftBetween(sent: unknown, screen: unknown): string[] {
  const a = comparable(sent);
  const b = comparable(screen);
  const names = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort();
  return names.filter((name) => stable(a[name]) !== stable(b[name]));
}

/** JSON with every object's keys in order, so the same value reads the same. */
function stable(value: unknown): string {
  return JSON.stringify(value, (_key, inner: unknown) => {
    const object = record(inner);
    if (!object) return inner;
    return Object.fromEntries(
      Object.keys(object)
        .sort()
        .map((key) => [key, object[key]]),
    );
  });
}

/** For tests: the differences found so far on this page. */
export function firstRunDrifts(): readonly string[][] {
  return drifts;
}

keptByThePage(() => {
  drifts.length = 0;
});
