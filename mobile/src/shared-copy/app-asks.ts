/**
 * Written by scripts/generate-mobile-shared.ts from shared/app-asks.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * WHICH OF A PERSON'S APP REQUESTS STILL WAIT ON AN ADMIN TO ADD THE APP, BY ONE RULE FOR EVERY APP:
 * the web app's directory and OpenBot Mobile's (through its copy, `bun run mobile:shared`) mark those
 * apps Requested, so a press never asks again for an app already asked for. Each app kept its own copy
 * of this filter.
 *
 * It imports nothing.
 */

/** An app request as listAppAccessRequests sends it, as far as this rule reads it. */
export type AppAsk = {
  status: string;
  kind: string;
  botId: string | null;
};

/**
 * Whether a request still waits on an admin to add its app for the person: pending, asking for the app
 * to be turned on (`enable`), and for no Bot in particular. One for a Bot is that Bot's, and answered
 * on its own screen.
 */
export function waitingAppAsk(request: AppAsk): boolean {
  return (
    request.status === "pending" &&
    request.kind === "enable" &&
    request.botId === null
  );
}
