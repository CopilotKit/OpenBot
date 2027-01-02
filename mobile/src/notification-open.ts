/**
 * Opening a tapped notification on the phone (./where-it-lives.ts, `openNotification`, says what may open where): the
 * switch is the app's own organization switch, and one that can't be opened shows the blocked screen
 * (../app/notification-blocked.tsx), which keeps the notification so Try again can open it once the phone can check.
 */
import type { Href } from "expo-router";
import { router } from "expo-router";
import { chooseOrganization } from "./api";
import type { NotificationDestination } from "./links";
import { whereDeps } from "./open-in-organization";
import { type Blocked, type OpenIo, openNotification } from "./where-it-lives";

type Tapped = {
  destination: NotificationDestination;
  organizationId: string | null;
};

/** The last notification that was blocked, for its screen's Try again. */
let blockedOne: Tapped | null = null;

const BLOCKED = "/notification-blocked";

function io(notification: Tapped, fromBlocked: boolean): OpenIo {
  // From the blocked screen, what opens takes its place, unless switching put it away with the rest.
  let replace = fromBlocked;
  const go = (href: Href) =>
    replace ? router.replace(href) : router.push(href);
  return {
    where: whereDeps,
    choose: chooseOrganization,
    putAway() {
      if (router.canDismiss()) router.dismissAll();
      replace = false;
    },
    open(destination) {
      go(destination as Href);
    },
    blocked(why: Blocked) {
      blockedOne = notification;
      if (fromBlocked) router.setParams({ why });
      else router.push({ pathname: BLOCKED, params: { why } });
    },
  };
}

/** A tap, opened in the organization it is from, or blocked. */
export function openTapped(notification: Tapped): Promise<void> {
  return openNotification(notification, io(notification, false));
}

/** The blocked screen's Try again: opened in its place, or still blocked, saying why now. */
export function tryBlockedAgain(): Promise<void> {
  const notification = blockedOne;
  if (!notification) return Promise.resolve();
  return openNotification(notification, io(notification, true));
}
