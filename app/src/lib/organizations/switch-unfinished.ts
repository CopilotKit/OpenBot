import { toast } from "@/components/ui/toast";
import { failureToastType, failureWords } from "@/lib/load-failure";

/** The one toast a switch of organization that did not finish says itself in. */
export const SWITCH_TOAST = "organization-switch-unfinished";

/**
 * A switch of organization that did not finish, said in the server's own sentence, wherever it was
 * asked for: the account menu's switch, and a link that names an organization. One at a time: a
 * second refusal replaces the first. A move or a brief outage of the organization, or OpenBot being
 * busy, is said calmly, as news, and only a failure as an error (`failureToastType`).
 *
 * FOUND IN AN AUDIT OF REFUSED REQUESTS (Jan 2027): a link to another of the person's organizations
 * whose switch was refused opened in the organization they were in, with nothing said, so the page
 * said what it pointed to was not there. Slack and Notion say why a link to a workspace didn't open.
 */
export function saySwitchUnfinished(error: unknown): void {
  if (!(error instanceof Error) || !error.message) return;
  toast.add({
    id: SWITCH_TOAST,
    // The rule every press says its failure by: a server error's own text is never shown.
    title: failureWords(error),
    type: failureToastType(error),
    priority: "high",
  });
}

/** The switch finished: a refusal said before has gone with it. */
export function forgetSwitchUnfinished(): void {
  toast.close(SWITCH_TOAST);
}
