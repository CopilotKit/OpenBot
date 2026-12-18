import * as React from "react";
import { IconBell } from "@/components/icons";
import { markNotifyPromptAnswered } from "@/components/notifications/notify-prompt";
import { useNotificationsOffer } from "@/components/notifications/use-notifications-offer";
import {
  HOME_SCREEN_FIRST,
  NEWER_IOS_FIRST,
} from "@/components/notifications/web-push-words";
import { Button } from "@/components/ui/button";
import {
  Item,
  ItemActions,
  ItemContent,
  ItemDescription,
  ItemMedia,
  ItemTitle,
} from "@/components/ui/item";
import { Switch } from "@/components/ui/switch";
import { failureSaid } from "@/lib/load-failure";
import { useNotificationPermission } from "@/lib/notifications/permission";
import { NOT_ALLOWED } from "@/lib/web-push/mutations";
import { AskBeforePreference } from "./ask-before-preference";
import { Part, Reveal, Stage, useSequence } from "./stage";
import type { StepProps } from "./step-props";
import { TextEffect } from "./text-effect";

const NOTIFY = "Get notified when your Bot finishes or needs your approval.";
const BLOCKED =
  "This browser blocked notifications. Allow them in its site settings, then turn them on in Settings.";

/**
 * Your preferences. "What about your preferences?", then: Ask before (Risky changes or Every
 * change), the same row as Settings → Approvals, where the person may set their own rules
 * (`vigilant`); and a switch for notifications, where this browser can show them (`notifications`).
 * Risky changes and off at first. Then Continue. The route skips the step when neither is there.
 */
export function PreferencesStep({
  next,
  vigilant,
  notifications,
}: StepProps & { vigilant: boolean; notifications: boolean }) {
  const { shown, next: then } = useSequence(3);
  return (
    <Stage>
      <div className="flex flex-col gap-6">
        <TextEffect
          as="h1"
          className="text-xl font-medium"
          onStarted={then}
          text="What about your preferences?"
        />
        <Part shown={shown(1)}>
          <Reveal after={600} className="flex flex-col gap-3" onShown={then}>
            {vigilant ? <AskBeforePreference /> : null}
            {notifications ? <NotificationsSwitch /> : null}
          </Reveal>
        </Part>
        <Part shown={shown(2)}>
          <Reveal className="self-end">
            <Button onClick={next}>Continue</Button>
          </Reveal>
        </Part>
      </div>
    </Stage>
  );
}

/**
 * The offer `NotifyPrompt` makes in a conversation, as a switch (`useNotificationsOffer`): the
 * permission, and this browser's push subscription where it has one, so a Bot reaches the person
 * with OpenBot closed. Any answer here is kept for this browser, so the prompt doesn't ask again.
 * A no turns the switch back off and says how to allow it later. On an iPhone or iPad, where a
 * switch can't work yet, it says what to do first.
 */
function NotificationsSwitch() {
  const { offer, turnOn, pending, error } = useNotificationsOffer();
  const [on, setOn] = React.useState(false);
  const [blocked, setBlocked] = React.useState(false);
  // Read once the answer is in: the browser's, or macOS's or Windows' in OpenBot Desktop.
  const permission = useNotificationPermission();
  const [answered, setAnswered] = React.useState(false);
  React.useEffect(() => {
    if (!answered || permission === "granted" || permission === "checking")
      return;
    setAnswered(false);
    setOn(false);
    // A prompt closed without an answer leaves it as it was: nothing to say about that.
    if (permission === "denied") setBlocked(true);
  }, [answered, permission]);
  const iPhone = offer === "home-screen-first" || offer === "newer-ios-first";
  const failed = error && error.message !== NOT_ALLOWED ? error : null;

  const change = (wanted: boolean) => {
    if (!wanted || on) return;
    markNotifyPromptAnswered();
    setOn(true);
    setBlocked(false);
    turnOn(({ failed }) => {
      if (failed) setOn(false);
      if (failed?.message === NOT_ALLOWED) setBlocked(true);
      else if (!failed) setAnswered(true);
    });
  };

  return (
    <div className="flex w-full flex-col gap-2 text-left">
      <Item size="sm" variant="outline">
        <ItemMedia variant="icon">
          <IconBell />
        </ItemMedia>
        <ItemContent>
          <ItemTitle className="text-pretty">{NOTIFY}</ItemTitle>
          {iPhone ? (
            <ItemDescription className="line-clamp-none">
              {offer === "home-screen-first"
                ? HOME_SCREEN_FIRST
                : NEWER_IOS_FIRST}
            </ItemDescription>
          ) : null}
        </ItemContent>
        {iPhone ? null : (
          <ItemActions>
            <Switch
              aria-label={NOTIFY}
              checked={on}
              // Once on, Settings is where they are turned off.
              disabled={pending || on}
              onCheckedChange={change}
            />
          </ItemActions>
        )}
      </Item>
      {blocked ? (
        <p className="text-sm text-muted-foreground" role="status">
          {BLOCKED}
        </p>
      ) : failed ? (
        <p className="text-sm text-destructive" role="alert">
          {failureSaid(failed)}
        </p>
      ) : null}
    </div>
  );
}
