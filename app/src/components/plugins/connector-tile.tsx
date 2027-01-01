import type * as React from "react";
import { type BundledMark, PluginLogo } from "@/components/plugins/plugin-logo";
import { cn } from "@/lib/utils";

/*
 * ONE BOX A CONNECTOR'S MARK SITS IN, IN THE NEW DESIGN, so every name starts in the same place.
 * Which mark (the server's logo, else the one the app ships for the service, else the initial) is
 * PluginLogo's to find, for every caller. This holds only the box: the initial was bare text of its
 * own width, so on a list beside real marks the names started further left; here every mark is
 * centred in a box of one size.
 *
 * Two looks, as the design draws them: `tile` is the app tile of the Settings lists and a
 * connector's account row (`.brandTile`: 37px, the page's pale fill, the scheme's corner, and a
 * 21px mark, `#globalSettings .brandTile .icon`); `glyph` is the bare 17px mark of a Bot settings
 * row (`.wRow > .icon`) and of New Bot's switches. The tile drew PluginLogo's own 24px mark, so the
 * same logo was 24px on a Bot's lists and 21px on Connectors.
 */
export function ConnectorTile({
  appId,
  logo,
  name,
  fallback,
  look = "tile",
  className,
}: {
  /** The app's id or key: what finds the mark bundled for its service when the server has no logo. */
  appId: string;
  logo: string | BundledMark | null | undefined;
  name: string;
  /** Drawn where no mark is found, instead of the initial: a vendor's own icon. */
  fallback?: React.ReactNode;
  look?: "tile" | "glyph";
  className?: string;
}) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center",
        look === "tile"
          ? "size-9.25 rounded-lg bg-page-pale [&>img]:size-5.25 [&>svg]:size-5.25"
          : "size-4.25 [&>img]:size-4.25 [&>span]:text-xs [&>svg]:size-4.25",
        className,
      )}
      data-connector-tile={look}
    >
      <PluginLogo appId={appId} fallback={fallback} logo={logo} name={name} />
    </span>
  );
}
