import { localStore } from "@openbot/shared/browser-storage";
import { useState } from "react";
import { IconBell, IconX } from "@/components/icons";
import { TopBanner } from "@/components/layout/top-banner";
import { focusConversation } from "@/components/redesign-shell/skip-links";
import { Button } from "@/components/ui/button";
import { failureSaid } from "@/lib/load-failure";
import { NOT_ALLOWED } from "@/lib/web-push/mutations";
import { useNotificationsOffer } from "./use-notifications-offer";
import { HOME_SCREEN_FIRST, NEWER_IOS_FIRST } from "./web-push-words";

/** Set once somebody answers the prompt either way, so it is offered once per browser. */
export const NOTIFY_PROMPT_KEY = "openbot-notify-prompt-answered";

/** Whether this browser has answered the offer, either way. The star prompt waits until it has. */
export function notifyPromptAnswered(): boolean {
  try {
    return localStore().getItem(NOTIFY_PROMPT_KEY) !== null;
  } catch {
    // Storage refused: offer it, and the browser's own answer still hides it once given.
    return false;
  }
}

/** Keep this browser's answer, so the offer isn't made again (Your preferences makes it too). */
export function markNotifyPromptAnswered() {
  try {
    localStore().setItem(NOTIFY_PROMPT_KEY, new Date().toISOString());
  } catch {
    // Nothing to keep it in. The browser's answer hides it from now on anyway.
  }
}

/**
 * The offer to turn on notifications, made once the person's first task has started: the moment
 * a notification is plainly useful, because a Bot is now working on something for them.
 *
 * Enable notifications does what Settings' "Notifications in this browser" does
 * (`useNotificationsOffer`): the browser's permission and, where it has the Push API, this
 * browser's push subscription, so a Bot reaches the person with OpenBot closed.
 *
 * Shown until notifications are on, the browser blocks them, or the person answers. Dismiss hides it
 * in this browser, and so does a press, whatever the browser's prompt answered; a press that failed
 * for another reason says why and stays. A Bot's page and Settings still offer notifications
 * afterwards. On an iPhone or iPad, where a button can't work yet, it says what to do first, with
 * Dismiss beside it.
 */
export function NotifyPrompt({ banner = false }: { banner?: boolean } = {}) {
  const { offer, turnOn, pending, error } = useNotificationsOffer();
  const [dismissed, setDismissed] = useState(notifyPromptAnswered);
  if (offer === null || dismissed) return null;
  // A prompt closed or refused is an answer, said by hiding the offer, not as a failure.
  const failed = error && error.message !== NOT_ALLOWED ? error : null;
  const contents = (
    <>
      <IconBell aria-hidden className="size-4 text-muted-foreground" />
      <div className="min-w-0 text-sm">
        <p className="text-pretty text-muted-foreground leading-snug">
          Get notified when your Bot finishes or needs your approval.
        </p>
        {offer === "button" ? null : (
          <p className="mt-1 text-muted-foreground">
            {offer === "home-screen-first"
              ? HOME_SCREEN_FIRST
              : NEWER_IOS_FIRST}
          </p>
        )}
      </div>
      <div className="-mr-1.5 flex shrink-0 items-center gap-0.5">
        {offer === "button" ? (
          <Button
            aria-label="Enable notifications"
            disabled={pending}
            onClick={(event) => {
              markNotifyPromptAnswered();
              const button = event.currentTarget;
              const keyboard = event.detail === 0;
              turnOn(({ failed }) => {
                // A prompt closed without an answer leaves the browser at "default": hide it anyway.
                if (!failed || failed.message === NOT_ALLOWED) {
                  if (
                    banner &&
                    keyboard &&
                    button.isConnected &&
                    (document.activeElement === button ||
                      document.activeElement === document.body)
                  )
                    focusConversation();
                  setDismissed(true);
                }
              });
            }}
            size="sm"
            type="button"
            variant="ghost"
          >
            Enable
          </Button>
        ) : null}
        <Button
          aria-label="Dismiss notifications"
          className="text-muted-foreground"
          onClick={(event) => {
            markNotifyPromptAnswered();
            if (banner && event.detail === 0) focusConversation();
            setDismissed(true);
          }}
          size="icon-sm"
          title="Dismiss notifications"
          type="button"
          variant="ghost"
        >
          <IconX />
        </Button>
      </div>
      {failed ? (
        <p className="col-span-full mt-1 text-destructive text-sm" role="alert">
          {failureSaid(failed)}
        </p>
      ) : null}
    </>
  );
  return banner ? (
    <TopBanner
      aria-label="Notification preferences"
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2"
      data-notify-prompt=""
    >
      {contents}
    </TopBanner>
  ) : (
    <div
      className="grid grid-cols-[auto_minmax(0,1fr)_auto] items-center gap-x-2 rounded-t-xl border-border border-b bg-muted/35 px-3 py-1.5"
      data-notify-prompt=""
    >
      {contents}
    </div>
  );
}
