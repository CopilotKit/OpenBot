/** A hosted OpenBot's sign-in: with the person's account with OpenBot by CopilotKit. */

/** Where a hosted OpenBot's sign-in starts: the server sends the browser on to that sign-in and back. */
export const HOSTED_SIGN_IN_PATH = "/api/auth/hosted/sign-in";

/**
 * Where a hosted OpenBot's sign-out ends: the server signs this browser out of OpenBot by CopilotKit too, then
 * sends it back. Without it, the next person to choose "Continue with OpenBot by CopilotKit" in this browser is
 * signed straight back in as the person who just signed out.
 */
export const HOSTED_SIGN_OUT_PATH = "/api/auth/hosted/sign-out";

/**
 * The address that signs somebody in through the hosted sign-in and brings them back to `returnTo`,
 * an address on this OpenBot. Opened as a page, not fetched: the browser leaves for the hosted
 * sign-in. The server sends a person back only to its own origin, whatever this says.
 */
export function hostedSignInAddress(
  returnTo: string,
  invitation?: HostedInvitation,
  attribution?: SignUpAttribution,
): string {
  const query = [`returnTo=${encodeURIComponent(returnTo)}`];
  for (const [name, value] of Object.entries(attribution ?? {}))
    query.push(`${name}=${encodeURIComponent(value)}`);
  if (invitation) {
    if (invitation.ticket)
      query.push(`invitationTicket=${encodeURIComponent(invitation.ticket)}`);
    if (invitation.ticket && invitation.signUp)
      query.push("invitationSignUp=true");
    if (invitation.organizationId)
      query.push(
        `organizationId=${encodeURIComponent(invitation.organizationId)}`,
      );
  }
  return `${HOSTED_SIGN_IN_PATH}?${query.join("&")}`;
}

/**
 * An invitation to an organization on a hosted OpenBot, as its email's button carries it: the
 * one-time ticket from the hosted sign-in, and the OpenBot organization it invites to. The hosted
 * sign-in takes the ticket instead of asking the person to sign up again, and the server lands them
 * working in that organization. An invitation the hosted sign-in has already accepted has no ticket
 * left to carry, only the organization to land in.
 *
 * `signUp` is the hosted sign-in saying the invited address has no account there yet. The hosted
 * sign-in then opens its sign-up with the ticket, which takes the address from the invitation, in
 * place of a sign-in that can only say there is no such account.
 */
export type HostedInvitation =
  | { ticket: string; organizationId?: string; signUp?: boolean }
  | { ticket?: undefined; organizationId: string; signUp?: undefined };

/**
 * The address that signs this browser out of OpenBot by CopilotKit and brings it back to `returnTo`, an address
 * on this OpenBot. Opened as a page, like the sign-in. The server sends the browser back only to its own origin.
 */
export function hostedSignOutAddress(returnTo: string): string {
  return `${HOSTED_SIGN_OUT_PATH}?returnTo=${encodeURIComponent(returnTo)}`;
}

/**
 * The ad click open.bot hands OpenBot Cloud with its link, only after the visitor allowed tracking on
 * open.bot. Each field is named `ft_<field>` (`?ft_utm_source=…&ft_gclid=…&ft_download_id=…`): a link
 * inside OpenBot never carries a bare `utm_` or click id, which analytics would read as a new
 * campaign, so a bare one is not the click and stays where it is. The server keeps these through the
 * hosted sign-in under the same names, never sends them on to it, and tells them for a new account
 * only (docs/TELEMETRY.md). The app neither keeps nor reads them: it hands them on.
 */
export const SIGN_UP_ATTRIBUTION_FIELDS = [
  "ft_utm_source",
  "ft_utm_medium",
  "ft_utm_campaign",
  "ft_utm_term",
  "ft_utm_content",
  "ft_gclid",
  "ft_gbraid",
  "ft_wbraid",
  "ft_fbclid",
  "ft_li_fat_id",
  "ft_rdt_cid",
  "ft_landing_path",
  "ft_referrer_host",
  "ft_first_seen_at",
  "ft_download_id",
] as const;
/**
 * HubSpot's visitor cookie, if a link carries one: taken off the return address and never handed on,
 * since anybody can put one on a link.
 */
const VISITOR_COOKIE_FIELD = "ft_hutk";
/** The longest value the server keeps of each field; a longer one is left out, not sent. */
const SIGN_UP_ATTRIBUTION_MAX: Record<
  (typeof SIGN_UP_ATTRIBUTION_FIELDS)[number],
  number
> = Object.fromEntries(
  SIGN_UP_ATTRIBUTION_FIELDS.map((name) => [
    name,
    name === "ft_download_id" ? 64 : 512,
  ]),
) as Record<(typeof SIGN_UP_ATTRIBUTION_FIELDS)[number], number>;
export type SignUpAttribution = Partial<
  Record<(typeof SIGN_UP_ATTRIBUTION_FIELDS)[number], string>
>;

/**
 * The page sign-in brings the person back to, without the ad click its query carried, and the click
 * apart, for `hostedSignInAddress`. A visitor from an ad lands on this OpenBot with the click on the
 * address, and the signed-in gate carries that address to the sign-in screen (`?next=`): so the click
 * goes to the sign-in as its own, and the person lands back on the page without it. An address with
 * no click, or one that isn't an address, comes back as it was.
 */
export function withoutSignUpAttribution(resumeUrl: string): {
  returnTo: string;
  attribution?: SignUpAttribution;
} {
  let url: URL;
  try {
    url = new URL(resumeUrl);
  } catch {
    return { returnTo: resumeUrl };
  }
  const attribution: SignUpAttribution = {};
  let removed = false;
  for (const name of SIGN_UP_ATTRIBUTION_FIELDS) {
    const value = url.searchParams.get(name);
    if (value !== null) removed = true;
    // Within the server's bound for the field, or left out: never a reason for the sign-in to fail.
    if (
      value !== null &&
      value.length > 0 &&
      value.length <= SIGN_UP_ATTRIBUTION_MAX[name]
    )
      attribution[name] = value;
    url.searchParams.delete(name);
  }
  // HubSpot's visitor cookie is taken off and never handed on: anybody can put one on a link.
  if (url.searchParams.has(VISITOR_COOKIE_FIELD)) {
    removed = true;
    url.searchParams.delete(VISITOR_COOKIE_FIELD);
  }
  // Nothing of the click on it: the address exactly as it was.
  if (!removed) return { returnTo: resumeUrl };
  // Home with nothing left on it is the origin, as every other way home is (`resumeUrlFor`).
  const returnTo =
    url.pathname === "/" && !url.search && !url.hash ? url.origin : url.href;
  // Taken off even when none of it is handed on (only a visitor cookie, say, or only values too long).
  return Object.keys(attribution).length > 0
    ? { returnTo, attribution }
    : { returnTo };
}
