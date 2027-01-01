import { PluginLogo } from "@/components/plugins/plugin-logo";
import { ItemMedia } from "@/components/ui/item";

/**
 * An app's mark in the directory: a picture full-bleed in the row's image box, and a glyph or the
 * initial in its icon box, so a list of third parties has a fixed left edge either way.
 *
 * WHICH MARK IS `PluginLogo`'s, as on every other screen: the broker's logo, else the mark the app
 * ships for the service (by its key, else its name), else the initial. Browse drew the broker's logo
 * or the initial itself, so an app the broker had no logo for showed a letter here and its own mark
 * everywhere else, and a logo that failed to load went straight to the letter. Only the box is
 * drawn here (`frame`), and it follows what PluginLogo ends up drawing.
 *
 * Its own file so a chat card that lists connectors (`find_connectors`) draws the same mark, at the
 * same size, as Add connector's rows, without loading the whole directory screen.
 */
export function DirectoryMark({
  appId,
  logo,
  name,
}: {
  /** The entry's id or key, to find the mark the app ships where the broker has no logo. */
  appId: string;
  logo: string | null | undefined;
  name: string;
}) {
  return (
    <PluginLogo
      appId={appId}
      frame={(mark, picture) => (
        <ItemMedia variant={picture ? "image" : "icon"}>{mark}</ItemMedia>
      )}
      logo={logo}
      name={name}
    />
  );
}
