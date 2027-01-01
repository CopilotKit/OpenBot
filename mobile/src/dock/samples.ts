/**
 * Requests as listRequests sends them, for the gallery's dock (app/gallery.tsx): an approval to post in Slack, two
 * questions from one piece of work, and a run paused at its limit. The design's own examples (the handoff's phone
 * captures).
 */
import type { BotRequest } from "../api/generated/model";

const base = {
  state: "open",
  botId: "gallery-bot",
  askingBotId: "gallery-bot",
  askedFor: "me",
  canAnswer: true,
  answeredIn: "dock",
  updatedAt: "2026-12-31T09:20:00Z",
  expiresAt: null,
  interruptId: null,
  toolCallId: null,
  responseSchema: null,
  later: null,
  receipt: null,
  message: null,
} as const;

const job = (title: string) => ({
  taskId: null,
  runId: null,
  title,
  state: "waiting",
  canStop: false,
});

export const SAMPLE_APPROVAL = {
  ...base,
  id: "gallery-approval",
  version: 1,
  kind: "approval",
  conversationId: "gallery-launch",
  subject: "Post to #marketing",
  message:
    "Direct traffic had the strongest activation rate at 46%. Referrals followed at 42% and paid search at 31%.",
  raisedAt: "2026-12-31T09:14:40Z",
  source: { kind: "approval", id: "gallery-approval" },
  job: job("Slack · Work account"),
  allowedDecisions: [
    "allow_once",
    "allow_conversation",
    "allow_always",
    "deny",
  ],
  approval: {
    id: "gallery-approval",
    action: {
      botId: "gallery-bot",
      toolRef: "composio/SLACK_SEND_MESSAGE",
      effect: "write",
      scope: "conversation",
      threadId: "gallery-launch",
      account: "Work account",
      args: { channel: "#marketing" },
      // Why it asks, as the design's capture says it under the message.
      policy: { reason: "This posts to a shared channel." },
    },
  },
} as unknown as BotRequest;

export const SAMPLE_QUESTIONS = [
  {
    ...base,
    id: "gallery-renewals",
    version: 1,
    kind: "question",
    conversationId: "gallery-pipeline",
    subject: "Include renewals?",
    message: "Should I include renewals in the pipeline comparison?",
    options: ["Yes, include them", "No, new business only"],
    raisedAt: "2026-12-31T09:12:04Z",
    source: { kind: "question", id: "gallery-renewals" },
    job: job("Pipeline impact"),
  },
  {
    ...base,
    id: "gallery-region",
    version: 1,
    kind: "question",
    conversationId: "gallery-pipeline",
    subject: "Which regions?",
    message: "Which regions should the comparison cover?",
    options: ["All regions", "EMEA only"],
    raisedAt: "2026-12-31T09:10:00Z",
    source: { kind: "question", id: "gallery-region" },
    job: job("Pipeline impact"),
  },
] as unknown as BotRequest[];

export const SAMPLE_PAUSED = {
  ...base,
  id: "gallery-paused",
  version: 1,
  kind: "run_limit",
  conversationId: "gallery-research",
  subject: "Keep going?",
  message:
    "It took 40 steps on the competitor review and is still finding new sources.",
  raisedAt: "2026-12-31T09:02:11Z",
  source: { kind: "paused_run", id: "gallery-paused" },
  job: { ...job("Competitor review"), canStop: true, state: "waiting" },
  allowedChoices: ["keep_going", "stop"],
  pausedRun: {
    id: "0123456789abcdef0123456789abcdef",
    reason: "step_limit",
    verdict: "progressing",
    steps: 40,
    host: "server",
    summary: "Read 18 sources, 6 still to check.",
  },
} as unknown as BotRequest;
