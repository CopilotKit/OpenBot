import { useQuery } from "@tanstack/react-query";
import { buttonVariants } from "@/components/ui/button";
import { ADD_MODEL_KEY_PATH } from "@/lib/ai-connection/paths";
import { hostedSignInAddress } from "@/lib/auth/hosted";
import { currentUserQueryOptions } from "@/lib/auth/queries";
import { isOrganizationAdmin } from "@/lib/auth/roles";
import { currentOrganizationId } from "@/lib/organizations/current";
import { cn } from "@/lib/utils";
import { queryClient } from "@/query-client";

/**
 * What the server says when a Bot has no model key to answer with, word for word (the server's
 * `NO_AI_CONNECTION`). An organization that brings its own key, as every one on OpenBot Cloud does,
 * reads it on its first message.
 */
export const NO_AI_CONNECTION =
  "This organization doesn't have an AI connection yet. An admin can add a model key in Admin, under Vault.";

/**
 * What the server says on OpenBot Cloud when a run has no AI, word for word: the person has none of
 * their own and their organization has none for everyone. Anybody can fix it, by connecting theirs.
 */
export const NO_PERSONAL_AI_CONNECTION =
  "Connect your AI to use Bots. An admin can also set one up for everyone in your organization.";

/** Where a person connects their own AI: onboarding's Connect your AI step. */
export const CONNECT_YOUR_AI_PATH = "/onboarding?step=ai";

/**
 * Connect your AI from a conversation, coming back to it once connected. The step was opened with
 * no `next`, so connecting ended on Home, away from the conversation that asked for it.
 */
export function connectYourAiHref(from: string): string {
  return `${CONNECT_YOUR_AI_PATH}&next=${encodeURIComponent(from)}`;
}

/** Where an admin adds the key: a new credential in Admin, under Vault. */
export { ADD_MODEL_KEY_PATH };

/**
 * What the server says on OpenBot Cloud to an admin of an organization whose access was removed
 * (OpenBot's key for it deleted on the CopilotKit dashboard), word for word: their sign-in puts a new
 * key in place by itself. A member is told to ask an admin, and gets no button.
 */
export const ORGANIZATION_ACCESS_REMOVED =
  "OpenBot's access to this organization was removed. Sign in again to restore it.";

/**
 * Sign in again, in one press, back to this conversation in this organization: the hosted sign-in
 * comes straight back while the person is still signed in to CopilotKit, and the server puts the
 * organization's key back as it signs them in. A whole page load, as Connect your AI is. What
 * ChatGPT's Reconnect and Claude Code's "Please run /login" offer for access that was taken away.
 */
export function signInAgainHref(from: string, organization?: string): string {
  return hostedSignInAddress(
    from,
    organization ? { organizationId: organization } : undefined,
  );
}

/**
 * The server's sentences for a conversation its provider won't take again (too long, or one it can't
 * read) ask for a new one: sent again as it is, it is refused again. For one too long, Claude and
 * ChatGPT ask for a new chat too.
 */
const ASKS_FOR_NEW_CONVERSATION = /\bstart a new conversation\b/i;

/**
 * Whether a notice's sentence asks for a new conversation. Its way on is then New conversation alone,
 * on every surface that draws the notice: never a Try again in its place, which sends the same
 * conversation to be turned down again. SEEN IN REAL USE: a conversation opened on a slow link said
 * "Start a new conversation to keep going." with Try again where New conversation belonged.
 */
export function asksForNewConversation(said: string): boolean {
  return ASKS_FOR_NEW_CONVERSATION.test(said);
}

/**
 * Add a model key, beside the sentence that says there is none: where the admin already is when
 * they find out. Only for an admin of the organization; a member reads the sentence, which tells
 * them who to ask. Named query client, as everything drawn inside a conversation.
 *
 * On OpenBot Cloud the sentence is the person's own to fix, so everybody gets Connect your AI,
 * which opens the step onboarding has for it. A whole page load, so the step reads the person's AI
 * connection afresh.
 */
export function AddModelKeyLink({ reason }: { reason: string }) {
  const me = useQuery(
    { ...currentUserQueryOptions(), enabled: reason === NO_AI_CONNECTION },
    queryClient,
  ).data;
  if (reason === ORGANIZATION_ACCESS_REMOVED)
    return (
      <a
        className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
        href={signInAgainHref(
          window.location.pathname,
          currentOrganizationId(),
        )}
      >
        Sign in again
      </a>
    );
  if (reason === NO_PERSONAL_AI_CONNECTION)
    return (
      <a
        className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
        // Onboarding's step has no Back; once the AI is connected it goes on to `next`, here.
        href={connectYourAiHref(window.location.pathname)}
      >
        Connect your AI
      </a>
    );
  if (asksForNewConversation(reason))
    return (
      <a
        className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
        // Opens on the Bot last talked to: this one.
        href="/channel/new"
      >
        New conversation
      </a>
    );
  if (reason !== NO_AI_CONNECTION || !isOrganizationAdmin(me?.role))
    return null;
  return (
    <a
      className={cn(buttonVariants({ size: "sm", variant: "outline" }))}
      href={ADD_MODEL_KEY_PATH}
    >
      Add a model key
    </a>
  );
}
