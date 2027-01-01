import {
  type AGUIEvent,
  AGUIMock,
  type AGUIRunAgentInput,
  extractAGUILastUserMessage,
} from "@copilotkit/aimock";
import { ARTIFACTS_HOST } from "./artifacts-api";
import {
  ASKED,
  BUDGET_ID,
  BUDGET_TITLE,
  DRAWN_SAID,
  MADE_SAID,
} from "./stand-in-agent-words";

/**
 * A STOCK AG-UI AGENT THAT KNOWS NOTHING ABOUT OPENBOT, for the whole-app tests (flows-errors-browser).
 *
 * aimock's AG-UI mock (`AGUIMock`, @copilotkit/aimock): a real HTTP server on this machine that takes
 * a POST of the AG-UI run input and answers with a stream of AG-UI events, as any agent connected to
 * OpenBot over plain AG-UI does. OpenBot's server reaches it the way it reaches any connected Bot:
 * the whole-app stand-in (nav-errors.fixture.tsx) sends a run for the Bot to the address the Bot was
 * made with, and the test's browser carries that request to this server.
 *
 * What it says:
 * - asked for the trip budget, it draws the budget into the canvas (the surface's `target: "canvas"`,
 *   as a stock agent that writes its own activities sets it), then says a line;
 * - asked to make something an artifact ("Make this an artifact"'s ask), it answers with its
 *   `artifact_create` call and the call's result, then says a line;
 * - anything else (OpenBot's connection test among it), one short word.
 */

/** The native catalog OpenBot draws a Bot's interfaces from (`OPENBOT_UI`, lib/copilot/a2ui.ts). */
const CATALOG = "openbot/ui@1";
const SURFACE = "trip-budget";

/** The budget, whole in its createSurface, as a stock agent writes it. */
const BUDGET_COMPONENTS = [
  {
    id: "root",
    component: "Column",
    children: ["title", "transport", "lodging", "food"],
  },
  { id: "title", component: "Title", text: BUDGET_TITLE, size: "xl" },
  { id: "transport", component: "Text", text: "Transport: $100" },
  { id: "lodging", component: "Text", text: "Lodging: $250" },
  { id: "food", component: "Text", text: "Food: $80" },
];

const said = (messageId: string, text: string): AGUIEvent[] => [
  { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
  { type: "TEXT_MESSAGE_CONTENT", messageId, delta: text },
  { type: "TEXT_MESSAGE_END", messageId },
];

/** The run's own events, between its start and its finish, for the input it answers. */
function run(input: AGUIRunAgentInput, body: AGUIEvent[]): AGUIEvent[] {
  const ids = { threadId: input.threadId, runId: input.runId };
  return [
    { type: "RUN_STARTED", ...ids },
    ...body,
    { type: "RUN_FINISHED", ...ids },
  ];
}

/** The budget drawn in the canvas: streaming as it is drawn, then ready, then a line under it. */
function drawsBudget(input: AGUIRunAgentInput): AGUIEvent[] {
  const messageId = `genui:${SURFACE}`;
  return run(input, [
    {
      type: "ACTIVITY_SNAPSHOT",
      messageId,
      activityType: "generative-ui-surface",
      replace: true,
      content: {
        surfaceId: SURFACE,
        target: "canvas",
        catalogId: CATALOG,
        operations: [
          {
            version: "1.0",
            createSurface: {
              surfaceId: SURFACE,
              catalogId: CATALOG,
              components: BUDGET_COMPONENTS,
            },
          },
        ],
        status: "streaming",
        rejected: [],
      },
    },
    {
      type: "ACTIVITY_DELTA",
      messageId,
      activityType: "generative-ui-surface",
      patch: [{ op: "replace", path: "/status", value: "ready" }],
    },
    ...said(`said-${input.runId}`, DRAWN_SAID),
  ]);
}

/** `artifact_create` for the budget, its result, and a line. */
function makesArtifact(input: AGUIRunAgentInput): AGUIEvent[] {
  const call = `create-${input.runId}`;
  const args = JSON.stringify({
    kind: "document",
    title: BUDGET_TITLE,
    content: { markdown: `# ${BUDGET_TITLE}` },
  });
  const result = JSON.stringify({
    ok: true,
    artifact: {
      id: BUDGET_ID,
      title: BUDGET_TITLE,
      kind: "document",
      version: 1,
      url: `${ARTIFACTS_HOST}/${BUDGET_ID}`,
      visibility: "private",
    },
  });
  return run(input, [
    {
      type: "TOOL_CALL_START",
      toolCallId: call,
      toolCallName: "artifact_create",
      parentMessageId: `making-${input.runId}`,
    },
    { type: "TOOL_CALL_ARGS", toolCallId: call, delta: args },
    { type: "TOOL_CALL_END", toolCallId: call },
    {
      type: "TOOL_CALL_RESULT",
      messageId: `result-${call}`,
      toolCallId: call,
      content: result,
      role: "tool",
    },
    ...said(`said-${input.runId}`, MADE_SAID),
  ]);
}

/**
 * Answer runs whose input `matches` with `build(input)`. aimock's own builders (`onMessage`) stamp
 * each run with the input's ids; for events of our own, the fixture's list is filled for the run it
 * answers, as the match is made, so every event carries the run's own thread and run ids.
 */
function answer(
  agent: AGUIMock,
  matches: (input: AGUIRunAgentInput) => boolean,
  build: (input: AGUIRunAgentInput) => AGUIEvent[],
) {
  const events: AGUIEvent[] = [];
  agent.onPredicate((input) => {
    if (!matches(input)) return false;
    events.splice(0, events.length, ...build(input));
    return true;
  }, events);
}

/** The agent, started on a port of its own; `stop()` when done. */
export async function startStandInAgent(): Promise<AGUIMock> {
  const agent = new AGUIMock();
  const last = (input: AGUIRunAgentInput) => extractAGUILastUserMessage(input);
  answer(agent, (input) => last(input) === ASKED, drawsBudget);
  answer(agent, (input) => last(input).endsWith("an artifact."), makesArtifact);
  answer(
    agent,
    () => true,
    (input) => run(input, said(`said-${input.runId}`, "Ready.")),
  );
  await agent.start();
  return agent;
}
