import { everyoneIn } from "@/lib/agents/public-words";
import type { App } from "@/lib/api/generated/model";

/**
 * WHO A SERVER ADDED BY ITS ADDRESS IS FOR, AND WHO MAY CHANGE IT OR DELETE IT, as the server decides
 * it (createApp, updateApp and deleteApp in api/openapi/apps.yaml). The page draws what this allows;
 * the server refuses anybody else whatever is drawn.
 *
 * Decided by David on 2026-12-09, after an owner on OpenBot Cloud turned "On for everyone" off to
 * keep a server to himself and deleted it for everyone, twice: adding a server asks who it is for,
 * Just me by default, and only an admin may choose everyone, as Claude, ChatGPT, Cursor and Gemini
 * Enterprise let only an admin publish a connector to the whole organization. Who it is for and
 * deleting it are two controls. Changing who it is for never deletes it.
 */

/** Who it is for. A value this app doesn't know is read as everyone, as the API asks. */
export type AddedServerAudience = "private" | "public";

export function audienceOf(app: Pick<App, "visibility">): AddedServerAudience {
  return app.visibility === "private" ? "private" : "public";
}

/**
 * Whether the signed-in person is who added an app: OpenBot records the adder's email address, and
 * compares it the way the server does, without regard to case or surrounding spaces.
 */
export function addedByMe(
  addedBy: string | null | undefined,
  email: string | null | undefined,
): boolean {
  if (!addedBy || !email) return false;
  return addedBy.trim().toLowerCase() === email.trim().toLowerCase();
}

/** What the person looking at a server added by its address may do with it, in the team edition. */
export type AddedServerControls = {
  /** Make it just theirs (updateApp, visibility private). Only from everyone. */
  mayMakePrivate: boolean;
  /** Make it everyone's (updateApp, visibility public). Only from just one person, and only an admin. */
  mayMakePublic: boolean;
  /** Delete it (deleteApp). */
  mayDelete: boolean;
};

/**
 * The server's rules, for the person looking:
 *
 * - A private server is listed to its person alone, admins included, so whoever sees one is its
 *   person. They may delete it, apps open or locked down, and only an admin may make it everyone's.
 * - A public server: an admin may make it just theirs or delete it; so may the member who added it,
 *   while the organization's apps are open (the switch on Admin's Apps page). Nobody else.
 *
 * `appsOpen` undefined (not read yet, or unreadable) is read as locked down, so nothing is offered
 * that the server could refuse.
 */
export function addedServerControls(who: {
  audience: AddedServerAudience;
  admin: boolean;
  addedByMe: boolean;
  appsOpen: boolean | undefined;
}): AddedServerControls {
  if (who.audience === "private")
    return { mayMakePrivate: false, mayMakePublic: who.admin, mayDelete: true };
  const mine = who.admin || (who.appsOpen === true && who.addedByMe);
  return { mayMakePrivate: mine, mayMakePublic: false, mayDelete: mine };
}

/**
 * What Add custom MCP sends as who the server is for (createApp's `visibility`), by lib/audience.ts:
 * the person's choice where they are offered one (an admin, in the team edition), else just them.
 * Never left out in the team edition, where the server would read an admin's as everyone. The
 * personal edition sends nothing: its one person is everyone, whatever is sent.
 */
export function addedServerVisibility(form: {
  personal: boolean;
  offersEveryone: boolean;
  chosen: AddedServerAudience;
}): AddedServerAudience | undefined {
  if (form.personal) return undefined;
  return form.offersEveryone ? form.chosen : "private";
}

/** "Everyone in Acme", or "Everyone in the organization" where the name isn't known. */
export function everyoneLabel(organizationName: string | undefined): string {
  const words = everyoneIn({ organizationName });
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The choice's two names, on Add custom MCP and on the server's page. */
export function audienceLabel(
  audience: AddedServerAudience,
  organizationName: string | undefined,
): string {
  return audience === "private" ? "Just me" : everyoneLabel(organizationName);
}

/** What each choice means, under its name. */
export const AUDIENCE_MEANS = {
  private: "Only you and your Bots can use it.",
  public: "Everyone can connect it, and Bots can be given its tools.",
} as const satisfies Record<AddedServerAudience, string>;
