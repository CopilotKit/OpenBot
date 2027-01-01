/**
 * A LINK OPENS IN THE ORGANIZATION ITS PAGE IS IN.
 *
 * A person can be in several organizations and works in one at a time. A link somebody sent them
 * (a shared Bot's, above all) is to something in one organization, and the server answers it only
 * there. Opened while they were working in another, it said the thing "isn't available to you",
 * though it was theirs to open (Atai, OpenBot Cloud 1.2.14: a Bot shared with him by name in his
 * company's organization, opened while he worked in his own).
 *
 * Two ways in, decided by the server's own rules and never guessed here:
 *
 *   - A link that names its organization (`?organization=`, @openbot/shared/bot-link): the
 *     signed-in gate (routes/_authed.tsx) works in it first when it is one of the person's, then
 *     drops the parameter. One that is not theirs is left in the address, so the page can say the
 *     link is for an organization they are not in, rather than that the thing does not exist.
 *   - A Bot link from before links named it (`/channel/new?agent=`): when the Bot is not found where
 *     the person works, each other organization of theirs is asked for it, with the same read the
 *     page makes (`getBot`, which the server answers by its one access rule), and the app works in
 *     the one that answers.
 *   - An address to a conversation that names none (a notification or an email from a server before
 *     they named it, a bookmark): when the organization the person works in answers it is not there,
 *     each other organization of theirs is asked, and the app works in the one that has it. Travis,
 *     OpenBot Cloud, 14 Dec 2026: a morning brief from one of his organizations, opened while he
 *     worked in another, said "Couldn't find that conversation."
 *
 * A link that names an organization the person is not in is said, wherever it opens, by the
 * signed-in app's frame (`OtherOrganizationPage`), never a page that can't find what it points to.
 *
 * EVERY ONE OF THESE WAYS IN IS A SWITCH, AND ASKS THE SWITCH'S ONE RULE FIRST
 * (components/organizations/switch-guard.ts): in the new design, no switch while a message box holds
 * unsent files or a call is live. A link the rule holds switches nothing. Its organization is kept in
 * the address (`?organization=`), so the page says which organization the link is in and why it
 * waits, with the way to go once the files are sent or removed and the call has ended
 * (`SwitchHeldPage`); never a page of the organization the person works in. A link followed inside
 * the open app is held before it leaves the page (`SwitchByLinkGuard`), so the draft and the call
 * stay where they are.
 *
 * Slack, Linear and GitHub carry the workspace in every link; Notion switches to the page's
 * workspace when one of yours is opened from a link.
 */
import { LINK_ORGANIZATION_PARAM } from "@openbot/shared/bot-link";
import type { QueryClient } from "@tanstack/react-query";
import { switchRefusal } from "@/components/organizations/switch-guard";
import { getBot } from "@/lib/api/generated/bots/bots";
import { getConversation } from "@/lib/api/generated/conversations/conversations";
import { ClientError } from "@/lib/client";
import { redesignQueryOptions } from "@/lib/deployment/queries";
import { currentOrganizationId } from "./current";
import { changeOver } from "./mutations";
import {
  type OrganizationSummary,
  type OwnOrganizations,
  ownOrganizationsQueryOptions,
  workIn,
} from "./queries";

/** The organization a link names, read as text whatever the router parsed it into. */
export function linkedOrganizationOf(
  search: Record<string, unknown>,
): string | undefined {
  const value = search[LINK_ORGANIZATION_PARAM];
  if (typeof value === "string") return value.trim() || undefined;
  if (typeof value === "number") return String(value);
  return undefined;
}

/** What following a link's organization came to. */
export type LinkedOrganization =
  /** The link names none. */
  | "none"
  /** It names the one the person works in, or the app has changed over to it. */
  | "here"
  /** It names one of theirs, and the switch's rule holds the switch (switch-guard.ts). */
  | "held"
  /** It names one the person is not in (or OpenBot keeps one and lists none). */
  | "not-theirs";

async function mine(
  queryClient: QueryClient,
): Promise<OwnOrganizations | null> {
  return queryClient.fetchQuery(ownOrganizationsQueryOptions());
}

/**
 * Why a switch a link asks for can't happen now, in the design's words, or undefined when it can:
 * the switch's one rule (`switchRefusal`), which holds only in the new design, as the account menu's
 * switch does. Whether the design is offered is read when it isn't known yet (a link opened in a new
 * tab), and only once the rule would hold, so a link that can switch costs no extra read.
 */
export async function linkSwitchRefusal(
  queryClient: QueryClient,
): Promise<string | undefined> {
  const refusal = switchRefusal();
  if (refusal === undefined) return undefined;
  const redesign = await queryClient
    .ensureQueryData(redesignQueryOptions())
    .catch(() => false);
  return redesign ? refusal : undefined;
}

/** A switch a link asked for, held by the switch's rule: nothing was asked of the server. */
class SwitchHeld extends Error {}

/**
 * Work in `organizationId`, on the server and then in the app, unless already there. The switch's
 * rule is asked first, and a switch it holds throws {@link SwitchHeld} before anything changes.
 */
async function arriveIn(queryClient: QueryClient, organizationId: string) {
  if (currentOrganizationId() === organizationId) return;
  if ((await linkSwitchRefusal(queryClient)) !== undefined)
    throw new SwitchHeld();
  await workIn(organizationId);
  changeOver(queryClient, organizationId);
}

/** Whether `organizationId` (an id or a slug) is one of the person's, by its id. */
export function ownOrganizationNamed(
  own: OwnOrganizations | null | undefined,
  linked: string,
) {
  return own?.organizations.find(
    (one) => one.id === linked || one.slug === linked,
  );
}

