/**
 * What an OpenBot on a trial licence shares with CopilotKit, and what is never sent, as Admin,
 * Managed updates says it. The one place the app says it, in the words of docs/managed-upgrades.md
 * ("On a trial licence") and the install guide. Change them together, and only with what is sent.
 */
export const SHARED_ON_A_TRIAL: readonly {
  title: string;
  description: string;
}[] = [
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
    description:
      "Request rates and speed, database connections and pod state. No logs.",
  },
  {
    title: "Usage, as counts only",
    description:
      "People (total, new, active, invites accepted and those routines ran for), organizations, Bots, runs (what started them, from which app and how they ended), and retention.",
  },
  {
    title: "Token counts",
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
 * What CopilotKit's runtime sends by itself. Not among what a trial has to share: one setting turns it
 * off on any licence (docs/managed-upgrades.md, "Events from CopilotKit's runtime").
 */
export const ALSO_SHARED =
  "The library that runs your Bots also sends CopilotKit events of its own: that OpenBot started, and that a run was asked for, started, ended or failed. They carry an ID from your license key, and nothing anyone wrote. A setting in your install turns them off.";

export const NEVER_SHARED =
  "Conversations, files, prompts and secrets are never sent. Only a bug report and a request for more time carry anything a person wrote, and only what they chose to send.";
