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
      "People (total, new and active), organizations, Bots, runs and how they ended, and retention.",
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
      "Only when a person presses Report a bug: what they wrote, and any files they chose to attach.",
  },
];

export const NEVER_SHARED =
  "Conversations, files, prompts and secrets are never sent. Only a bug report carries anything a person wrote, and only what they chose to send.";
