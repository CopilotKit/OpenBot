import type { ScheduleClock } from "@openbot/shared/scheduled-time";
import { useQuery } from "@tanstack/react-query";
import { morningBriefSettingsQueryOptions } from "@/lib/tasks-list/queries";

/**
 * The clock the person's Chief of Staff, morning brief and looks are kept on: their own kept time zone,
 * as the server reads them (getMorningBriefSettings' `timeZone`), never just this device's. Every
 * scheduled time a screen says goes through shared/scheduled-time.ts with this, so a screen never
 * shows two clocks. Until it has loaded, or on a server that doesn't say, the device's clock is used.
 */
export function usePersonClock(): ScheduleClock {
  const kept = useQuery({
    ...morningBriefSettingsQueryOptions(),
    select: (settings) => settings.timeZone,
  });
  return { zone: kept.data };
}
