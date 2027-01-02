import { Linking } from "react-native";
import { authClient, serverUrl } from "./auth";
import { queries } from "./queries";
import { useLoad } from "./use-load";
import { webAppOrigin, webAppPage } from "./web-app-page";

/**
 * Opens the web app's page at a path in the phone's browser: on the address people open this OpenBot at, in the
 * organization the person works in here (./web-app-page.ts). The one way the phone opens a page of the web app, so
 * every row and button that hands a job to OpenBot in a browser lands on the same OpenBot, in the same organization.
 */
export function useOpenWebPage(): (path: string) => void {
  const { data: session } = authClient.useSession();
  const signedIn = Boolean(session);
  const appUrl = useLoad(queries.deployment(), signedIn).data?.appUrl;
  const organizationId = useLoad(queries.organizations(), signedIn).data
    ?.currentId;
  return (path) =>
    void Linking.openURL(
      webAppPage(webAppOrigin(appUrl, serverUrl), path, organizationId),
    ).catch(() => {});
}
