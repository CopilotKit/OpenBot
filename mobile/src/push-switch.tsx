/** The switch that has this phone told, as a row: on Tasks while the phone isn't, and on Chats after signing in. */
import { useState } from "react";
import { ListRow, RowGlyph, Toggle } from "./components";
import { IconBell } from "./icons";
import { offersPushAgain, pushTurnedOn, registerPush } from "./notifications";
import { useLoad } from "./use-load";

/**
 * Whether this phone gets notifications, and turning them on. Reading registers nothing: only `turnOn` does, once for
 * each press of the switch. `onError` hears why it couldn't, and an empty string as it starts.
 */
export function usePushSwitch(onError: (message: string) => void) {
  const [turningOn, setTurningOn] = useState(false);
  // Said as it is on this phone, not as it was before the app last started. Every screen that shows the switch shares
  // the answer, so turned on from one it goes from the others.
  const { data, refresh } = useLoad({
    queryKey: ["phoneNotifications"],
    queryFn: async () => ({
      on: await pushTurnedOn(),
      again: await offersPushAgain(),
    }),
    staleTime: 0,
  });
  /** The switch moves at once; the row goes once the phone and OpenBot have it, and the switch goes back if not. */
  function turnOn() {
    setTurningOn(true);
    onError("");
    void registerPush()
      .then(refresh)
      .catch((failure) =>
        onError(
          failure instanceof Error
            ? failure.message
            : "Couldn't turn on notifications. Try again.",
        ),
      )
      .finally(() => setTurningOn(false));
  }
  return {
    // Undefined until this phone has said, so the switch doesn't show for a moment on a phone that is told.
    on: data?.on,
    again: data?.again ?? false,
    turningOn,
    turnOn,
  };
}

export function PushRow({
  title,
  push,
}: {
  title: string;
  push: ReturnType<typeof usePushSwitch>;
}) {
  return (
    <ListRow
      leading={<RowGlyph icon={IconBell} />}
      title={title}
      description="Get told when a Bot finishes or needs your input."
      trailing={
        <Toggle
          value={push.turningOn}
          onValueChange={(on) => {
            if (on && !push.turningOn) push.turnOn();
          }}
          label={title}
        />
      }
    />
  );
}
