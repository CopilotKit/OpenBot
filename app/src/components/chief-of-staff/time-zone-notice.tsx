import { localStore } from "@openbot/shared/browser-storage";
import { deviceZoneDiffers, zoneName } from "@openbot/shared/person-time-zone";
import { useState } from "react";
import { IconWorld } from "@/components/icons";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

/**
 * A DEVICE ON ANOTHER ZONE ASKS; IT NEVER MOVES THE PERSON'S ZONE.
 *
 * Found on a test box, 2026-12-10: opening OpenBot once on a cloud Mac set to UTC moved a person's
 * kept zone from Los Angeles to UTC, and their 8:00 brief to midnight, and nothing told them. The
 * server now keeps the first device's zone and changes it only when the person does
 * (people/time-zone.ts on the server). So where the brief's time is shown, a device on another clock
 * says so and offers the switch, as Google Calendar's "Ask to update my primary time zone to current
 * location" and Outlook's "When I travel across time zones, ask me" do. Keep hides it for that pair
 * of zones in this browser, and another tab and OpenBot Desktop's window keep it hidden too.
 */
const KEY = "openbot:time-zone-kept:";

function keptBefore(pair: string): boolean {
  try {
    return localStore().getItem(KEY + pair) === "1";
  } catch {
    return false;
  }
}

function keep(pair: string): void {
  try {
    localStore().setItem(KEY + pair, "1");
  } catch {
    // Hidden for now; asked again next time.
  }
}

export function TimeZoneNotice({
  kept,
  device,
  disabled = false,
  onUpdate,
}: {
  /** The person's own zone, as the server keeps it. */
  kept: string;
  /** This device's zone, or undefined when it can't say. */
  device: string | undefined;
  disabled?: boolean;
  /** Move the person's zone to this device's. */
  onUpdate: (zone: string) => void;
}) {
  const pair = `${device}|${kept}`;
  const [hidden, setHidden] = useState(() => keptBefore(pair));
  if (!device || hidden || !deviceZoneDiffers(kept, device)) return null;
  const here = zoneName(device);
  return (
    // Inset as the rows' words are, so its edge lines up with them: never wider than the rows.
    <div className="px-2 pb-2">
      <Alert data-slot="time-zone-notice">
        <IconWorld aria-hidden="true" />
        <AlertTitle>This device is on {here}.</AlertTitle>
        <AlertDescription>
          Your morning brief and your Bots use {zoneName(kept)}. Update them to{" "}
          {here}?
        </AlertDescription>
        {/* Under the words, never beside them: a phone's width leaves the words room. */}
        <div className="col-start-2 mt-2 flex flex-wrap gap-2">
          <Button
            disabled={disabled}
            onClick={() => onUpdate(device)}
            size="sm"
            variant="outline"
          >
            Update
          </Button>
          <Button
            disabled={disabled}
            onClick={() => {
              keep(pair);
              setHidden(true);
            }}
            size="sm"
            variant="ghost"
          >
            Keep
          </Button>
        </div>
      </Alert>
    </div>
  );
}
