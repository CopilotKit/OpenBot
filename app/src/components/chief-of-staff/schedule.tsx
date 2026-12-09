import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { CHECK_IN_INTERVALS, intervalLabel } from "@/lib/routines/merged";

/** The four schedules, as a check-in's how often offers them, with their words for the closed Select. */
const ITEMS = CHECK_IN_INTERVALS.map((interval) => ({
  value: interval.minutes,
  label: interval.label,
}));

/** What the Schedule row says under its title, on setup and on its page. */
export const SCHEDULE_REACHES =
  "The Bots that report to it look on this schedule too.";

/**
 * How often the Chief of Staff looks, as the person picks it: the same four choices a check-in
 * offers. `id` is the trigger's, for the row's label.
 */
export function HowOftenSelect({
  id,
  value,
  disabled,
  onChange,
}: {
  id: string;
  value: number;
  disabled?: boolean;
  onChange: (minutes: number) => void;
}) {
  return (
    <Select
      disabled={disabled}
      items={ITEMS}
      onValueChange={(minutes) => {
        if (minutes !== null && minutes !== value) onChange(minutes);
      }}
      value={value}
    >
      {/* Small, as every Select on the Chief of Staff's screens is, and as wide as the offer card's. */}
      <SelectTrigger className="w-36" id={id} size="sm">
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {CHECK_IN_INTERVALS.map((interval) => (
          <SelectItem key={interval.minutes} value={interval.minutes}>
            {interval.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** "Looks every hour.", "Looks twice a day.": the settings row's words for a schedule. */
export const looksLine = (minutes: number) =>
  `Looks ${intervalLabel(minutes).toLowerCase()}.`;
