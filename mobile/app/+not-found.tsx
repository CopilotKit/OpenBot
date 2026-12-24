import { Redirect } from "expo-router";

/**
 * An address the app has no screen for (an old link, a mistyped one, a notification for something since renamed):
 * Home, never a dead end. Expo Router's own page would say "Unmatched Route" with a list of the app's routes.
 */
export default function NotFound() {
  return <Redirect href="/" />;
}
