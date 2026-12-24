import { useLocation, useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

/**
 * What an app's broker appends to the page it sends a person back to after its consent screen:
 * `?status=success|failed&connected_account_id=…`.
 */
const BROKER_RETURN = ["status", "connected_account_id"];

/**
 * What the app's page says when the broker sent the person back saying the sign-in failed. That
 * report used to be dropped unsaid, so a sign-in that failed at the app came back to a page reading
 * "Not connected" with no word about what had happened.
 */
export const BROKER_SIGN_IN_FAILED =
  "The sign-in didn't finish, so nothing was saved. It was cancelled, or the connector turned it down. Connect again.";

/** Whether the address the page came back to carries the broker's report that the sign-in failed. */
export function brokerReportedFailure(searchStr: string): boolean {
  return new URLSearchParams(searchStr).get("status") === "failed";
}

/**
 * {@link brokerReportedFailure}, read once as the page arrives and before
 * {@link useDropBrokerReturn} takes it off the address.
 *
 * Only ever used to say "didn't connect" and offer Connect again, never to say anything worked:
 * the page still asks the broker whether the account is live, and a notice drawn from this is
 * hidden the moment that answer says connected. Reported: a refused sign-in came back to the app's
 * page, and the person started over from the beginning to try again.
 */
export function useBrokerCameBackFailed(): boolean {
  const { searchStr } = useLocation();
  const [failed] = useState(() => brokerReportedFailure(searchStr));
  return failed;
}

/**
 * Drops the broker's report from the address once the page is back.
 *
 * The page never trusts that report: it asks the broker whether the account is live on arrival,
 * and draws what it hears. So the parameters only ride along on every reload and every link
 * somebody copies. Replaced in place, so Back does not return to the address with them.
 */
export function useDropBrokerReturn() {
  const router = useRouter();
  const { pathname, searchStr, hash } = useLocation();
  useEffect(() => {
    const search = new URLSearchParams(searchStr);
    if (!BROKER_RETURN.some((name) => search.has(name))) return;
    for (const name of BROKER_RETURN) search.delete(name);
    const rest = search.toString();
    router.history.replace(
      `${pathname}${rest ? `?${rest}` : ""}${hash ? `#${hash}` : ""}`,
    );
  }, [router, pathname, searchStr, hash]);
}