/**
 * Work in the organization a link names, when it is one of the person's. Called by the signed-in
 * gate on a visit, never a hover: changing organizations is the visit's to do.
 */
export async function followLinkedOrganization(
  queryClient: QueryClient,
  linked: string | undefined,
): Promise<LinkedOrganization> {
  if (linked === undefined) return "none";
  if (currentOrganizationId() === linked) return "here";
  const own = await mine(queryClient);
  const named = ownOrganizationNamed(own, linked);
  if (!named) return "not-theirs";
  try {
    await arriveIn(queryClient, named.id);
  } catch (error) {
    if (error instanceof SwitchHeld) return "held";
    throw error;
  }
  return "here";
}

/**
 * Whether the organization a link names, still in the address, is one the person can't work in: not
 * the one they work in and not among theirs. The signed-in gate drops the name once the app works
 * there, so a name still in the address is one it couldn't follow. Unknown (false) until their
 * organizations are read.
 */
export function linkNamesOtherOrganization(
  linked: string | undefined,
  own: OwnOrganizations | null | undefined,
  here: string | undefined,
): boolean {
  if (linked === undefined || own === undefined) return false;
  if (linked === here) return false;
  return !ownOrganizationNamed(own, linked);
}

/**
 * The organization of the person's a link names, still in the address, that the app didn't move to:
 * one of theirs, not the one they work in. The signed-in gate drops the name once the app works there,
 * so one still in the address is a switch the switch's rule held, or one the server refused. Its
 * page says so (`SwitchHeldPage`), in place of a page of the organization they work in.
 */
export function linkHeldOrganization(
  linked: string | undefined,
  own: OwnOrganizations | null | undefined,
  here: string | undefined,
): OrganizationSummary | undefined {
  if (linked === undefined || here === undefined) return undefined;
  const named = ownOrganizationNamed(own, linked);
  return named && named.id !== here ? named : undefined;
}

const notFound = (error: unknown) =>
  error instanceof ClientError && error.status === 404;

/**
 * The most other organizations a conversation is looked for in. A person is in a few (OpenBot Cloud
 * gives each at most three of their own, plus those they're invited to), so this only bounds a list
 * that grew past what anybody works in.
 */
export const MOST_ORGANIZATIONS_ASKED = 10;

/** Where a conversation the person's organization doesn't have was looked for, and what came of it. */
export type ConversationElsewhere =
  /** Another of their organizations has it, and the app works there now. */
  | "moved"
  /** None of theirs has it: it was deleted, or it was never theirs to open. */
  | "nowhere"
  /** Another of theirs has it, and the switch's rule holds the switch there (switch-guard.ts). */
  | { held: string };

/**
 * For an address to a conversation that names no organization (a notification, an email or a link
 * from before addresses named it), once the organization the person works in has answered it is not
 * there: each other organization of theirs is asked for it, with the read the page itself makes, so
 * the server's access rule decides, and the app works in the one that has it. Only after a 404, so a
 * conversation that is where the person works costs nothing more.
 *
 * As Slack, Teams and Notion do: an item that is in another of your workspaces opens there.
 */
export async function findConversationOrganization(
  queryClient: QueryClient,
  conversationId: string,
): Promise<ConversationElsewhere> {
  const here = currentOrganizationId();
  if (here === undefined) return "nowhere";
  const own = await mine(queryClient);
  const others = (own?.organizations ?? [])
    .filter((one) => one.id !== here)
    .slice(0, MOST_ORGANIZATIONS_ASKED);
  if (others.length === 0) return "nowhere";
  const answers = await Promise.all(
    others.map((one) =>
      getConversation(one.id, conversationId).then(
        () => one.id,
        () => undefined,
      ),
    ),
  );
  const found = answers.filter((id): id is string => id !== undefined);
  // A conversation id is one organization's: two answering would be a server that answers wrongly.
  if (found.length !== 1 || found[0] === undefined) return "nowhere";
  try {
    await arriveIn(queryClient, found[0]);
  } catch (error) {
    if (error instanceof SwitchHeld) return { held: found[0] };
    throw error;
  }
  return "moved";
}

/**
 * For a Bot link that names no organization: when the Bot is not one the person can open where they
 * work, the organization of theirs where they can, and the app works there. Asked of each with the
 * read the page itself makes, so the server's access rule decides, and only on a 404: any other
 * failure is the page's to say. Nothing changes when no organization of theirs has it, or more than
 * one does (a Bot id is one organization's, so that would be a server that answers wrongly).
 *
 * Returns the organization that has the Bot when the switch's rule holds the switch there, so the
 * page can name it in the address and say why it waits; undefined otherwise.
 */
export async function findBotOrganization(
  queryClient: QueryClient,
  botId: string,
): Promise<string | undefined> {
  const here = currentOrganizationId();
  if (here === undefined) return;
  const own = await mine(queryClient);
  const others = own?.organizations.filter((one) => one.id !== here) ?? [];
  if (others.length === 0) return;
  try {
    await getBot(here, botId);
    return;
  } catch (error) {
    if (!notFound(error)) return;
  }
  const answers = await Promise.all(
    others.map((one) =>
      getBot(one.id, botId).then(
        () => one.id,
        () => undefined,
      ),
    ),
  );
  const found = answers.filter((id): id is string => id !== undefined);
  if (found.length !== 1 || found[0] === undefined) return;
  try {
    await arriveIn(queryClient, found[0]);
  } catch (error) {
    if (error instanceof SwitchHeld) return found[0];
    throw error;
  }
}
