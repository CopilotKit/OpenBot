import {
  QueryClient,
  QueryClientContext,
  useQuery,
} from "@tanstack/react-query";
import { useContext } from "react";
import { authProvidersQueryOptions } from "@/lib/auth/queries";
import { useRedesign } from "@/lib/deployment/queries";

/**
 * WHETHER A GATE DRAWS THE NEW DESIGN: sign-in, an invitation's link, the pages a sign-in or a
 * connection comes back to, and the pages that say the person can't go on here.
 *
 * The new design is offered per organization (`redesign`, answered for the person signed in, in the
 * organization they work in), so a page with an organization asks that, as every screen of the app
 * does. A page shown before anybody is in one can't: it asks the server's answer for pages before
 * sign-in (`redesignBeforeSignIn`, read with the sign-in options every gate already loads), true
 * only where the server offers the new design in every organization, where every organization's own
 * answer is true as well, so the two never disagree. Either says yes. False while both are on their
 * way, on an older server that doesn't say, and with no query client around it, so today's design
 * never flickers away for somebody not offered the new one.
 */
export function useGateRedesign(): boolean {
  const client = useContext(QueryClientContext);
  const offered = useRedesign();
  const beforeSignIn =
    useQuery(
      { ...authProvidersQueryOptions(), enabled: client !== undefined },
      client ?? NO_CLIENT,
    ).data?.redesign === true;
  return offered || beforeSignIn;
}

/** For a gate drawn with no query client around it: it asks nothing. */
const NO_CLIENT = new QueryClient();
