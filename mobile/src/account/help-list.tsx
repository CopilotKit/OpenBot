import { View } from "react-native";
import { Icon, Text } from "../components";
import {
  IconDeviceDesktopDown,
  IconInfoCircle,
  IconMessageQuestion,
} from "../icons";
import { AccountHeading, AccountRow } from "./account-list";

/**
 * Help, opened from Account in the new design: the web app's Help, the phone's way (the design's Help page, its
 * About at the foot).
 *
 * - Ask a Bot opens Home, to ask any of the person's Bots. A Bot answers "how do I…" about OpenBot from the screen
 *   guide and OpenBot's docs, step by step, and can do most of it for the person: that is OpenBot's help, on every
 *   app, for built-in and connected Bots alike.
 * - Get the desktop app opens the download page in the browser, on OpenBot Cloud only, where the web app offers it
 *   too. An OpenBot a company runs itself gives its people their apps its own way.
 * - About: which OpenBot Mobile this is and which OpenBot it is signed in to, held to copy into a report.
 *
 * Report a problem stays on Account itself, where it was. What only a computer has (troubleshooting logs, keyboard
 * shortcuts) stays on the web app.
 */
export function HelpList({
  desktopApp,
  version,
  server,
  onAskBot,
  onDesktopApp,
}: {
  /** OpenBot Cloud: the download page is offered. */
  desktopApp: boolean;
  version: string;
  server: string;
  onAskBot: () => void;
  onDesktopApp: () => void;
}) {
  return (
    <View>
      <AccountRow
        icon={IconMessageQuestion}
        title="Ask a Bot"
        value="Your Bots can show you how anything in OpenBot works."
        onPress={onAskBot}
      />
      {desktopApp ? (
        <AccountRow
          icon={IconDeviceDesktopDown}
          title="Get the desktop app"
          value="For Mac and Windows"
          chevron={false}
          onPress={onDesktopApp}
        />
      ) : null}
      <AccountHeading title="About" />
      <View className="min-h-16 flex-row items-center gap-[11px] px-[21px] py-2">
        <Icon
          icon={IconInfoCircle}
          size={17}
          strokeWidth={1.75}
          color="accent-foreground"
        />
        <View className="flex-1">
          <Text
            selectable
            className="text-[15px] leading-[22px] tracking-[-0.2px] tabular-nums"
          >
            {version}
          </Text>
          <Text
            tone="muted"
            selectable
            className="text-[13px] leading-[19px]"
          >
            {`Signed in to ${server}`}
          </Text>
        </View>
      </View>
    </View>
  );
}
