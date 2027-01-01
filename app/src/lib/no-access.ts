import { refusedForScope } from "@/lib/auth/signed-out";
import { ClientError } from "@/lib/client";

/**
 * A THING THE PERSON MAY NOT OPEN: the server refused the read of one Bot, conversation, routine,
 * Inbox item or file because this person isn't allowed it (403, `PERMISSION_DENIED` or no code).
 *
 * Kept apart from every other state a page can be in, as the design keeps them apart ("Hold,
 * offline, unavailable, denied, feature off, stale and partial are separate states"): not found is
 * unavailable (`FrameState` "unavailable"), a 503 that says when to come back is a hold
 * (`load-failure.tsx`), and these 403s are other states with pages of their own:
 *
 * - `SUPPORT_SESSION_REFUSED`: what a support session can never open (`SupportRefusedPage`);
 * - `BOT_ADMIN_OFF`, `CAPABILITY_REQUIRED`: a feature that is off here, not a thing withheld;
 * - `SSO_REQUIRED`, `ACCOUNT_PENDING_DELETION`, a sign-in without a scope it needs
 *   (`insufficient_scope`): the sign-in, not the thing, which the signed-in gate handles.
 *
 * So only a refusal about the person and the thing is "no access". Its page never names the thing
 * nor shows anything of it: the person wasn't allowed it (Google Docs' "You need access", Notion's
 * "No access to this page" and GitHub's not found for a private repository all say nothing of what
 * is behind them).
 */
export function refusedAccess(error: unknown): error is ClientError {
  if (!(error instanceof ClientError) || error.status !== 403) return false;
  if (refusedForScope(error)) return false;
  return error.code === undefined || error.code === "PERMISSION_DENIED";
}

/** What a page the person may not open was for: its kind is said, never its name. */
export type NoAccessThing =
  | "bot"
  | "conversation"
  | "routine"
  | "goal"
  | "check-in"
  | "item"
  | "file"
  | "page";

/**
 * The words for each: one short title, as Notion's "No access to this page", that a phone's header
 * shows whole, then what they can't open and who can let them in. No request to send: OpenBot has no
 * way to ask for access to one of these, so it names who to ask, as Slack does for a private channel
 * ("ask a member or an admin").
 */
export const NO_ACCESS_TITLE = "No access";

const said = (what: string, ask: string) =>
  `You don't have access to this ${what}. ${ask}`;

export const NO_ACCESS: Record<
  NoAccessThing,
  { readonly title: string; readonly said: string }
> = {
  bot: {
    title: NO_ACCESS_TITLE,
    said: said("Bot", "Ask its owner or an admin to share it with you."),
  },
  conversation: {
    title: NO_ACCESS_TITLE,
    said: said("conversation", "Ask someone in it, or an admin, to add you."),
  },
  routine: {
    title: NO_ACCESS_TITLE,
    said: said("routine", "Ask its owner or an admin to share it with you."),
  },
  goal: {
    title: NO_ACCESS_TITLE,
    said: said("goal", "Ask its owner or an admin to share it with you."),
  },
  "check-in": {
    title: NO_ACCESS_TITLE,
    said: said(
      "proactive check",
      "Ask its owner or an admin to share it with you.",
    ),
  },
  item: {
    title: NO_ACCESS_TITLE,
    said: said("Inbox item", "Ask an admin if you need it."),
  },
  file: {
    title: NO_ACCESS_TITLE,
    said: said("file", "Ask whoever sent it to share it with you."),
  },
  page: {
    title: NO_ACCESS_TITLE,
    said: said("page", "Ask an admin if you need it."),
  },
};
