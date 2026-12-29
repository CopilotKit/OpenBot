/**
 * Written by scripts/generate-mobile-shared.ts from shared/web-address.ts, word for word. Do not edit: change shared/
 * and run `bun run mobile:shared`.
 */
/**
 * Whether loading an address stays inside this OpenBot: the one rule for which pictures a Bot wrote load at once,
 * read by the web app (app/src/lib/web-resources.ts, with the page's own origins) and by OpenBot Mobile (its copy,
 * mobile/src/shared-copy/web-address.ts, with its server's origin). A picture from anywhere else waits for the
 * person to ask for it, as Claude does: an address a Bot wrote can carry what it read to whoever owns the host.
 *
 * It imports nothing, so the phone's copy is this file word for word (scripts/generate-mobile-shared.ts).
 */

/**
 * Whether loading `address`, read against `base`, stays inside this OpenBot: a relative address, one on one of
 * `origins`, `data:`, `blob:` or `about:`. Anything else, a web address on another host, a protocol-relative
 * `//host/…`, a scheme the device would hand elsewhere or an address that doesn't parse, is not.
 */
export function isOwnAddressOf(
  address: string,
  origins: readonly string[],
  base: string,
): boolean {
  let url: URL;
  try {
    url = new URL(address.trim(), base);
  } catch {
    return false;
  }
  if (
    url.protocol === "data:" ||
    url.protocol === "blob:" ||
    url.protocol === "about:"
  )
    return true;
  if (url.protocol !== "http:" && url.protocol !== "https:") return false;
  return origins.includes(url.origin);
}

/** The host a web address is on, for a held picture to name, or nothing. */
export function hostOfAddress(
  address: string,
  base: string,
): string | undefined {
  try {
    return new URL(address.trim(), base).hostname || undefined;
  } catch {
    return undefined;
  }
}
