import { type DesktopUsageData, invokeDesktop } from "@/lib/desktop/queries";
import { desktopShell } from "@/lib/desktop/shell";

/**
 * WHETHER THIS LOAD OF THE APP IS COUNTED WITH THE USAGE PIXEL, AND COUNTING IT.
 *
 * Every OpenBot counts it, as it sends the rest of its usage data: OpenBot Cloud and OpenBot Desktop
 * always, and an OpenBot a company runs itself unless its admin turned usage data off
 * (`OPENBOT_PRODUCT_TELEMETRY=0`, `DO_NOT_TRACK` or `COPILOTKIT_TELEMETRY_DISABLED`). The server
 * decides (`usagePixel` on the deployment answer), never this page. False, an older server that
 * says nothing, or an answer not read, and nothing is loaded: the pixel's own file (`./scarf`, the
 * only one naming Scarf) is never fetched, and no request goes to Scarf.
 *
 * Where it is true, the same rule as open.bot's own pixel (CopilotKit/openbot.co #128), so the app
 * and the site behave the same:
 *  - never in a GDPR region (the EU and EEA, the UK, Switzerland), nor where the region is unknown;
 *  - never where the browser sends Global Privacy Control;
 *  - and inside OpenBot Desktop's window, Desktop's own answer (`usage_data`), off unless it says
 *    usage data is sent. A release build of Desktop always says so; an older Desktop answers by its
 *    own switch.
 *
 * The region comes from the computer's time zone. open.bot reads its host's country headers; an app
 * on a person's own computer has none, and asking a lookup service would itself be a request to a
 * third party. A zone that can't be read, or one no country uses (UTC), is treated as GDPR, as
 * open.bot treats an unknown country.
 *
 * Once per load of the app, however often it is asked. Never throws.
 */

/** What the page reads, kept here so a test can stand in for the browser and Desktop. */
export const usagePixelDeps = {
  inDesktop: (): boolean => desktopShell() !== null,
  usageData: (): Promise<DesktopUsageData> =>
    invokeDesktop<DesktopUsageData>("usage_data"),
  timeZone: (): string | undefined => {
    try {
      return Intl.DateTimeFormat().resolvedOptions().timeZone;
    } catch {
      return undefined;
    }
  },
  globalPrivacyControl: (): boolean =>
    (navigator as Navigator & { globalPrivacyControl?: boolean })
      .globalPrivacyControl === true,
  /** The pixel's own file, fetched only here, only when everything above allows it. */
  load: () => import("./scarf"),
  /** Another pixel id, for a test; absent, the app's own. */
  pixelId: undefined as string | undefined,
};

/**
 * Time zones of the GDPR's reach: every `Europe/` zone (the EU and EEA, the UK and Switzerland among
 * them, and a few beside them, which are kept out too rather than guessed at), and the EU's and
 * EEA's own zones elsewhere: the Atlantic islands, Cyprus, Svalbard, Ceuta and the outermost regions.
 */
const GDPR_ZONES = new Set([
  "Africa/Ceuta",
  "America/Cayenne",
  "America/Guadeloupe",
  "America/Marigot",
  "America/Martinique",
  "America/St_Barthelemy",
  "Arctic/Longyearbyen",
  "Asia/Famagusta",
  "Asia/Nicosia",
  "Atlantic/Azores",
  "Atlantic/Canary",
  "Atlantic/Faeroe",
  "Atlantic/Faroe",
  "Atlantic/Madeira",
  "Atlantic/Reykjavik",
  "Indian/Mayotte",
  "Indian/Reunion",
  "CET",
  "EET",
  "Eire",
  "GB",
  "GB-Eire",
  "Iceland",
  "MET",
  "Poland",
  "Portugal",
  "WET",
]);

/**
 * Whether a time zone may be in the GDPR's reach, as far as this page can tell: true for its zones,
 * and for a zone that is missing or names no place (UTC, Etc/…).
 */
export function gdprZone(zone: string | undefined): boolean {
  if (!zone) return true;
  if (zone.startsWith("Europe/")) return true;
  if (GDPR_ZONES.has(zone)) return true;
  // A zone with no place: UTC, GMT, Etc/GMT+1, Universal, Zulu.
  if (!zone.includes("/") || zone.startsWith("Etc/")) return true;
  return false;
}

/** Whether this load may be counted, given the server's answer. */
async function allowed(usagePixel: boolean | undefined): Promise<boolean> {
  if (usagePixel !== true) return false;
  if (usagePixelDeps.globalPrivacyControl()) return false;
  if (gdprZone(usagePixelDeps.timeZone())) return false;
  if (usagePixelDeps.inDesktop()) {
    try {
      return (await usagePixelDeps.usageData()).shared === true;
    } catch {
      // A Desktop that can't say (an older one, a refusal) is not sharing, as far as this page knows.
      return false;
    }
  }
  return true;
}

let once: Promise<void> | null = null;

/**
 * Count this load of the app, once, where the server says `usagePixel` and the person allows it.
 * Resolves once it is sent or decided against; never throws.
 */
export function countAppLoad(usagePixel: boolean | undefined): Promise<void> {
  once ??= (async () => {
    try {
      if (!(await allowed(usagePixel))) return;
      const { sendAppLoad } = await usagePixelDeps.load();
      sendAppLoad(usagePixelDeps.pixelId);
    } catch {
      // Counting a load never gets in a person's way.
    }
  })();
  return once;
}
