import { appKey } from "@openbot/shared/audit-filters";
import type * as React from "react";
import { useState } from "react";
import notionLogo from "@/assets/brands/notion.svg";
import { ChatIcon, IconBrandGoogleDrive, IconPlug } from "@/components/icons";
import { brandMark } from "@/components/onboarding/brand-marks";
import { type OwnApp, ownApp } from "@/lib/plugins/own-apps";
import { cn } from "@/lib/utils";

/**
 * ON A WHITE TILE IN DARK MODE, BECAUSE SOME MARKS DISAPPEAR WITHOUT ONE. A logo loaded from an
 * address is a picture with its colors baked in, and a black one all but vanished on the dark page.
 * A vendor's artwork is never recoloured, so dark mode gives every loaded mark a white tile instead:
 * the same rule the framework marks follow (`agents/harness-mark.tsx`). Every mark reads on white.
 * A mark bundled in the code (`BundledMark`) takes `currentColor` and needs no tile.
 */
export const LOGO_TILE = "rounded-sm dark:bg-white dark:p-0.5";

const vendorMarks = new Map([["googledrive", IconBrandGoogleDrive]]);

/*
 * Not exported: a screen that picked its own mark from these (its logo, else Notion's, else an
 * initial) skipped the server's logo and the other bundled marks, and drew its own order. Every
 * screen asks `PluginLogo`, with the app's key and name.
 */
function appVendorMark(id: string) {
  return vendorMarks.get(appKey(id));
}

function appVendorLogo(id: string): string | undefined {
  return appKey(id) === "notion" ? notionLogo : undefined;
}

/**
 * A mark drawn in the code rather than loaded as a picture: an SVG that takes `currentColor`, so it
 * follows light and dark, a skin and a customer's theme, and needs no white tile.
 */
export type BundledMark = React.ComponentType<{ className?: string }>;

/**
 * THE APPS OPENBOT RUNS ITSELF DREW A BARE LETTER. Routines and OpenBot settings have no logo from
 * the server (`logo: null`, on purpose: nothing to load), so a Bot's Plugins page drew "R" and "O"
 * among vendors' marks. Each draws the glyph the design gives its feature everywhere else (the
 * prototype's `Repeat` for Routines, `Settings02` for settings, as the app's own menus draw them),
 * not OpenBot's orb, which would read as a Bot. Typed by `OwnApp`, so a new one with no mark here
 * doesn't compile.
 */
const OWN_APP_MARKS: Record<OwnApp, BundledMark> = {
  routines: ChatIcon.routines,
  "openbot-settings": ChatIcon.globalSettings,
};

/**
 * GitHub's Invertocat, from GitHub_Logos.zip at https://brand.github.com/foundations/logo, drawn
 * in `currentColor`. It was a black picture on a white tile in dark mode; as a shape it takes the
 * tile's own text color in either theme, as every other glyph on these tiles does.
 */
export function GithubMark({ className }: { className?: string }) {
  return (
    <svg
      aria-hidden="true"
      className={className}
      data-slot="github-mark"
      fill="currentColor"
      viewBox="0 0 98 96"
      xmlns="http://www.w3.org/2000/svg"
    >
      <path d="M41.4395 69.3848C28.8066 67.8535 19.9062 58.7617 19.9062 46.9902C19.9062 42.2051 21.6289 37.0371 24.5 33.5918C23.2559 30.4336 23.4473 23.7344 24.8828 20.959C28.7109 20.4805 33.8789 22.4902 36.9414 25.2656C40.5781 24.1172 44.4062 23.543 49.0957 23.543C53.7852 23.543 57.6133 24.1172 61.0586 25.1699C64.0254 22.4902 69.2891 20.4805 73.1172 20.959C74.457 23.543 74.6484 30.2422 73.4043 33.4961C76.4668 37.1328 78.0937 42.0137 78.0937 46.9902C78.0937 58.7617 69.1934 67.6621 56.3691 69.2891C59.623 71.3945 61.8242 75.9883 61.8242 81.252L61.8242 91.2051C61.8242 94.0762 64.2168 95.7031 67.0879 94.5547C84.4102 87.9512 98 70.6289 98 49.1914C98 22.1074 75.9883 6.69539e-07 48.9043 4.309e-07C21.8203 1.92261e-07 -1.9479e-07 22.1074 -4.3343e-07 49.1914C-6.20631e-07 70.4375 13.4941 88.0469 31.6777 94.6504C34.2617 95.6074 36.75 93.8848 36.75 91.3008L36.75 83.6445C35.4102 84.2188 33.6875 84.6016 32.1562 84.6016C25.8398 84.6016 22.1074 81.1563 19.4277 74.7441C18.375 72.1602 17.2266 70.6289 15.0254 70.3418C13.877 70.2461 13.4941 69.7676 13.4941 69.1934C13.4941 68.0449 15.4082 67.1836 17.3223 67.1836C20.0977 67.1836 22.4902 68.9063 24.9785 72.4473C26.8926 75.2227 28.9023 76.4668 31.2949 76.4668C33.6875 76.4668 35.2187 75.6055 37.4199 73.4043C39.0469 71.7773 40.291 70.3418 41.4395 69.3848Z" />
    </svg>
  );
}

