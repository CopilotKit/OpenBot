import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import { Button } from "@/components/ui/button";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { cn } from "@/lib/utils";

/**
 * SIGN OUT, AT THE TOP RIGHT OF THE PAGE. The way out of onboarding and the terms for somebody on
 * the wrong account, on every screen, quiet and never in the way. The page's, not a step's: placed
 * by the onboarding route and the terms page, so it stays put while steps fade in and out.
 *
 * Only where there is a sign-in to end (`useSignOutOffered`): OpenBot run by one person with nobody
 * signed in never shows it, and nothing shows before the deployment has said.
 *
 * At the top of the page, scrolling with it, so on a short screen it never lies over a step's
 * words. Above OpenBot Desktop's drag strip on a Mac (`z-10` in `stage.tsx`), so it is pressed and
 * not dragged; the Mac window's buttons are at the other corner. Placed after the step in the page,
 * so the keyboard reaches the step first.
 */
export function PageSignOut({ className }: { className?: string }) {
  const offered = useSignOutOffered();
  const signOut = useSignOut();
  if (!offered) return null;
  return (
    <Button
      className={cn("absolute top-3 right-3 z-20", className)}
      data-onboarding-sign-out=""
      disabled={signOut.pending}
      onClick={signOut.run}
      size="sm"
      variant="ghost"
    >
      {signOut.pending ? "Signing out…" : "Sign out"}
    </Button>
  );
}
