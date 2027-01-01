import { createFileRoute, redirect } from "@tanstack/react-router";
import { UnknownAddressState } from "@/components/layout/frame-state";
import { redesignOffered } from "./-redesign-old-address";

/**
 * AN ADDRESS THIS APP HAS NO PAGE FOR. Every address no other route matches lands here, behind the
 * sign-in gate and inside the app's frame: a visitor signs in first and comes back to it, as to any
 * page.
 *
 * In the new design the frame stays and the page says plainly that nothing is at this address, with
 * the way back (`UnknownAddressState`). The design asks for it ("If a resource is gone, show a safe
 * unavailable state. Never reveal stale content while redirecting."), and the leaders do the same:
 * ChatGPT opens a link to a conversation that is gone on a page that says it can't be loaded, in the
 * app, not on its home screen.
 *
 * In today's design the address goes home, as it always has. Every old address keeps its own route
 * file and redirect, so it is matched before this one: a route that matches the whole address always
 * wins over this catch-all.
 */
export const Route = createFileRoute("/_authed/_app/$")({
  beforeLoad: async ({ context }) => {
    if (!(await redesignOffered(context.queryClient)))
      throw redirect({ to: "/", replace: true });
  },
  component: UnknownAddressState,
});
