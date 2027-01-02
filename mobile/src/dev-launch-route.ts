/**
 * Where a development build opens when it is launched with `-openbotDevRoute <path>`, for the headless simulator
 * checks: `xcrun simctl launch <device> <app> --initialUrl <Metro> -openbotDevRoute "/gallery?only=Inbox"`. Opening a
 * link instead (`simctl openurl`) makes iOS ask "Open in OpenBot?", which nothing headless can answer, so a check
 * starts the app straight on the screen it looks at. iOS puts a `-key value` launch argument in the app's settings
 * (NSUserDefaults' argument domain), which React Native's `Settings` reads.
 *
 * Development builds only, on iOS only: a store build never reads it.
 */
import { router, usePathname, useRootNavigationState } from "expo-router";
import { useEffect, useRef } from "react";
import { Platform, Settings } from "react-native";
import { DEV_ROUTE_ARGUMENT, devRouteFrom } from "./dev-route";

/** The path this development build was launched at. */
function launchedAt(): string | null {
  if (!__DEV__ || Platform.OS !== "ios") return null;
  return devRouteFrom(Settings.get(DEV_ROUTE_ARGUMENT));
}

/**
 * Opens the path the build was launched at, once, when the screens are ready. The app's own first move (a signed-out
 * start goes to sign-in) lands first, so the path opens over the first screen after the root one: pushed any sooner,
 * the sign-in redirect replaced it. The checks run signed out, against a server address nothing answers.
 */
export function useDevLaunchRoute(ready: boolean) {
  const navigation = useRootNavigationState();
  const pathname = usePathname();
  const opened = useRef(false);
  useEffect(() => {
    if (opened.current || !ready || !navigation?.key || pathname === "/")
      return;
    opened.current = true;
    const path = launchedAt();
    if (path) router.push(path as never);
  }, [ready, navigation?.key, pathname]);
}
