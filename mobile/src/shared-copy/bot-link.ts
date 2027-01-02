/**
 * Written by scripts/generate-mobile-shared.ts from shared/bot-link.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * THE LINK TO A BOT NAMES THE ORGANIZATION THE BOT IS IN.
 *
 * A person may be in several organizations (OpenBot Cloud gives everybody one of their own, and
 * they join others). A Bot is in one of them, and the server answers it only in that one. A link
 * that named the Bot alone opened in whichever organization the person happened to be working in:
 * Atai, named on a Bot Travis shared in their company's organization, opened its link while working
 * in his own, and was told the Bot "isn't available to you" (OpenBot Cloud 1.2.14). The share was
 * right and the server was right; the link left out where the Bot is.
 *
 * So every Bot link is written here, by the web app's Sharing page, the share tool's card and the
 * server's `share_bot` tool alike, and carries `organization`. The web app reads it on arrival
 * (app/src/lib/organizations/link-organization.ts) and works in that organization first, when the
 * person is in it. Slack, Linear and GitHub put the workspace in every link for the same reason.
 *
 * OpenBot Mobile writes it from its word-for-word copy (mobile/src/shared-copy/bot-link.ts, made by
 * scripts/generate-mobile-shared.ts), so this file imports nothing. The phone also names the
 * organization this way on every web app page it opens in the browser (mobile/src/web-app-page.ts).
 */

/** The query parameter that names the organization a link's page is in. */
export const LINK_ORGANIZATION_PARAM = "organization";

/**
 * Where somebody a Bot is shared with starts a private conversation with it: a path of the app,
 * naming the Bot and, when it is known, the organization it is in.
 */
export function botLinkPath(botId: string, organizationId?: string): string {
  const query = new URLSearchParams({ agent: botId });
  if (organizationId) query.set(LINK_ORGANIZATION_PARAM, organizationId);
  return `/channel/new?${query.toString()}`;
}
