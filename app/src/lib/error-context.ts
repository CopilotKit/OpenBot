import type { AppError } from "@/lib/api/generated/model";

/**
 * WHERE AN ERROR HAPPENED, WITHOUT SAYING WHO OR WHAT WAS ON THE PAGE.
 *
 * A report reaches PostHog through this OpenBot's own server, so PostHog sees the server's user agent
 * and the server's address, and nothing of the browser. That left errors no one could act on: React's
 * `NotFoundError` from `insertBefore` and `removeChild`, which a page translator (Google Translate,
 * Chrome's and Edge's built-in translation) causes by rewriting the text React drew, could not be told
 * apart from a bug in OpenBot, or tied to a screen. So each report says, as Sentry, PostHog's own SDK
 * and Datadog RUM attach to every error:
 *
 * - the route's pattern (`/bots/$botId`), as Sentry's parameterised transaction names and Datadog's
 *   view names group pages, never the address: no IDs, no query, no fragment;
 * - the page's language (`<html lang>`), and whether a translator has rewritten the page, by the marks
 *   it leaves: `translated-ltr`/`translated-rtl` on `<html>` and its `<font>` wrappers for Google's,
 *   `_msttexthash` for Microsoft's;
 * - the browser's preferred language (`navigator.language`);
 * - the browser's and the operating system's names and major versions: from the browser's client
 *   hints where it has them (Chromium), since Chromium's user agent string is frozen at Windows 10
 *   and macOS 10.15, else from the user agent string, read by Bowser. A Windows or macOS version the
 *   string alone gives is frozen in every browser, so it is left out.
 *
 * Each value is held to the pattern the API gives it (`AppError` in api/openapi.yaml) and left out
 * when it doesn't fit, so a report is never refused for what it says about the page.
 */

type Device = Pick<
  AppError,
  "browserName" | "browserVersion" | "osName" | "osVersion"
>;
type Page = Pick<
  AppError,
  "route" | "pageLanguage" | "pageTranslated" | "browserLanguage"
>;

/** The patterns `AppError` holds these to. */
const ROUTE = /^\/[A-Za-z0-9_$./~{}*-]*$/;
const LANGUAGE = /^[A-Za-z]{1,8}(?:-[A-Za-z0-9]{1,8}){0,4}$/;
const NAME = /^[A-Za-z0-9 ._()-]{1,64}$/;
const MAJOR = /^\d{1,6}$/;

function fits(value: string | undefined, pattern: RegExp, max: number) {
  return value && value.length <= max && pattern.test(value)
    ? value
    : undefined;
}

/** `{ key: value }` when there is a value, `{}` when there isn't. */
function only<K extends string, V>(key: K, value: V | undefined) {
  return (value === undefined ? {} : { [key]: value }) as Partial<Record<K, V>>;
}

/** Where the app's router is, for the route's pattern (`reportRoutesOf`). */
let routeNow: (() => string | undefined) | null = null;

/**
 * Report the route the router is on with each error. The deepest match's pattern
 * (`/bots/$botId`), never its address.
 */
export function reportRoutesOf(router: {
  state: { matches: readonly { fullPath: string }[] };
}): void {
  routeNow = () => router.state.matches.at(-1)?.fullPath;
}

/** Whether a page translator has rewritten the page, by the marks it leaves. */
function translated(): boolean {
  const html = document.documentElement;
  if (
    html.classList.contains("translated-ltr") ||
    html.classList.contains("translated-rtl")
  )
    return true;
  return (
    document.querySelector('font[style*="vertical-align"], [_msttexthash]') !==
    null
  );
}

/** What the page is, read as the error is reported. */
export function pageContext(): Page {
  if (typeof document === "undefined") return {};
  let route: string | undefined;
  try {
    route = routeNow?.();
  } catch {
    // The router could not say: the report goes without it.
  }
  return {
    ...only("route", fits(route, ROUTE, 200)),
    ...only(
      "pageLanguage",
      fits(document.documentElement.lang || undefined, LANGUAGE, 35),
    ),
    pageTranslated: translated(),
    ...only(
      "browserLanguage",
      fits(
        typeof navigator === "undefined" ? undefined : navigator.language,
        LANGUAGE,
        35,
      ),
    ),
  };
}

type UserAgentData = {
  brands?: { brand: string; version: string }[];
  mobile?: boolean;
  platform?: string;
  getHighEntropyValues?: (
    hints: string[],
  ) => Promise<{ platformVersion?: string }>;
};

const majorOf = (version: string | undefined) =>
  fits(/^\d+/.exec(version ?? "")?.[0], MAJOR, 6);

/**
 * The operating system's major version from Chromium's client hints. Windows says its own
 * numbering: a platform version of 13 or more is Windows 11, 1 to 10 is Windows 10
 * (https://learn.microsoft.com/microsoft-edge/web-platform/how-to-detect-win11).
 */
function osVersionFromHints(os: string | undefined, platformVersion: string) {
  const major = majorOf(platformVersion);
  if (major === undefined) return undefined;
  if (os === "Windows") {
    const number = Number(major);
    return number >= 13 ? "11" : number >= 1 ? "10" : undefined;
  }
  return major === "0" ? undefined : major;
}

async function readDevice(): Promise<Device> {
  if (typeof navigator === "undefined") return {};
  const hints = (navigator as Navigator & { userAgentData?: UserAgentData })
    .userAgentData;
  const { default: Bowser } = await import("bowser");
  const parsed = Bowser.parse(
    navigator.userAgent,
    hints?.brands ? { brands: hints.brands } : undefined,
  );
  const osName = fits(parsed.os.name, NAME, 64);
  let osVersion: string | undefined;
  if (hints?.getHighEntropyValues) {
    try {
      const { platformVersion } = await hints.getHighEntropyValues([
        "platformVersion",
      ]);
      if (platformVersion)
        osVersion = osVersionFromHints(osName, platformVersion);
    } catch {
      // The browser would not say.
    }
  } else if (osName === "iOS" || osName === "Android") {
    // Only these keep a true version in the string.
    osVersion = majorOf(parsed.os.version);
  }
  return {
    ...only("browserName", fits(parsed.browser.name, NAME, 64)),
    ...only("browserVersion", majorOf(parsed.browser.version)),
    ...only("osName", osName),
    ...only("osVersion", osVersion),
  };
}

let device: Promise<Device> | null = null;

/** The browser and the operating system, read once a page and kept. Never rejects. */
export function deviceContext(): Promise<Device> {
  device ??= readDevice().catch(() => ({}));
  return device;
}
