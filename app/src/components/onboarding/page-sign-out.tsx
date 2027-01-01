import { useSignOut } from "@/components/app-sidebar/use-sign-out";
import { Button } from "@/components/ui/button";
import { useSignOutOffered } from "@/lib/auth/sign-out-offered";
import { useRedesign } from "@/lib/deployment/queries";
import { cn } from "@/lib/utils";

/**
 * SIGN OUT, AT THE TOP RIGHT OF THE PAGE. The way out of onboarding and the terms for somebody on
 * the wrong account, on every screen, quiet and never in the way. The page's, not a step's: placed
 * by the onboarding route and the terms page, so it stays put while steps fade in and out.
 *
 * At the top of the page, scrolling with it, so on a short screen it never lies over a step's
 * words. Where a step shows the preview beside it (`data-onboarding-panel`, from a wide window up),
 * that corner is the preview's, and Sign out there read as part of the picture (Mark, 1.3.0, 19 Dec
 * 2026): it sits at the bottom of the step's own column instead, under the OpenBot name. Above OpenBot Desktop's drag strip on a Mac (`z-10` in `stage.tsx`), so it is pressed and
 * not dragged; the Mac window's buttons are at the other corner. Placed after the step in the page,
 * so the keyboard reaches the step first.
 *
 * In the new design the first visit's card draws it instead (`FirstVisitFrame`), at its foot, since
 * the card's top right is its close.
 */
export function PageSignOut() {
  const redesign = useRedesign();
  // Read from the wait on either way, so a failed read isn't asked again by a Sign out drawn late.
  useSignOutOffered();
  if (redesign) return null;
  return (
    <SignOutButton
      className={cn(
        "absolute top-3 right-3 z-20",
        // Lined up with the OpenBot name above it (`Stage`'s column padding, less the button's own).
        "lg:group-has-data-onboarding-panel/onboarding:top-auto lg:group-has-data-onboarding-panel/onboarding:right-auto lg:group-has-data-onboarding-panel/onboarding:bottom-6 lg:group-has-data-onboarding-panel/onboarding:left-[2.625rem] xl:group-has-data-onboarding-panel/onboarding:left-[3.625rem]",
      )}
    />
  );
}

/**
 * The Sign out button itself. Only where there is a sign-in to end (`useSignOutOffered`): OpenBot
 * run by one person with nobody signed in never shows it, and nothing shows before the deployment
 * has said.
 */
export function SignOutButton({ className }: { className?: string }) {
  const offered = useSignOutOffered();
  const signOut = useSignOut();
  if (!offered) return null;
  return (
    <Button
      className={className}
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
