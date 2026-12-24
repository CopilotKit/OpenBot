import { useEffect, useState } from "react";
import { AppFrameSkeleton } from "@/components/layout/app-frame-skeleton";
import { buttonVariants } from "@/components/ui/button";
import { finishWindowSignIn } from "@/lib/auth/window-session";
import { tellDesktopSignInFailed } from "@/lib/desktop/window-sign-in";

/** What the page says when the window's sign-in didn't finish. */
export const WINDOW_SIGN_IN_FAILED_TITLE = "Couldn't sign in";
export const WINDOW_SIGN_IN_FAILED_LINE =
  "The sign-in didn't finish. Try again.";

/**
 * Where OpenBot Desktop brings its window once the person signed in in their own browser
 * (`/desktop/signed-in`). It swaps the one-time code for this window's session cookie and goes on to
 * the page the sign-in was for (`lib/auth/window-session.ts`).
 *
 * While it does, it draws what the signed-in gate draws while its checks run (`AppFrameSkeleton`):
 * the app's empty frame for somebody who was signed in here before, else nothing. Signed in, it tells
 * Desktop before going on (`finishWindowSignIn`). When the sign-in didn't finish it tells Desktop,
 * which shows its own connect screen and says why. Until then, or in
 * a browser, it says so in the frame `/desktop-return` and `OpenFromApp` use, with the way to sign in
 * again.
 */
export function WindowSignedIn() {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    void finishWindowSignIn().then(async (answer) => {
      if (answer.signedIn) return;
      await tellDesktopSignInFailed(answer.reason);
      if (current) setFailed(true);
    });
    return () => {
      current = false;
    };
  }, []);

  if (!failed) return <AppFrameSkeleton />;
  return (
    <main className="grid min-h-svh place-items-center bg-background p-6 text-foreground">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-balance font-medium text-2xl tracking-tight">
          {WINDOW_SIGN_IN_FAILED_TITLE}
        </h1>
        <p className="text-balance text-sm text-muted-foreground" role="alert">
          {WINDOW_SIGN_IN_FAILED_LINE}
        </p>
        {/* An anchor rather than Button: Base UI gives a rendered anchor role="button", and this is a link. */}
        <a className={buttonVariants()} href="/sign">
          Sign in
        </a>
      </div>
    </main>
  );
}
