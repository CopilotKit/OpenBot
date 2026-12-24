import { useRouter } from "@tanstack/react-router";
import { useEffect } from "react";
import { onSignedOutFound } from "@/lib/auth/session-check";

/**
 * Found out, while the app is open, that nobody is signed in any more (lib/auth/session-check.ts):
 * the signed-in gate runs again (`_authed`), and does what it does on a load. The sign-in screen,
 * bringing the person back to this page; inside OpenBot Desktop, Desktop's own renewal; embedded,
 * the host's. Draws nothing.
 */
export function SignedOutWatch() {
  const router = useRouter();
  useEffect(
    () =>
      onSignedOutFound(() => {
        void router.invalidate();
      }),
    [router],
  );
  return null;
}
