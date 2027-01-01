import { useState } from "react";
import { AppInitial, LOGO_TILE } from "@/components/plugins/plugin-logo";
import { ItemMedia } from "@/components/ui/item";

/**
 * An app's mark in the directory: the vendor's own where the broker supplies one, and its initial
 * where it does not, so a list of third parties still has a fixed left edge. A logo that fails to
 * load falls back to the initial too, as the Apps page's `PluginLogo` does: a broken image in the
 * row looked like the screen had failed.
 *
 * Its own file so a chat card that lists connectors (`find_connectors`) draws the same mark, at the
 * same size, as Add connector's rows, without loading the whole directory screen.
 */
export function DirectoryMark({
  logo,
  name,
}: {
  logo: string | null | undefined;
  name: string;
}) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const shown = logo && failedUrl !== logo ? logo : null;
  return (
    <ItemMedia
      variant={shown ? "image" : "icon"}
      className={shown ? LOGO_TILE : undefined}
    >
      {shown ? (
        <img alt="" src={shown} onError={() => setFailedUrl(shown)} />
      ) : (
        <AppInitial name={name} />
      )}
    </ItemMedia>
  );
}
