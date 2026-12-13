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
 *
 * Slack, Linear and GitHub carry the workspace in every link; Notion switches to the page's
 * workspace when one of yours is opened from a link.
 */
import { LINK_ORGANIZATION_PARAM } from "@openbot/shared/bot-link";
import type { QueryClient } from "@tanstack/react-query";
import { getBot } from "@/lib/api/generated/bots/bots";
import { ClientError } from "@/lib/client";
import { currentOrganizationId } from "./current";
import { changeOver } from "./mutations";
import {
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
  /** It names one the person is not in (or OpenBot keeps one and lists none). */
  | "not-theirs";

async function mine(
  queryClient: QueryClient,
): Promise<OwnOrganizations | null> {
  return queryClient.fetchQuery(ownOrganizationsQueryOptions());
}

/** Work in `organizationId`, on the server and then in the app, unless already there. */
async function arriveIn(queryClient: QueryClient, organizationId: string) {
  if (currentOrganizationId() === organizationId) return;
  await workIn(organizationId);
  changeOver(queryClient, organizationId);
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
  const named = own?.organizations.find(
    (one) => one.id === linked || one.slug === linked,
  );
  if (!named) return "not-theirs";
  await arriveIn(queryClient, named.id);
  return "here";
}

const notFound = (error: unknown) =>
  error instanceof ClientError && error.status === 404;

/**
 * For a Bot link that names no organization: when the Bot is not one the person can open where they
 * work, the organization of theirs where they can, and the app works there. Asked of each with the
 * read the page itself makes, so the server's access rule decides, and only on a 404: any other
 * failure is the page's to say. Nothing changes when no organization of theirs has it, or more than
 * one does (a Bot id is one organization's, so that would be a server that answers wrongly).
 */
export async function findBotOrganization(
  queryClient: QueryClient,
  botId: string,
): Promise<void> {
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
  await arriveIn(queryClient, found[0]);
}
