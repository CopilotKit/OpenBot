import { type ComponentType, type ReactNode, useState } from "react";
import { View } from "react-native";
import type { AppearanceChoice } from "../appearance";
import { Text } from "../components";
import { AccountHeading } from "./account-list";
import { AppearanceRow } from "./appearance-row";
import { HelpList } from "./help-list";

type PartProps = { only?: string; title: string; children: ReactNode };

/**
 * Account's Appearance and Help, in the new design, for the development gallery (app/gallery.tsx): Appearance with
 * each choice picked (here a sample's own: picking one doesn't change the app's theme; the gallery's own button does),
 * and Help on OpenBot Cloud, with the desktop app, and on a company's own OpenBot, without it.
 */
export function AppearanceHelpGallery({
  only,
  Part,
}: {
  only?: string;
  Part: ComponentType<PartProps>;
}) {
  const [picked, setPicked] = useState<AppearanceChoice>("dark");
  const none = () => {};
  return (
    <>
      <Part only={only} title="Appearance (new design)">
        <View className="-mx-4">
          <AccountHeading title="Preferences" />
          <AppearanceRow value={picked} onChange={setPicked} />
          <AppearanceRow value="light" onChange={none} />
          <AppearanceRow value="system" onChange={none} />
        </View>
      </Part>
      <Part only={only} title="Help (new design)">
        <View className="-mx-4">
          <Text variant="caption" tone="muted" className="px-4 pb-1">
            OpenBot Cloud
          </Text>
          <HelpList
            desktopApp
            version="OpenBot Mobile v1.5.0, build 1.5.0 (412)"
            server="app.open.bot"
            onAskBot={none}
            onDesktopApp={none}
          />
          <Text variant="caption" tone="muted" className="px-4 pt-6 pb-1">
            A company's own OpenBot
          </Text>
          <HelpList
            desktopApp={false}
            version="OpenBot Mobile v1.5.0, build 1.5.0 (412)"
            server="openbot.example.com"
            onAskBot={none}
            onDesktopApp={none}
          />
        </View>
      </Part>
    </>
  );
}
