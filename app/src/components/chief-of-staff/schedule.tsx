import { scheduleChoiceLabel } from "@openbot/shared/chief-of-staff-schedule";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  chiefOfStaffCoverageQueryOptions,
  chiefOfStaffQueryOptions,
  reportsToChiefOfStaff,
} from "@/lib/chief-of-staff/queries";
import { useCoordinatorWords } from "@/lib/inbox/design-words";
import { CHECK_IN_INTERVALS, intervalLabel } from "@/lib/routines/merged";

/**
 * Whether a Bot reports to the person's Chief of Staff (`reportsToChiefOfStaff`), for a screen that
 * makes a check-in for it: one that does looks on the Chief of Staff's schedule, so the screen offers
 * no how often of its own and sends none. Before both reads are in, or when either failed, no Bot
 * does, and the screen keeps its how often.
 */
export function useReportsToChiefOfStaff(): (botId: string) => boolean {
  const state = useQuery(chiefOfStaffQueryOptions());
  const coverage = useQuery({
    ...chiefOfStaffCoverageQueryOptions(),
    enabled: Boolean(state.data?.chiefOfStaff),
  });
  return (botId) => reportsToChiefOfStaff(state.data, coverage.data, botId);
}

/**
 * What a check-in's how often says while its Bot reports to the Chief of Staff: whose schedule it
 * looks on, and Change, which opens the Chief of Staff's page, the one place that schedule is set.
 */
export function OnChiefOfStaffSchedule() {
  const words = useCoordinatorWords();
  return (
    <div
      // Change beside the words, where the how often's Select would sit, not at the far edge.
      className="flex flex-wrap items-center gap-3"
      data-on-chief-of-staff-schedule
    >
      <p className="text-muted-foreground text-sm">{words.onSchedule}</p>
      <Button
        render={(props) => (
          <Link to="/chief-of-staff/settings/schedule" {...props} />
        )}
        size="sm"
        variant="outline"
      >
        Change
      </Button>
    </div>
  );
}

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
      <SelectContent className="w-max min-w-(--anchor-width)">
        {/* The list marks the default ("Every 4 hours (default)"); the closed Select says only the pick. */}
        {CHECK_IN_INTERVALS.map((interval) => (
          <SelectItem key={interval.minutes} value={interval.minutes}>
            {scheduleChoiceLabel(interval.minutes)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/** The settings row's words for the person's schedule: "Looks every 4 hours." */
export const looksLine = (minutes: number) =>
  `Looks ${intervalLabel(minutes).toLowerCase()}.`;