/**
 * GitHub's mark for its account tile and page, bundled, so it is the same in every organization and
 * loads nothing from outside. Slack's is the one the app ships (`brand-marks.ts`), which `PluginLogo`
 * finds by the key or name; a logo address loaded from the directory had left its tile blank in
 * WebKit.
 */
export function identityVendorLogo(
  provider: "github" | "slack",
): BundledMark | undefined {
  return provider === "github" ? GithubMark : undefined;
}

/**
 * The mark the app ships for a service, found by its id or key, else by its name: an app OpenBot
 * runs itself (by its exact key), one of the ten most used services' own marks (onboarding's
 * `brand-marks.ts`), else Notion's or Google Drive's.
 */
function bundledAppMark(
  appId: string | null | undefined,
  name: string,
): string | BundledMark | undefined {
  const own = ownApp(appId);
  if (own) return OWN_APP_MARKS[own];
  return (
    brandMark({ key: appId ?? "", title: name }) ??
    (appId ? (appVendorLogo(appId) ?? appVendorMark(appId)) : undefined)
  );
}

/**
 * An app's logo, or its initial where it has none. The logo is an address to load, or a mark
 * bundled in the code (`BundledMark`), which draws in the text color with no tile.
 *
 * WHERE THE SERVER HAS NO LOGO, THE MARK THE APP SHIPS. The server keeps a logo for an app added
 * from the directory, and none for OpenBot's own catalogue (Notion added from the catalogue, Linear,
 * Exa...), so every list that drew only the server's logo showed a column of letters, even for the
 * services whose marks ship with the app. So the order is: the server's logo, then the bundled mark
 * for the service (by `appId`, else by `name`), then the caller's `fallback`, then the initial. A
 * loaded logo that fails to load moves on down the same order.
 *
 * The initial rather than a generic plug because a list of apps that all show the same plug is a
 * column of identical tiles, which tells nobody anything; "T" and "G" at least tell Todoist from
 * GitHub at a glance. The plug is left only for an empty name.
 *
 * THE NAME AND THE KEY ARE REQUIRED. Four screens (New Bot, a Bot's access, and two chat cards)
 * passed the server's logo alone, so the bundled mark was never found and they drew a plug where
 * every other screen drew the vendor's mark. Leaving either out is now a type error: `appId` is
 * `undefined` only where the caller has no key at all.
 */
export function PluginLogo({
  logo,
  name,
  appId,
  fallback,
  frame = (mark) => mark,
}: {
  logo?: string | BundledMark | null;
  /** The app's name: finds its bundled mark by name, and gives the initial where it has none. */
  name: string;
  /** The app's id or key, to find its bundled mark where the server has no logo. */
  appId: string | null | undefined;
  /** Drawn instead of the initial when there is no logo or it fails: a vendor's own icon. */
  fallback?: React.ReactNode;
  /**
   * The box the mark is drawn in, told whether it is a picture: Add connector draws a picture
   * full-bleed and a glyph or an initial on a tile (`DirectoryMark`). The mark itself is still
   * picked here, in the one order, and moves on down it when a picture fails to load.
   */
  frame?: (mark: React.ReactNode, picture: boolean) => React.ReactNode;
}) {
  const [failed, setFailed] = useState<readonly string[]>([]);
  const shown = [logo, bundledAppMark(appId, name)].find(
    (mark) => !!mark && !(typeof mark === "string" && failed.includes(mark)),
  );
  if (!shown) {
    if (fallback) return frame(fallback, false);
    return frame(
      name ? <AppInitial name={name} /> : <IconPlug className="size-4" />,
      false,
    );
  }
  // A component, not an address: a function, or a `forwardRef` icon, which is an object. Testing
  // for a function alone sent the icons to `<img src>` as "[object Object]".
  if (typeof shown !== "string") {
    const Mark = shown;
    return frame(<Mark className="size-5" />, false);
  }

  return frame(
    <img
      alt=""
      src={shown}
      className={cn("size-6 object-contain", LOGO_TILE)}
      referrerPolicy="no-referrer"
      // Eager: in WebKit a lazy logo sometimes never starts loading and fires no error, so the
      // tile stayed blank and the fallback never ran. A 24px mark gains nothing from waiting.
      loading="eager"
      onError={() => setFailed((was) => [...was, shown])}
    />,
    true,
  );
}

/**
 * The first letter of an app's name, drawn where its logo would go. Hidden from screen readers: the
 * row's title already says the name. Only `PluginLogo` draws it, last, once no mark is found.
 */
function AppInitial({ name }: { name: string }) {
  const initial = name.trim().charAt(0).toUpperCase();
  return (
    <span aria-hidden className="font-medium text-sm leading-none">
      {initial || "?"}
    </span>
  );
}
