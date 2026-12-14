/**
 * Which of the person's organizations a notification, or a conversation, is in.
 *
 * A person can be in several organizations, and their phone hears from each it is registered in. Every screen reads
 * the one organization the person works in (./api/request.ts), so a notification from another one opened a
 * conversation that, in the organization on screen, isn't there: "Couldn't find that conversation." (Travis, 14 Dec
 * 2026, a morning brief from his second organization.)
 *
 * The leaders open the thing a notification is about in its own workspace: Slack's links name the workspace and the
 * app switches to it (https://docs.slack.dev/interactivity/deep-linking/), and Microsoft Teams switches organization
 * when a notification from another one is tapped. So here: a notification that names its organization opens there,
 * after switching to it when it is another of the person's. One from an OpenBot that names none is looked for, in the
 * one the person works in first, then in each of their others. Found nowhere, it was deleted, and the screen says so
 * plainly with a way back, as ChatGPT's "Conversation not found" does, never an error with the message box under it.
 *
 * It imports nothing that needs a phone, so it is tested as it runs.
 */
import type { NotificationDestination } from "./links";
import type { OrganizationChoices } from "./organization";

/** What finding where something lives needs: the person's organizations, and whether one holds a conversation. */
export type WhereDeps = {
  /** The person's organizations, and the one they work in. */
  choices(): Promise<OrganizationChoices>;
  /**
   * Whether `organizationId` holds the conversation for this person: true when it answers it, false when it answers
   * that it isn't there (404). Anything else (offline, refused for another reason) is thrown: nothing is concluded.
   */
  holds(organizationId: string, channelId: string): Promise<boolean>;
};

/** Where a conversation is: in the organization the person works in, in another of theirs, or nowhere of theirs. */
export type Whereabouts =
  | { kind: "here" }
  | { kind: "elsewhere"; organizationId: string }
  | { kind: "gone" };

/** Where the conversation `channelId` is among the person's organizations: the one they work in first. */
export async function whereConversationIs(
  channelId: string,
  deps: WhereDeps,
): Promise<Whereabouts> {
  const { organizations, currentId } = await deps.choices();
  if (await deps.holds(currentId, channelId)) return { kind: "here" };
  for (const organization of organizations) {
    if (organization.id === currentId) continue;
    if (await deps.holds(organization.id, channelId))
      return { kind: "elsewhere", organizationId: organization.id };
  }
  return { kind: "gone" };
}

/**
 * The organization a notification should be opened in, when it isn't the one the person works in, else null: the one
 * it names when that is another of the person's; for one that names none and opens a conversation, the one of theirs
 * that holds it. A named organization the person isn't in any more is not switched to: what it opens says it is gone.
 */
export async function organizationToOpenIn(
  notification: {
    destination: NotificationDestination;
    organizationId: string | null;
  },
  deps: WhereDeps,
): Promise<string | null> {
  const named = notification.organizationId;
  if (named) {
    const { organizations, currentId } = await deps.choices();
    return named !== currentId && organizations.some((one) => one.id === named)
      ? named
      : null;
  }
  const params = notification.destination.params as { channelId?: string };
  if (!params.channelId) return null;
  const { organizations } = await deps.choices();
  if (organizations.length < 2) return null;
  const where = await whereConversationIs(params.channelId, deps);
  return where.kind === "elsewhere" ? where.organizationId : null;
}
