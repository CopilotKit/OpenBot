import { brandMark } from "@/components/onboarding/brand-marks";
import {
  appVendorLogo,
  appVendorMark,
  PluginLogo,
} from "@/components/plugins/plugin-logo";
import { cn } from "@/lib/utils";

/*
 * ONE PLACE A CONNECTOR'S MARK IS DRAWN IN THE NEW DESIGN, so every row shows the same mark for the
 * same service and every name starts in the same place.
 *
 * WHY A LETTER SHOWED. A row handed PluginLogo only the server's logo. The server keeps a logo for an
 * app added from the directory, and none for OpenBot's own catalogue (Exa Search, Firecrawl, Notion
 * added from the catalogue...), so those rows drew the app's initial, or a plug where no name was
 * passed, even for the ten most used services, whose marks ship in the app (onboarding's
 * `brand-marks.ts`, made for the same column of letters). And the initial was bare text of its own
 * width, so on a list beside real marks the names started further left. Now every mark goes through
 * here: the server's logo, else the mark bundled for that service, else the initial, always centred
 * in a box of one size. A catalogue service outside the ten (Exa, Firecrawl) still shows its
 * initial until the server's catalogue carries a logo for it.
 *
 * Two looks, as the design draws them: `tile` is the app tile of the Settings lists and a
 * connector's account row (`.brandTile`: 37px, the page's pale fill, the scheme's corner); `glyph`
 * is the bare 17px mark of a Bot settings row (`.wRow > .icon`) and of New Bot's switches.
 */
export function ConnectorTile({
  appId,
  logo,
  name,
  look = "tile",
  className,
}: {
  /** The app's id or key: what finds the mark bundled for its service when the server has no logo. */
  appId: string;
  logo: string | null | undefined;
  name: string;
  look?: "tile" | "glyph";
  className?: string;
}) {
  const mark =
    logo ||
    brandMark({ key: appId, title: name }) ||
    appVendorLogo(appId) ||
    appVendorMark(appId) ||
    null;
  return (
    <span
      aria-hidden="true"
      className={cn(
        "flex shrink-0 items-center justify-center",
        look === "tile"
          ? "size-9.25 rounded-lg bg-page-pale"
          : "size-4.25 [&>img]:size-4.25 [&>span]:text-xs [&>svg]:size-4.25",
        className,
      )}
      data-connector-tile={look}
    >
      <PluginLogo logo={mark} name={name} />
    </span>
  );
}
