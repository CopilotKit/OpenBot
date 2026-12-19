import { queries } from "./queries";
import { useLoad } from "./use-load";

/**
 * The person's own kept time zone (getMorningBriefSettings' `timeZone`): the clock their Chief of Staff, morning
 * brief and looks are kept on. Every time a proactive screen says is said on it (shared/scheduled-time.ts, through
 * `momentWhen`), with the zone named when the phone keeps another, as the web app does. Undefined until it is read, or
 * on an OpenBot that doesn't say: then the phone's own clock.
 */
export function usePersonZone(): string | undefined {
  return useLoad(queries.morningBrief()).data?.timeZone;
}
