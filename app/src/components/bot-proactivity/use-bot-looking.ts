import { useQuery } from "@tanstack/react-query";
import { useProactivityOff } from "@/components/suggestions/proactive-panel";
import { type BotLooking, botLooking } from "@/lib/bot-proactivity/looking";
import { botChecks, isProactive } from "@/lib/bot-proactivity/queries";
import { useReadOnly } from "@/lib/licence/read-only";
import {
  proactiveSettingsQueryOptions,
  proactivityPauseQueryOptions,
} from "@/lib/proactive";
import { readSettled } from "@/lib/settled-read";

/**
 * Whether this Bot looks for the person now, and if not why (`botLooking`), or null until that is
 * known. Every screen that says whether a Bot looks reads this, never its checks' switches alone.
 *
 * The pause is asked for only where it can matter, a Bot that is on with proactivity on for the
 * person, and the answer waits for it, so a paused Bot never reads "Looks every hour" first. A pause
 * that couldn't be read is not waited for while it is asked again: the answer is the checks' own.
 */
export function useBotLooking(botId: string): BotLooking | null {
  return useBotLookingRead(botId).looking;
}

/**
 * {@link useBotLooking}, with the pause read it waits for, and whether it is asked: a row that says
 * whether the Bot looks draws that read until it has answered (`NotReadYet`), never the checks' own
 * answer in its place while the pause can't be read.
 */
export function useBotLookingRead(botId: string) {
  const settings = useQuery(proactiveSettingsQueryOptions());
  const off = useProactivityOff();
  const readOnly = useReadOnly();
  const checks = botChecks(settings.data, botId);
  const asks = settings.isSuccess && isProactive(checks) && off === null;
  const pause = useQuery({
    ...proactivityPauseQueryOptions(botId),
    enabled: asks,
  });
  const looking: BotLooking | null = !settings.isSuccess
    ? null
    : asks && !readSettled(pause) && pause.failureCount === 0
      ? null
      : botLooking({ checks, off, pause: pause.data ?? null, readOnly });
  return { looking, pause, asks };
}
