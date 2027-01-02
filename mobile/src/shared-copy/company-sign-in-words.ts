/**
 * Written by scripts/generate-mobile-shared.ts from shared/company-sign-in-words.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * The words for linking a company account, where an organization holds the person out until they sign in through
 * their company (Require SSO), in the web app and OpenBot Mobile alike. One provider is one button; several (a company
 * mid-merger) are a button each, by the email domain each signs in, since an id means nothing to the person.
 */

export const LINK_COMPANY_ACCOUNT = "Link your company account";

/** The button for a provider with this email domain, when the person can link through `providers` of them. */
export function linkButtonTitle(domain: string, providers: number): string {
  return providers === 1 ? LINK_COMPANY_ACCOUNT : `Link through ${domain}`;
}
