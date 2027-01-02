/**
 * Failed runs' events, in order, and whether each run may have started on the work (`run-work.ts`).
 * The apps' tests and OpenBot's server's read this one list, so the two sides answer alike.
 *
 * The first three are a LangGraph Bot's runs as they came, trimmed to what the rule reads: the
 * person's own message, a routine and a connector event, each refused on its first model call.
 */
export type RunWorkCase = {
  readonly name: string;
  /** What the run said between its RUN_STARTED and its RUN_ERROR. */
  readonly events: readonly Record<string, unknown>[];
  /** What its RUN_ERROR said of the failure. */
  readonly metadata: {
    readonly refusalKind?: string;
    readonly failureReason?: string;
  };
  readonly mayHaveStarted: boolean;
};

const raw = (event: string, name: string) => ({
  type: "RAW",
  event: { event, name },
});
const GRAPH = raw("on_chain_start", "LangGraph");
const STEP = { type: "STEP_STARTED", stepName: "answer" };
const NODE = raw("on_chain_start", "answer");
const CALL = raw("on_chat_model_start", "SignedChatOpenAI");
const STEP_DONE = { type: "STEP_FINISHED", stepName: "answer" };
const SECOND_STEP = { type: "STEP_STARTED", stepName: "reply" };
const TOOL_CALL = {
  type: "TOOL_CALL_START",
  toolCallId: "call-1",
  toolCallName: "send_email",
};

/** A LangGraph Bot's run up to its first model call, as its AG-UI integration tells it. */
export const FIRST_MODEL_CALL: RunWorkCase["events"] = [
  GRAPH,
  STEP,
  NODE,
  CALL,
];

/** Where OpenBot says a turn nobody typed came from. */
const origin = (turn: string) => ({
  type: "ACTIVITY_SNAPSHOT",
  activityType: "openbot-turn-origin",
  messageId: `turn-origin:${turn}`,
  content: { kind: "routine", instruction: "Summarise this week's notes." },
  replace: true,
});
const reconnecting = {
  type: "CUSTOM",
  name: "openbot.reconnecting",
  value: { attempt: 1 },
};

const MALFORMED = { refusalKind: "malformed_request" };
const RATE_LIMIT = {
  refusalKind: "rate_limit",
  failureReason: "provider_rate_limited",
};

const nothingDone: readonly Omit<RunWorkCase, "mayHaveStarted">[] = [
  {
    name: "the person's message, refused on its first model call",
    events: FIRST_MODEL_CALL,
    metadata: MALFORMED,
  },
  {
    name: "a routine's run, refused on its first model call",
    events: [origin("routine-run-1"), ...FIRST_MODEL_CALL],
    metadata: MALFORMED,
  },
  {
    name: "a connector event's run, refused on its first model call",
    events: [origin("event-run-1"), ...FIRST_MODEL_CALL],
    metadata: MALFORMED,
  },
  {
    name: "the first model call, tried again by OpenBot, then refused",
    events: [...FIRST_MODEL_CALL, reconnecting],
    metadata: RATE_LIMIT,
  },
  {
    name: "a Bot that sends no RAW events, refused before any event",
    events: [],
    metadata: RATE_LIMIT,
  },
  {
    name: "a Bot that reports its own error before any event",
    events: [],
    metadata: { failureReason: "connected_bot_error" },
  },
];

