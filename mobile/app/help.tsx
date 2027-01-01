import { Redirect, router } from "expo-router";
import { Linking } from "react-native";
import { DESKTOP_DOWNLOAD_URL } from "../src/account/help-links";
import { HelpList } from "../src/account/help-list";
import { authClient, serverUrl } from "../src/auth";
import { ScrollScreen } from "../src/components";
import { queries } from "../src/queries";
import { redesignOffer } from "../src/redesign";
import { VERSION_LINE } from "../src/share-details";
import { HOME_HREF } from "../src/tabs-model";
import { useLoad } from "../src/use-load";

/**
 * Help, in the new design, opened from Account (../src/account/help-list.tsx says what it holds). Without the new
 * design there is no Help: its address goes to the tabs, once this OpenBot has said so.
 */
export default function Help() {
  const { data: session } = authClient.useSession();
  const deployment = useLoad(queries.deployment(), Boolean(session));
  if (deployment.data && !redesignOffer(deployment.data).on)
    return <Redirect href="/" />;
  return (
    <ScrollScreen className="gap-0 px-0 pt-2">
      <HelpList
        desktopApp={deployment.data?.hostedSignIn === true}
        version={VERSION_LINE}
        server={serverUrl.replace(/^https?:\/\//, "").replace(/\/$/, "")}
        onAskBot={() => router.push(HOME_HREF)}
        onDesktopApp={() =>
          void Linking.openURL(DESKTOP_DOWNLOAD_URL).catch(() => {})
        }
      />
    </ScrollScreen>
  );
}
