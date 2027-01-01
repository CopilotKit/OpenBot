import { PluginLogo } from "@/components/plugins/plugin-logo";
import { ItemMedia } from "@/components/ui/item";

/**
 * An app's mark in the directory, in the row's icon box (`ItemMedia`, 32px), so a list of third
 * parties has a fixed left edge whether an app shows a mark or its initial.
 *
 * WHICH MARK IS `PluginLogo`'s, as on every other screen: the broker's logo, else the mark the app
 * ships for the service (by its key, else its name), else the initial. Browse drew the broker's logo
 * or the initial itself, so an app the broker had no logo for showed a letter here and its own mark
 * everywhere else, and a logo that failed to load went straight to the letter.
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
    <ItemMedia variant="icon">
      <PluginLogo appId={appId} logo={logo} name={name} />
    </ItemMedia>
  );
}
