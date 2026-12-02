import { appKey } from "@openbot/shared/audit-filters";
import type * as React from "react";
import { useState } from "react";
import githubLogo from "@/assets/brands/github.svg";
import notionLogo from "@/assets/brands/notion.svg";
import { IconBrandGoogleDrive, IconPlug } from "@/components/icons";
import { cn } from "@/lib/utils";

/**
 * ON A WHITE TILE IN DARK MODE, BECAUSE SOME MARKS DISAPPEAR WITHOUT ONE. GitHub's mark is black,
 * and on the dark page it all but vanished. A vendor's artwork is never recoloured, so dark mode
 * gives every mark a white tile instead: the same rule the framework marks follow
 * (`agents/harness-mark.tsx`). Every mark reads on white.
 */
export const LOGO_TILE = "rounded-sm dark:bg-white dark:p-0.5";

const vendorMarks = new Map([["googledrive", IconBrandGoogleDrive]]);

export function appVendorMark(id: string) {
  return vendorMarks.get(appKey(id));
}

export function appVendorLogo(id: string): string | undefined {
  return appKey(id) === "notion" ? notionLogo : undefined;
}

/**
 * GitHub's mark for its account tile and page, bundled like Notion's, so it is the same in every
 * organization and loads nothing from outside. Slack has none bundled yet: its tile keeps its own
 * icon, which a logo address loaded from the directory left blank in WebKit.
 */
export function identityVendorLogo(
  provider: "github" | "slack",
): string | undefined {
  return provider === "github" ? githubLogo : undefined;
}

/**
 * An app's logo, or its initial where it has none.
 *
 * The initial rather than a generic plug because a list of apps that all show the same plug is a
 * column of identical tiles, which tells nobody anything; "T" and "G" at least tell Todoist from
 * GitHub at a glance. The plug is left only for a caller with no name to take an initial from.
 */
export function PluginLogo({
  logo,
  name,
  fallback,
}: {
  logo?: string | null;
  name?: string;
  /** Drawn instead of the initial when there is no logo or it fails: a vendor's own icon. */
  fallback?: React.ReactNode;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  if (!logo || failedUrl === logo) {
    if (fallback) return fallback;
    return name ? <AppInitial name={name} /> : <IconPlug className="size-4" />;
  }

  return (
    <img
      alt=""
      src={logo}
      className={cn("size-6 object-contain", LOGO_TILE)}
      referrerPolicy="no-referrer"
      // Eager: in WebKit a lazy logo sometimes never starts loading and fires no error, so the
      // tile stayed blank and the fallback never ran. A 24px mark gains nothing from waiting.
      loading="eager"
      onError={() => setFailedUrl(logo)}
    />
  );
}

/** The first letter of an app's name, drawn where its logo would go. Hidden from screen readers: the row's title already says the name. */
export function AppInitial({ name }: { name: string }) {
  const initial = name.trim().charAt(0).toUpperCase();
  return (
    <span aria-hidden className="font-medium text-sm leading-none">
      {initial || "?"}
    </span>
  );
}
