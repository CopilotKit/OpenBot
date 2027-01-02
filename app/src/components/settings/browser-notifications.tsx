import { useMutation, useQuery } from "@tanstack/react-query";
import { InfoRow, SwitchRow } from "@/components/bot-settings/rows";
import { IconBell } from "@/components/icons";
import { PageRows, PageSection } from "@/components/layout/page-shell";
import {
  HOME_SCREEN_FIRST,
  NEWER_IOS_FIRST,
} from "@/components/notifications/web-push-words";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { transportsQueryOptions } from "@/lib/delivery";
import { desktopShell } from "@/lib/desktop/shell";
import { failureSaid } from "@/lib/load-failure";
import {
  requestNotificationPermission,
  useNotificationPermission,
} from "@/lib/notifications/permission";
import { webPushSupport } from "@/lib/web-push/browser";
import {
  turnOffWebPushMutationOptions,
  turnOnWebPushMutationOptions,
} from "@/lib/web-push/mutations";
import { thisBrowserQueryOptions } from "@/lib/web-push/queries";
import { queryClient } from "@/query-client";

const TITLE = "Notifications in this browser";

/** What the row says, by where this browser stands. */
const SAID = {
  on: "Your Bots' updates show here, even when OpenBot is closed.",
  off: "Get your Bots' updates here, even when OpenBot is closed.",
  blocked:
    "Your browser blocks notifications from OpenBot. Allow them in your browser's settings for this site, then turn this on.",
  homeScreenFirst: HOME_SCREEN_FIRST,
  newerIosFirst: NEWER_IOS_FIRST,
  cantShow: "This browser can't show notifications from OpenBot.",
} as const;

/**
 * NOTIFICATIONS IN THIS BROWSER: push notifications in the browser OpenBot is open in, so a Bot's
 * reply, question or approval reaches the person with OpenBot closed. Which kinds of update go out by
 * push is "Where updates go", the same for this browser as for a phone.
 *
 * ONE ROW, WHEREVER IT IS SHOWN, AND NEVER GONE. Settings → Notifications (`look="page"`, under "This
 * browser") and a Bot's Notifications panel (`look="panel"`, drawn in the panel's rows) draw this one
 * component, so both say the same thing in every state:
 *
 * - the browser can ask: a switch that turns them on and off, and asks the browser in the press;
 * - the browser blocks them: the switch held off, with what to do in the browser's settings;
 * - an iPhone or iPad in Safari's tab: what to do first (Add to Home Screen, or a newer iOS) instead
 *   of a switch that would fail. Told by the platform and by not being opened from the Home Screen
 *   (`webPushSupport`), as Apple's web push docs say: push on iOS and iPadOS 16.4 and later is for a
 *   web app added to the Home Screen, opened in standalone display mode (WebKit, "Web Push for Web
 *   Apps on iOS and iPadOS"; Apple, "Sending web push notifications in web apps and browsers");
 * - any other browser with no Push API (or an OpenBot opened at a plain-HTTP address): that this
 *   browser can't show them.
 *
 * The panel drew its own row, which hid itself when the browser blocked them or had no
 * Notification API (iPhone Safari outside the Home Screen), while Settings said why (seen on the new
 * design's Bot panel in Chromium and WebKit, desktop and phone).
 *
 * Not in OpenBot Desktop, which shows a Bot's updates through the desktop app, and not where OpenBot
 * has no push to send (a server setting, not this browser's).
 */
export function BrowserNotifications({
  look = "page",
}: {
  look?: "page" | "panel";
}) {
  const support = webPushSupport();
  const permission = useNotificationPermission();
  const transports = useQuery(transportsQueryOptions());
  const browser = useQuery({
    ...thisBrowserQueryOptions(),
    enabled: support === "supported",
  });
  const turnOn = useMutation(turnOnWebPushMutationOptions(queryClient));
  const turnOff = useMutation(turnOffWebPushMutationOptions(queryClient));
  /*
   * Where the server says it has no push (an OpenBot that can't send any), there is nothing to turn
   * on. Not known yet, nothing; not readable, the row, which says so itself if turning it on fails.
   */
  if (
    desktopShell() !== null ||
    transports.isPending ||
    transports.data?.push === false
  )
    return null;
  const blocked = support === "supported" && permission === "denied";
  const on = !blocked && browser.data?.on === true;
  const said =
    support === "home-screen-first"
      ? SAID.homeScreenFirst
      : support === "newer-ios-first"
        ? SAID.newerIosFirst
        : support === "unsupported"
          ? SAID.cantShow
          : blocked
            ? SAID.blocked
            : on
              ? SAID.on
              : SAID.off;
  // The prompt's refusal is said by the row itself once the browser blocks them.
  const failed = blocked ? turnOff.error : (turnOn.error ?? turnOff.error);
  /*
   * The pressed value at once, dimmed while the browser and the server answer. The row's words say
   * what holds now, so it never says on before this browser is subscribed.
   */
  const checked = turnOn.isPending ? true : turnOff.isPending ? false : on;
  const disabled =
    blocked || browser.isPending || turnOn.isPending || turnOff.isPending;
  const change = (next: boolean) => {
    if (next) {
      turnOff.reset();
      // Asked here, in the press: Safari shows its prompt only from a tap.
      turnOn.mutate(requestNotificationPermission());
    } else {
      turnOn.reset();
      turnOff.mutate();
    }
  };

  if (look === "panel")
    return (
      <div
        className="bot-settings-group"
        data-notifications-offer=""
        data-state={stateOf(support, blocked, on)}
      >
        {support === "supported" ? (
          <SwitchRow
            disabled={disabled}
            on={checked}
            onChange={change}
            sub={said}
            title={TITLE}
          />
        ) : (
          <InfoRow icon={IconBell} sub={said} title={TITLE} />
        )}
        {failed ? (
          <p className="bot-settings-refused" role="alert">
            {failureSaid(failed)}
          </p>
        ) : null}
      </div>
    );

  return (
    <PageSection title="This browser">
      <PageRows>
        <Item data-state={stateOf(support, blocked, on)} size="sm">
          <ItemContent>
            <ItemTitle>{TITLE}</ItemTitle>
            <ItemDescription className="line-clamp-none">
              {said}
            </ItemDescription>
            {failed ? (
              <p className="text-destructive text-sm" role="alert">
                {failureSaid(failed)}
              </p>
            ) : null}
          </ItemContent>
          {support === "supported" ? (
            <ItemActions>
              <Switch
                aria-label={TITLE}
                checked={checked}
                disabled={disabled}
                onCheckedChange={change}
              />
            </ItemActions>
          ) : null}
        </Item>
      </PageRows>
    </PageSection>
  );
}

/** Where this browser stands, for the row's `data-state`: what the end-to-end steps look for. */
function stateOf(
  support: ReturnType<typeof webPushSupport>,
  blocked: boolean,
  on: boolean,
): string {
  if (support !== "supported") return support;
  return blocked ? "blocked" : on ? "on" : "off";
}
