/**
 * What an OpenBot on a trial licence shares with CopilotKit, and what is never sent, as Admin,
 * Managed updates says it. The one place the app says it, in the words of docs/managed-upgrades.md
 * ("On a trial licence") and the install guide. Change them together, and only with what is sent.
 */
export type Shared = {
  title: string;
  description: string;
  /** Sent on a trial, and on a paid license only once upgrades are set up. */
  countsOrHealth?: true;
};

export const SHARED_ON_A_TRIAL: readonly Shared[] = [
  {
    title: "Connection",
    description:
      "The license key itself, which names your organization and a contact email, and this install's host name and address.",
  },
  {
    title: "Check-in every minute",
    description:
      "OpenBot and chart versions, which parts are running and healthy, and upgrade state.",
  },
  {
    title: "Health metrics every minute",
    countsOrHealth: true,
    description:
      "Request rates and speed, database connections and pod state. No logs.",
  },
  {
    title: "Usage, as counts only",
    countsOrHealth: true,
    description:
      "People (total, new, active, invites accepted and those routines ran for), organizations, Bots, runs (what started them, from which app and how they ended), and retention.",
  },
  {
    title: "Token counts",
    countsOrHealth: true,
    description:
      "Per organization ID, provider and model. No cost, no person, no team.",
  },
  {
    title: "Results of commands",
    description:
      "Whether a command worked, such as a restart or a support bundle, which stays in your cluster.",
  },
  {
    title: "Bug reports",
    description:
      "Only when a person sends one: what they wrote, any files they chose to attach, the page they were on, their browser, the app and server versions, and the IDs, models, times and outcomes of their Bot runs and failed requests just before it. It has IDs for this install, the organization and the person, and OpenBot adds no name, email address or message.",
  },
  {
    title: "Requests for more time",
    description:
      "Only when an admin sends one: their name, their email address and the message they added.",
  },
];

/**
 * What the monthly plan shares on top, on its trial and once it is paid for: the report its bill is
 * worked out from. The server sends it on this plan and never on any other license.
 */
export const SHARED_FOR_THE_BILL: Shared = {
  title: "Monthly usage, once a day",
  description:
    "The month so far: how many people were active and, for each model, its provider and public model name, the number of calls, how many came with no token counts, and the number of input, output and cached tokens. For a model you named yourself, only a public model's name in it is sent, or \"custom\" if there is none. It goes with this install's ID, the time of the report and your license key. A bill is worked out from it.",
};

/**
 * What the monthly plan shares once it is paid for. The counts and health metrics a trial sends are
 * among it only while OpenBot still sends them (`countsToo`).
 */
export function sharedOnThePlan(countsToo: boolean): readonly Shared[] {
  return [
    ...SHARED_ON_A_TRIAL.filter((row) => countsToo || !row.countsOrHealth),
    SHARED_FOR_THE_BILL,
  ];
}

/**
 * What CopilotKit's runtime sends by itself. Not among what a trial has to share: one setting turns it
 * off on any licence (docs/managed-upgrades.md, "Events from CopilotKit's runtime").
 */
export const ALSO_SHARED =
  "The library that runs your Bots also sends CopilotKit events of its own: that OpenBot started, and that a run was asked for, started, ended or failed. They carry an ID from your license key, and nothing anyone wrote. A setting in your install turns them off.";

export const NEVER_SHARED =
  "Conversations, files, prompts and secrets are never sent. Only a bug report and a request for more time carry anything a person wrote, and only what they chose to send.";
