import { router } from "expo-router";
import { useEffect } from "react";
import { backToHome } from "../src/link-company";

/**
 * openbotmobile://signed-out: where OpenBot's signed-out page sends the browser once a sign-out on Android has ended
 * its session there (../src/auth.ts `endBrowserSession`). The browser's session reads it itself, and the person is
 * already signed out. This screen is only for an address that opens the app outside that session, so it leaves for
 * Home, which shows the sign-in screen, and keeps no second Home behind.
 */
export default function SignedOut() {
  useEffect(() => {
    backToHome(router);
  }, []);
  return null;
}
