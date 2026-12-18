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
import { useSetup } from "./setup-context";
import { Stage } from "./stage";
import {
  StepActions,
  StepContinue,
  StepHeading,
  StepReveal,
} from "./step-content";
import type { StepProps } from "./step-props";
import { trackOnboarding } from "@/lib/onboarding/telemetry";

const NOTIFY = "Get notified when your Bot finishes or needs your approval.";
const BLOCKED =
  "This browser blocked notifications. Allow them in its site settings, then turn them on in Settings.";

/**
 * Your preferences: Ask before (Risky changes or Every change), the same row as Settings →
 * Approvals, where the person may set their own rules (`vigilant`); and a switch for notifications,
 * where this browser can show them (`notifications`). Risky changes and off at first. Then
 * Continue. The route skips the step when neither is there.
 */
export function PreferencesStep({
  next,
  back,
  vigilant,
  notifications,
}: StepProps & { vigilant: boolean; notifications: boolean }) {
  return (
    <Stage>
      <div className="flex flex-col gap-6">
        <StepHeading
          lead="Choose how to stay in the loop. You can change this in Settings."
          title="Your preferences"
        />
        <div className="flex flex-col gap-3">
          {vigilant && (
            <StepReveal delay={0.12}>
              <AskBeforePreference />
            </StepReveal>
          )}
          {notifications && (
            <StepReveal delay={0.2}>
              <NotificationsSwitch />
            </StepReveal>
          )}
        </div>
        <StepActions>
          <StepContinue onClick={next}>Continue</StepContinue>
          {back && (
            <Button onClick={back} variant="ghost">
              Back
            </Button>
          )}
        </StepActions>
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
  const setup = useSetup();
  const { offer, turnOn, pending, error } = useNotificationsOffer();
  const [turnedOn, setOn] = React.useState(false);
  // Already on, as the workspace preview says (back from a later step, or on before onboarding).
  const alreadyOn =
    setup?.rows.some((row) => row.id === "preference:notifications") ?? false;
  const on = turnedOn || alreadyOn;
  const [blocked, setBlocked] = React.useState(false);
  // Read once the answer is in: the browser's, or macOS's or Windows' in OpenBot Desktop.
  const permission = useNotificationPermission();
  const [answered, setAnswered] = React.useState(false);
  // Onboarding's analytics: notifications allowed once the browser says so, or blocked.
  const allowedTold = React.useRef(false);
  React.useEffect(() => {
    if (!answered || permission === "checking") return;
    if (permission === "granted") {
      if (!allowedTold.current) {
        allowedTold.current = true;
        void trackOnboarding("preferences", "notifications_allowed");
      }
      return;
    }
    setAnswered(false);
    setOn(false);
    // A prompt closed without an answer leaves it as it was: nothing to say about that.
    if (permission === "denied") {
      setBlocked(true);
      void trackOnboarding("preferences", "notifications_blocked");
    }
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
      if (failed?.message === NOT_ALLOWED) {
        setBlocked(true);
        void trackOnboarding("preferences", "notifications_blocked");
      } else if (failed)
        void trackOnboarding("preferences", "failed", {
          reason: "notifications_failed",
        });
      else if (!failed) {
        setAnswered(true);
        setup?.confirmNotifications();
      }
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