/** Each did something, or may have, before its provider refused it. */
const workedFirst: readonly Pick<RunWorkCase, "name" | "events">[] = [
  {
    name: "text",
    events: [
      ...FIRST_MODEL_CALL,
      { type: "TEXT_MESSAGE_START", messageId: "m-1", role: "assistant" },
    ],
  },
  { name: "a tool call", events: [...FIRST_MODEL_CALL, TOOL_CALL] },
  { name: "a tool call, with no RAW events", events: [TOOL_CALL] },
  { name: "a finished step", events: [STEP, STEP_DONE] },
  {
    name: "a finished step, then a second step's model call",
    events: [...FIRST_MODEL_CALL, STEP_DONE, SECOND_STEP, CALL],
  },
  {
    name: "a second step opened in the first",
    events: [STEP, SECOND_STEP, CALL],
  },
  {
    name: "a step with nothing showing what happened inside it",
    events: [STEP],
  },
  {
    name: "a step showing only that it began",
    events: [GRAPH, STEP, NODE],
  },
  {
    name: "two model calls, the second refused",
    events: [...FIRST_MODEL_CALL, CALL],
  },
  {
    name: "a model call that ended, then a second",
    events: [
      ...FIRST_MODEL_CALL,
      raw("on_chat_model_end", "SignedChatOpenAI"),
      CALL,
    ],
  },
  {
    name: "a model call that had begun to answer",
    events: [
      ...FIRST_MODEL_CALL,
      raw("on_chat_model_stream", "SignedChatOpenAI"),
    ],
  },
  {
    name: "a tool the framework ran before the first model call",
    events: [GRAPH, STEP, NODE, raw("on_tool_start", "send_email"), CALL],
  },
  {
    name: "another chain begun after the model call",
    events: [...FIRST_MODEL_CALL, raw("on_chain_start", "tools")],
  },
  {
    name: "a RAW event of another framework's",
    events: [{ type: "RAW", event: { type: "agent.updated" } }],
  },
  {
    name: "reasoning",
    events: [
      ...FIRST_MODEL_CALL,
      { type: "REASONING_START", messageId: "r-1" },
    ],
  },
  {
    name: "state",
    events: [
      ...FIRST_MODEL_CALL,
      { type: "STATE_SNAPSHOT", snapshot: { sent: true } },
    ],
  },
  {
    name: "state, with no RAW events",
    events: [{ type: "STATE_DELTA", delta: [] }],
  },
  {
    name: "an event of the Bot's own",
    events: [{ type: "CUSTOM", name: "crm.updated", value: {} }],
  },
  {
    name: "an activity of the Bot's own",
    events: [
      {
        type: "ACTIVITY_SNAPSHOT",
        activityType: "a2ui",
        messageId: "a-1",
        content: {},
      },
    ],
  },
  {
    name: "an event of OpenBot's own that is not on the list",
    events: [{ type: "CUSTOM", name: "openbot.tool-call", value: {} }],
  },
  {
    name: "an activity of OpenBot's own that is not on the list",
    events: [
      {
        type: "ACTIVITY_SNAPSHOT",
        activityType: "openbot-approval",
        messageId: "a-2",
        content: {},
      },
    ],
  },
  { name: "an event nobody named", events: [{ type: "SOMETHING_NEW" }] },
  {
    name: "a subagent's event",
    events: [{ type: "RUN_STARTED", subagentRunId: "sub-1" }],
  },
];

/** Failures that leave it open whether the first model call was refused. */
const cantTell: readonly Omit<RunWorkCase, "mayHaveStarted">[] = [
  {
    name: "the first model call, and a failure that names nothing",
    events: FIRST_MODEL_CALL,
    metadata: {},
  },
  {
    name: "the first model call, and the Bot's own error",
    events: FIRST_MODEL_CALL,
    metadata: { failureReason: "connected_bot_error" },
  },
  {
    name: "the first model call, and a reason that can't tell",
    events: FIRST_MODEL_CALL,
    metadata: {
      refusalKind: "other",
      failureReason: "provider_timeout_or_network",
    },
  },
  {
    name: "the first model call, and a kind nobody named",
    events: FIRST_MODEL_CALL,
    metadata: { refusalKind: "something_new" },
  },
  {
    name: "a connection dropped before any event",
    events: [],
    metadata: { refusalKind: "connection_dropped" },
  },
];

/** Every kind of refusal, with nothing but the first model call before it, or nothing at all. */
const KINDS: Readonly<Record<string, boolean>> = {
  key: false,
  billing: false,
  usage_credits: false,
  usage_limit: false,
  rate_limit: false,
  model: false,
  model_unavailable: false,
  too_many_tools: false,
  too_long: false,
  message_too_long: false,
  window_too_small: false,
  too_large: false,
  provider_down: false,
  provider_refuses_runs: false,
  provider_error: false,
  malformed_request: false,
  declined: false,
  other: false,
  unreachable: true,
  connection_dropped: true,
  no_response: true,
  model_silent: true,
  no_end: true,
  bot_unreachable: true,
  context_thrashing: true,
  answer_too_large: true,
  run_pass_expired: true,
  outdated_client: true,
  unknown: true,
};

export const RUN_WORK_CASES: readonly RunWorkCase[] = [
  ...nothingDone.map((run) => ({ ...run, mayHaveStarted: false })),
  ...workedFirst.map(({ name, events }) => ({
    name: `${name}, then refused`,
    events,
    metadata: RATE_LIMIT,
    mayHaveStarted: true,
  })),
  ...cantTell.map((run) => ({ ...run, mayHaveStarted: true })),
  ...Object.entries(KINDS).flatMap(([refusalKind, mayHaveStarted]) => [
    {
      name: `the first model call, ended by ${refusalKind}`,
      events: FIRST_MODEL_CALL,
      metadata: { refusalKind },
      mayHaveStarted,
    },
    {
      name: `no event of the run's, ended by ${refusalKind}`,
      events: [],
      metadata: { refusalKind },
      mayHaveStarted,
    },
  ]),
];
