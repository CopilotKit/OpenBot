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
import { NOT_IN_ORGANIZATION, type OrganizationChoices } from "./organization";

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
 * it names when that isn't the one they work in; for one that names none and opens a conversation, the one of theirs
 * that holds it. A named organization is never taken on trust: switching to it reads the person's organizations again
 * ({@link openNotification}), so one they left is refused there and blocked.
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
    const { currentId } = await deps.choices();
    return named !== currentId ? named : null;
  }
  const params = notification.destination.params as { channelId?: string };
  if (!params.channelId) return null;
  const { organizations } = await deps.choices();
  if (organizations.length < 2) return null;
  const where = await whereConversationIs(params.channelId, deps);
  return where.kind === "elsewhere" ? where.organizationId : null;
}

/**
 * Why a notification was not opened: its organization is one the person isn't in (`not-member`), or the phone couldn't
 * check that they are, or couldn't switch to it (`unverified`).
 */
export type Blocked = "not-member" | "unverified";

/** What the blocked screen says, for each reason (../app/notification-blocked.tsx). */
export const BLOCKED_WORDS: Record<
  Blocked,
  { title: string; description: string }
> = {
  "not-member": {
    title: "You're not in that organization",
    description:
      "This notification is from an organization you're not a member of. Ask an admin there to invite you.",
  },
  unverified: {
    title: "Couldn't open that notification",
    description:
      "Couldn't check that you're in the organization it's from. Try again in a moment.",
  },
};

/** What opening a notification does, as the app does it. */
export type OpenIo = {
  where: WhereDeps;
  /** Work in another of the person's organizations, read again from the server: refused for one they aren't in. */
  choose(organizationId: string): Promise<unknown>;
  /** Put away what the last organization had open. */
  putAway(): void;
  /** Open what the notification is about, in the organization the person now works in. */
  open(destination: NotificationDestination): void;
  /** Say it wasn't opened, and why. */
  blocked(why: Blocked): void;
};

/**
 * A tapped notification, opened in the organization it is from, whichever way the app was opened by it (a tap while it
 * runs, or one that started it). One that names an organization opens only once the phone knows the person works there:
 * in the one they work in, or after switching to it. Not in it (they left, or were removed), or unable to check or
 * switch (offline), it is blocked and never opened in the current one, as Slack keeps a workspace's messages to that
 * workspace. One from an OpenBot that names none is looked for; not knowing where (offline), it opens where the person
 * is, and its screen says what it finds.
 */
export async function openNotification(
  notification: {
    destination: NotificationDestination;
    organizationId: string | null;
  },
  io: OpenIo,
): Promise<void> {
  const named = notification.organizationId !== null;
  let move: string | null;
  try {
    move = await organizationToOpenIn(notification, io.where);
  } catch {
    if (named) return io.blocked("unverified");
    move = null;
  }
  if (move) {
    try {
      await io.choose(move);
    } catch (error) {
      if (named)
        return io.blocked(
          error instanceof Error && error.message === NOT_IN_ORGANIZATION
            ? "not-member"
            : "unverified",
        );
      // Found by looking, then not switched to: opened where the person is, which says it isn't there.
      return io.open(notification.destination);
    }
    io.putAway();
  }
  io.open(notification.destination);
}
